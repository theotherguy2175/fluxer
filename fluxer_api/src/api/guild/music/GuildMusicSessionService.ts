// SPDX-License-Identifier: AGPL-3.0-or-later

import {randomUUID} from 'node:crypto';
import {Permissions} from '@fluxer/constants/src/ChannelConstants';
import {
	MUSIC_DEFAULT_MAX_COMMANDS_PER_SECOND,
	MUSIC_MAX_QUEUE_LENGTH,
	MUSIC_SESSION_TTL_SECONDS,
	type MusicPlaybackStatus,
	type MusicRepeatMode,
	type MusicSourceType,
} from '@fluxer/constants/src/MusicConstants';
import {ValidationErrorCodes} from '@fluxer/constants/src/ValidationErrorCodes';
import {UnknownChannelError} from '@fluxer/errors/src/domains/channel/UnknownChannelError';
import {InputValidationError} from '@fluxer/errors/src/domains/core/InputValidationError';
import {RateLimitError} from '@fluxer/errors/src/domains/core/RateLimitError';
import type {IKVProvider} from '@pkgs/kv_client/src/IKVProvider';
import type {IRateLimitService} from '@pkgs/rate_limit/src/IRateLimitService';
import {
	type ChannelID,
	createUserID,
	type GuildID,
	type MusicPlaylistID,
	type MusicTrackID,
	type UserID,
} from '../../BrandedTypes';
import type {ChannelRepository} from '../../channel/ChannelRepository';
import type {IGatewayService} from '../../infrastructure/IGatewayService';
import {Logger} from '../../Logger';
import {requirePermission} from '../../utils/PermissionUtils';
import type {GuildMusicService, MusicTrackEntry} from './GuildMusicService';
import {musicTrackCoverUrl} from './subsonic/SubsonicProvider';

const SESSION_KEY_PREFIX = 'music:session:';
const LOCK_KEY_PREFIX = 'music:lock:';
const LOCK_TTL_SECONDS = 10;
const LOCK_ATTEMPTS = 20;
const LOCK_RETRY_MS = 50;
const END_OF_TRACK_TOLERANCE_MS = 2500;
// A listening client reports the end of every track within seconds. If a track ended this long ago and no
// one reported it, nobody has been in the channel, so the session is abandoned rather than fast-forwarded.
const ABANDONED_AFTER_MS = 5 * 60 * 1000;

interface StoredSession {
	channelId: string;
	guildId: string;
	status: MusicPlaybackStatus;
	queue: Array<string>;
	index: number;
	positionMs: number;
	atMs: number;
	repeat: MusicRepeatMode;
	shuffle: boolean;
	startedBy: string | null;
	revision: number;
}

export interface MusicSessionTrackPayload {
	id: string;
	name: string;
	artist: string | null;
	duration_ms: number;
	content_type: string;
	url: string;
	cover_url: string | null;
}

export interface MusicStatePayload {
	channel_id: string;
	guild_id: string;
	status: MusicPlaybackStatus;
	queue: Array<string>;
	index: number;
	position_ms: number;
	server_time_ms: number;
	repeat: MusicRepeatMode;
	shuffle: boolean;
	started_by: string | null;
	revision: number;
	current_track: MusicSessionTrackPayload | null;
	next_track: MusicSessionTrackPayload | null;
}

interface PlayParams {
	userId: UserID;
	channelId: ChannelID;
	playlistId?: MusicPlaylistID;
	trackIds?: Array<MusicTrackID>;
	sources?: Array<{type: MusicSourceType; id?: string | undefined}>;
	startIndex?: number;
	shuffle?: boolean;
	repeat?: MusicRepeatMode;
}

function shuffled<T>(items: ReadonlyArray<T>): Array<T> {
	const copy = [...items];
	for (let i = copy.length - 1; i > 0; i--) {
		const j = Math.floor(Math.random() * (i + 1));
		const a = copy[i] as T;
		copy[i] = copy[j] as T;
		copy[j] = a;
	}
	return copy;
}

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

export class GuildMusicSessionService {
	constructor(
		private readonly musicService: GuildMusicService,
		private readonly gatewayService: IGatewayService,
		private readonly channelRepository: ChannelRepository,
		private readonly kv: IKVProvider,
		private readonly rateLimitService: IRateLimitService,
		private readonly now: () => number = () => Date.now(),
	) {}

	private sessionKey(channelId: ChannelID): string {
		return `${SESSION_KEY_PREFIX}${channelId}`;
	}

	private async load(channelId: ChannelID): Promise<StoredSession | null> {
		const raw = await this.kv.get(this.sessionKey(channelId));
		if (!raw) return null;
		try {
			return JSON.parse(raw) as StoredSession;
		} catch {
			return null;
		}
	}

	private async save(channelId: ChannelID, session: StoredSession): Promise<void> {
		await this.kv.setex(this.sessionKey(channelId), MUSIC_SESSION_TTL_SECONDS, JSON.stringify(session));
	}

	/** Releases the lock only if it is still ours: an expired lock may already belong to someone else. */
	private async releaseLock(lockKey: string, token: string): Promise<void> {
		try {
			if ((await this.kv.get(lockKey)) === token) await this.kv.del(lockKey);
		} catch {}
	}

	private async withLock<T>(channelId: ChannelID, fn: () => Promise<T>): Promise<T> {
		const lockKey = `${LOCK_KEY_PREFIX}${channelId}`;
		const token = randomUUID();
		for (let attempt = 0; attempt < LOCK_ATTEMPTS; attempt++) {
			if (await this.kv.setnx(lockKey, token, LOCK_TTL_SECONDS)) {
				try {
					return await fn();
				} finally {
					await this.releaseLock(lockKey, token);
				}
			}
			await sleep(LOCK_RETRY_MS);
		}
		throw new RateLimitError({
			retryAfter: 1,
			retryAfterDecimal: 1,
			limit: 1,
			resetTime: new Date(this.now() + 1000),
			resetAfterDecimal: 1,
			scope: 'user',
		});
	}

	private async assertWithinCommandRate(userId: UserID, channelId: ChannelID): Promise<void> {
		const result = await this.rateLimitService.checkLimit({
			identifier: `music:cmd:${userId}:${channelId}`,
			maxAttempts: MUSIC_DEFAULT_MAX_COMMANDS_PER_SECOND,
			windowMs: 1000,
		});
		if (!result.allowed) {
			throw new RateLimitError({
				retryAfter: Math.max(1, Math.ceil(result.retryAfter ?? 1)),
				retryAfterDecimal: result.retryAfterDecimal,
				limit: result.limit,
				resetTime: result.resetTime,
				resetAfterDecimal: result.resetAfterDecimal,
				scope: 'user',
			});
		}
	}

	private async resolveChannel(channelId: ChannelID): Promise<GuildID> {
		const channel = await this.channelRepository.channelData.findUnique(channelId);
		if (!channel?.guildId) {
			throw new UnknownChannelError();
		}
		return channel.guildId;
	}

	private async getVoiceUserIds(guildId: GuildID, channelId: ChannelID): Promise<Array<string>> {
		const {voiceStates} = await this.gatewayService.getVoiceStatesForChannel({guildId, channelId});
		return [...new Set(voiceStates.map((state) => state.userId))];
	}

	private async assertCanControl(userId: UserID, channelId: ChannelID, requireControl = true): Promise<GuildID> {
		this.musicService.assertEnabled();
		await this.assertWithinCommandRate(userId, channelId);
		const guildId = await this.resolveChannel(channelId);
		const voiceUserIds = await this.getVoiceUserIds(guildId, channelId);
		if (!voiceUserIds.includes(userId.toString())) {
			throw InputValidationError.fromCode('channel_id', ValidationErrorCodes.USER_NOT_IN_CHANNEL);
		}
		if (requireControl) {
			await requirePermission(this.gatewayService, {
				guildId,
				userId,
				channelId,
				permission: Permissions.CONTROL_MUSIC,
			});
		}
		return guildId;
	}

	private trackPayload(entry: MusicTrackEntry | null): MusicSessionTrackPayload | null {
		if (!entry) return null;
		return {
			id: entry.track.trackId.toString(),
			name: entry.track.name,
			artist: entry.track.artist,
			duration_ms: entry.track.durationMs,
			content_type: entry.track.contentType,
			url: entry.url,
			cover_url: musicTrackCoverUrl(entry.track),
		};
	}

	private currentPositionMs(session: StoredSession, nowMs: number): number {
		if (session.status !== 'playing') return session.positionMs;
		return session.positionMs + Math.max(0, nowMs - session.atMs);
	}

	private async trackDuration(guildId: GuildID, trackId: string): Promise<number | null> {
		const entry = await this.musicService.getTrackEntry(guildId, BigInt(trackId) as MusicTrackID);
		return entry ? entry.track.durationMs : null;
	}

	/**
	 * Fast-forwards a session whose current track finished while nobody was asking, honouring
	 * repeat mode, so a late joiner never gets a position past the end of a track.
	 */
	private async reconcile(guildId: GuildID, session: StoredSession, nowMs: number): Promise<StoredSession> {
		let state = session;
		const durations = new Map<string, number | null>();
		const durationOf = async (trackId: string): Promise<number | null> => {
			if (!durations.has(trackId)) durations.set(trackId, await this.trackDuration(guildId, trackId));
			return durations.get(trackId) ?? null;
		};
		let advances = 0;
		for (let guard = 0; guard < MUSIC_MAX_QUEUE_LENGTH + 2; guard++) {
			if (state.status !== 'playing') return state;
			const trackId = state.queue[state.index];
			if (!trackId) return {...state, status: 'stopped', positionMs: 0, atMs: nowMs};
			const duration = await durationOf(trackId);
			if (duration == null) {
				const advanced = this.advance(state, nowMs, nowMs, true);
				if (advanced === state) return {...state, status: 'stopped', positionMs: 0, atMs: nowMs};
				state = advanced;
				advances++;
				continue;
			}
			const position = this.currentPositionMs(state, nowMs);
			if (position < duration) return state;
			if (position - duration > ABANDONED_AFTER_MS) {
				return {...state, status: 'stopped', positionMs: 0, atMs: nowMs};
			}
			// Repeat one is just a position modulo the track length, however long nobody was listening.
			if (state.repeat === 'one') return {...state, positionMs: position % duration, atMs: nowMs};
			// Repeat all: once a full lap has been replayed, skip whole laps arithmetically.
			if (state.repeat === 'all' && advances >= state.queue.length) {
				let lap = 0;
				for (const id of state.queue) lap += (await durationOf(id)) ?? 0;
				if (lap > 0 && position >= lap) {
					state = {...state, atMs: state.atMs + Math.floor(position / lap) * lap};
					advances = 0;
					continue;
				}
			}
			const finishedAt = state.atMs + Math.max(0, duration - state.positionMs);
			state = this.advance(state, nowMs, finishedAt, false);
			advances++;
		}
		return state;
	}

	private advance(state: StoredSession, nowMs: number, startAtMs: number, skipRepeatOne: boolean): StoredSession {
		const base = {...state, positionMs: 0, atMs: startAtMs};
		if (state.repeat === 'one' && !skipRepeatOne) return base;
		const nextIndex = state.index + 1;
		if (nextIndex < state.queue.length) return {...base, index: nextIndex};
		if (state.repeat === 'all' && state.queue.length > 0) return {...base, index: 0};
		return {...state, status: 'stopped', positionMs: 0, atMs: nowMs};
	}

	private async toPayload(guildId: GuildID, session: StoredSession, nowMs: number): Promise<MusicStatePayload> {
		const currentId = session.queue[session.index];
		let nextId: string | undefined;
		if (session.repeat === 'one') nextId = session.queue[session.index];
		else if (session.index + 1 < session.queue.length) nextId = session.queue[session.index + 1];
		else if (session.repeat === 'all' && session.queue.length > 1) nextId = session.queue[0];
		const [current, next] = await Promise.all([
			currentId ? this.musicService.getTrackEntry(guildId, BigInt(currentId) as MusicTrackID) : Promise.resolve(null),
			nextId ? this.musicService.getTrackEntry(guildId, BigInt(nextId) as MusicTrackID) : Promise.resolve(null),
		]);
		return {
			channel_id: session.channelId,
			guild_id: session.guildId,
			status: session.status,
			queue: session.queue,
			index: session.index,
			position_ms: Math.max(0, Math.round(this.currentPositionMs(session, nowMs))),
			server_time_ms: nowMs,
			repeat: session.repeat,
			shuffle: session.shuffle,
			started_by: session.startedBy,
			revision: session.revision,
			current_track: this.trackPayload(current),
			next_track: this.trackPayload(next),
		};
	}

	private emptyPayload(channelId: ChannelID, guildId: GuildID, nowMs: number): MusicStatePayload {
		return {
			channel_id: channelId.toString(),
			guild_id: guildId.toString(),
			status: 'stopped',
			queue: [],
			index: 0,
			position_ms: 0,
			server_time_ms: nowMs,
			repeat: 'off',
			shuffle: false,
			started_by: null,
			revision: 0,
			current_track: null,
			next_track: null,
		};
	}

	private async broadcast(guildId: GuildID, channelId: ChannelID, payload: MusicStatePayload): Promise<void> {
		const recipients = await this.getVoiceUserIds(guildId, channelId);
		await Promise.all(
			recipients.map(async (recipient) => {
				try {
					await this.gatewayService.dispatchPresence({
						userId: createUserID(BigInt(recipient)),
						event: 'MUSIC_STATE_UPDATE',
						data: payload,
					});
				} catch (error) {
					Logger.warn({error, recipient, channelId: channelId.toString()}, 'Failed to dispatch MUSIC_STATE_UPDATE');
				}
			}),
		);
	}

	async getState(userId: UserID, channelId: ChannelID): Promise<MusicStatePayload> {
		this.musicService.assertEnabled();
		const guildId = await this.resolveChannel(channelId);
		const voiceUserIds = await this.getVoiceUserIds(guildId, channelId);
		if (!voiceUserIds.includes(userId.toString())) {
			throw InputValidationError.fromCode('channel_id', ValidationErrorCodes.USER_NOT_IN_CHANNEL);
		}
		const nowMs = this.now();
		const stored = await this.load(channelId);
		if (!stored) return this.emptyPayload(channelId, guildId, nowMs);
		const session = await this.reconcile(guildId, stored, nowMs);
		return this.toPayload(guildId, session, nowMs);
	}

	private async mutate(
		userId: UserID,
		channelId: ChannelID,
		change: (session: StoredSession, guildId: GuildID, nowMs: number) => Promise<StoredSession | null>,
		options: {requireControl?: boolean} = {},
	): Promise<MusicStatePayload> {
		const guildId = await this.assertCanControl(userId, channelId, options.requireControl ?? true);
		return this.mutateAsGuild(channelId, guildId, change);
	}

	/** The locked read-modify-write. Callers must already have checked permissions and done any slow lookups. */
	private async mutateAsGuild(
		channelId: ChannelID,
		guildId: GuildID,
		change: (session: StoredSession, guildId: GuildID, nowMs: number) => Promise<StoredSession | null>,
	): Promise<MusicStatePayload> {
		return this.withLock(channelId, async () => {
			const nowMs = this.now();
			const stored = await this.load(channelId);
			const current = stored ? await this.reconcile(guildId, stored, nowMs) : null;
			const base: StoredSession = current ?? {
				channelId: channelId.toString(),
				guildId: guildId.toString(),
				status: 'stopped',
				queue: [],
				index: 0,
				positionMs: 0,
				atMs: nowMs,
				repeat: 'off',
				shuffle: false,
				startedBy: null,
				revision: 0,
			};
			const changed = await change(base, guildId, nowMs);
			const next = changed ?? base;
			// Catching a stale session up (a track ended, the queue ran out) is a real change too: save and announce
			// it, otherwise the stored session keeps its old start time and later looks as if nobody was listening.
			const caughtUp = stored != null && base !== stored;
			const persist = changed != null || caughtUp;
			const withRevision = persist ? {...next, revision: base.revision + 1} : next;
			if (persist) await this.save(channelId, withRevision);
			const payload = await this.toPayload(guildId, withRevision, nowMs);
			if (persist) await this.broadcast(guildId, channelId, payload);
			return payload;
		});
	}

	async play(params: PlayParams): Promise<MusicStatePayload> {
		const {userId, channelId} = params;
		const guildId = await this.assertCanControl(userId, channelId);
		// Resolving sources can call Navidrome and write rows, so it happens before the lock is held.
		let ids: Array<MusicTrackID> = [];
		if (params.playlistId != null) {
			const playlist = await this.musicService.getPlaylist(guildId, params.playlistId);
			if (!playlist) {
				throw InputValidationError.fromCode('playlist_id', ValidationErrorCodes.SOUNDBOARD_SOUND_NOT_FOUND);
			}
			ids = playlist.trackIds;
		} else if (params.sources) {
			ids = await this.musicService.resolveSources(userId, guildId, params.sources);
		} else if (params.trackIds) {
			ids = params.trackIds;
		}
		const resolved = await this.musicService.filterPlayableTrackIds(
			guildId,
			ids.slice(0, MUSIC_MAX_QUEUE_LENGTH),
			params.sources != null,
		);
		if (resolved.length === 0) {
			throw InputValidationError.fromCode('track_ids', ValidationErrorCodes.SOUNDBOARD_SOUND_NOT_FOUND);
		}
		const shuffle = params.shuffle ?? (await this.musicService.getDefaultShuffle(guildId));
		return this.mutateAsGuild(channelId, guildId, async (session, _guildId, nowMs) => {
			const startIndex = Math.min(Math.max(0, params.startIndex ?? 0), resolved.length - 1);
			let queue = resolved;
			let index = startIndex;
			if (shuffle) {
				const first = resolved[startIndex] as string;
				queue = [first, ...shuffled(resolved.filter((_, i) => i !== startIndex))];
				index = 0;
			}
			return {
				...session,
				status: 'playing',
				queue,
				index,
				positionMs: 0,
				atMs: nowMs,
				repeat: params.repeat ?? session.repeat,
				shuffle,
				startedBy: userId.toString(),
			};
		});
	}

	async pause(userId: UserID, channelId: ChannelID): Promise<MusicStatePayload> {
		return this.mutate(userId, channelId, async (session, _guildId, nowMs) => {
			if (session.status !== 'playing') return null;
			return {...session, status: 'paused', positionMs: this.currentPositionMs(session, nowMs), atMs: nowMs};
		});
	}

	async resume(userId: UserID, channelId: ChannelID): Promise<MusicStatePayload> {
		return this.mutate(userId, channelId, async (session, _guildId, nowMs) => {
			if (session.status !== 'paused' || session.queue.length === 0) return null;
			return {...session, status: 'playing', atMs: nowMs};
		});
	}

	/**
	 * Pauses the session once the last person has left the voice channel, so music does not keep "playing" to an
	 * empty room and then carry on mid-track for whoever joins next. Best effort: never throws.
	 */
	async pauseIfEmpty(guildId: GuildID, channelId: ChannelID): Promise<void> {
		try {
			if (!this.musicService.isEnabled()) return;
			const listeners = await this.getVoiceUserIds(guildId, channelId);
			if (listeners.length > 0) return;
			await this.mutateAsGuild(channelId, guildId, async (session, _guildId, nowMs) => {
				if (session.status !== 'playing') return null;
				return {...session, status: 'paused', positionMs: this.currentPositionMs(session, nowMs), atMs: nowMs};
			});
		} catch (error) {
			Logger.warn({error, channelId: channelId.toString()}, 'Failed to pause music in an empty voice channel');
		}
	}

	async stop(userId: UserID, channelId: ChannelID): Promise<MusicStatePayload> {
		return this.mutate(userId, channelId, async (session, _guildId, nowMs) => {
			if (session.status === 'stopped') return null;
			return {...session, status: 'stopped', positionMs: 0, atMs: nowMs};
		});
	}

	async seek(userId: UserID, channelId: ChannelID, positionMs: number): Promise<MusicStatePayload> {
		return this.mutate(userId, channelId, async (session, guildId, nowMs) => {
			if (session.status === 'stopped') return null;
			const trackId = session.queue[session.index];
			const duration = trackId ? await this.trackDuration(guildId, trackId) : null;
			const clamped = duration == null ? positionMs : Math.min(positionMs, Math.max(0, duration - 500));
			return {...session, positionMs: clamped, atMs: nowMs};
		});
	}

	async next(userId: UserID, channelId: ChannelID, expectedTrackId?: MusicTrackID): Promise<MusicStatePayload> {
		return this.mutate(
			userId,
			channelId,
			async (session, guildId, nowMs) => {
				if (session.status === 'stopped') return null;
				const currentId = session.queue[session.index];
				if (expectedTrackId != null) {
					if (currentId !== expectedTrackId.toString()) return null;
					const duration = currentId ? await this.trackDuration(guildId, currentId) : null;
					const position = this.currentPositionMs(session, nowMs);
					if (duration != null && position < duration - END_OF_TRACK_TOLERANCE_MS) return null;
					return this.advance(session, nowMs, nowMs, false);
				}
				const advanced = this.advance(session, nowMs, nowMs, true);
				return advanced.status === 'stopped' && session.repeat === 'off' ? {...advanced} : advanced;
			},
			{requireControl: expectedTrackId == null},
		);
	}

	async previous(userId: UserID, channelId: ChannelID): Promise<MusicStatePayload> {
		return this.mutate(userId, channelId, async (session, _guildId, nowMs) => {
			if (session.status === 'stopped' || session.queue.length === 0) return null;
			const position = this.currentPositionMs(session, nowMs);
			const index = position > 3000 || session.index === 0 ? session.index : session.index - 1;
			return {...session, index, positionMs: 0, atMs: nowMs};
		});
	}

	async update(
		userId: UserID,
		channelId: ChannelID,
		patch: {repeat?: MusicRepeatMode; shuffle?: boolean},
	): Promise<MusicStatePayload> {
		return this.mutate(userId, channelId, async (session, _guildId, nowMs) => {
			if (session.queue.length === 0) return null;
			let next = {...session, atMs: session.status === 'playing' ? session.atMs : nowMs};
			if (patch.repeat !== undefined) next = {...next, repeat: patch.repeat};
			if (patch.shuffle !== undefined && patch.shuffle !== session.shuffle) {
				if (patch.shuffle) {
					const head = next.queue.slice(0, next.index + 1);
					next = {...next, shuffle: true, queue: [...head, ...shuffled(next.queue.slice(next.index + 1))]};
				} else {
					next = {...next, shuffle: false};
				}
			}
			return next;
		});
	}
}
