// SPDX-License-Identifier: AGPL-3.0-or-later

import crypto from 'node:crypto';
import {Permissions} from '@fluxer/constants/src/ChannelConstants';
import {
	isMusicSubsonicSource,
	MUSIC_ARTIST_MAX_LENGTH,
	MUSIC_DEFAULT_MAX_DURATION_MS,
	MUSIC_DEFAULT_MAX_TRACKS,
	MUSIC_MAX_BYTES,
	MUSIC_MAX_PLAYLISTS,
	MUSIC_MAX_QUEUE_LENGTH,
	MUSIC_MIN_DURATION_MS,
	MUSIC_NAME_MAX_LENGTH,
	MUSIC_NAVIDROME_RANDOM_SAMPLE,
	MUSIC_SOURCE_SUBSONIC,
	MUSIC_SOURCE_SUBSONIC_STREAM,
	MUSIC_SOURCE_UPLOAD,
	MUSIC_TRACK_EXT_TO_MIME,
	MUSIC_TRACK_PATH_PREFIX,
	type MusicNavidromeAddPermission,
	type MusicSourceType,
	type MusicTrackExtension,
	musicTrackExtensionFromFormat,
	musicTrackExtensionFromMime,
	normalizeNavidromeAddPermission,
} from '@fluxer/constants/src/MusicConstants';
import {ValidationErrorCodes} from '@fluxer/constants/src/ValidationErrorCodes';
import {FeatureTemporarilyDisabledError} from '@fluxer/errors/src/domains/core/FeatureTemporarilyDisabledError';
import {InputValidationError} from '@fluxer/errors/src/domains/core/InputValidationError';
import type {UserPartialResponse} from '@fluxer/schema/src/domains/user/UserResponseSchemas';
import {generateSnowflake} from '@fluxer/snowflake/src/Snowflake';
import {
	createMusicPlaylistID,
	createMusicTrackID,
	type GuildID,
	type MusicPlaylistID,
	type MusicTrackID,
	type UserID,
} from '../../BrandedTypes';
import {Config} from '../../Config';
import type {IGatewayService} from '../../infrastructure/IGatewayService';
import type {IMediaService} from '../../infrastructure/IMediaService';
import type {IStorageService} from '../../infrastructure/IStorageService';
import type {UserCacheService} from '../../infrastructure/UserCacheService';
import {Logger} from '../../Logger';
import type {LimitConfigService} from '../../limits/LimitConfigService';
import {resolveLimitSafe} from '../../limits/LimitConfigUtils';
import {createLimitMatchContext} from '../../limits/LimitMatchContextBuilder';
import type {RequestCache} from '../../middleware/RequestCacheMiddleware';
import {GuildMusicTrack} from '../../models/GuildMusicTrack';
import {requirePermission} from '../../utils/PermissionUtils';
import type {GuildMusicPlaylist, GuildMusicRepository} from './GuildMusicRepository';
import {createMusicStreamToken} from './subsonic/MusicStreamToken';
import {decryptNavidromePassword, encryptNavidromePassword} from './subsonic/NavidromeCredentials';
import {checkNavidromeUrl, normalizeNavidromeUrl} from './subsonic/NavidromeNetwork';
import {SubsonicAuthError, SubsonicClient, type SubsonicSong} from './subsonic/SubsonicClient';

// Queue-only Navidrome rows older than this are removed. A session lives at most 12 h per activity.
const QUEUE_ROW_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const QUEUE_ROW_GC_BATCH = 200;

interface UploadMusicTrackParams {
	userId: UserID;
	guildId: GuildID;
	name: string;
	artist?: string | null;
	base64Audio: string;
}

interface UpdateMusicTrackParams {
	userId: UserID;
	guildId: GuildID;
	trackId: MusicTrackID;
	name?: string;
	artist?: string | null;
}

export interface MusicTrackEntry {
	track: GuildMusicTrack;
	url: string;
	user: UserPartialResponse | null;
}

export interface MusicLimits {
	maxTracks: number;
	maxTrackDurationMs: number;
	maxTrackBytes: number;
}

export class GuildMusicService {
	constructor(
		private readonly repository: GuildMusicRepository,
		private readonly storageService: IStorageService,
		private readonly mediaService: IMediaService,
		private readonly gatewayService: IGatewayService,
		private readonly userCacheService: UserCacheService,
		private readonly limitConfigService: LimitConfigService,
	) {}

	private instanceLimits(): MusicLimits & {enabled: boolean} {
		const snapshot = this.limitConfigService.getConfigSnapshot();
		const ctx = createLimitMatchContext({user: null});
		return {
			maxTracks: resolveLimitSafe(snapshot, ctx, 'max_music_tracks_per_guild', MUSIC_DEFAULT_MAX_TRACKS, 'guild'),
			maxTrackDurationMs: resolveLimitSafe(
				snapshot,
				ctx,
				'max_music_track_duration_ms',
				MUSIC_DEFAULT_MAX_DURATION_MS,
				'guild',
			),
			maxTrackBytes: MUSIC_MAX_BYTES,
			enabled: resolveLimitSafe(snapshot, ctx, 'feature_guild_music', 1, 'guild') !== 0,
		};
	}

	isEnabled(): boolean {
		return this.instanceLimits().enabled;
	}

	assertEnabled(): void {
		if (!this.instanceLimits().enabled) {
			throw new FeatureTemporarilyDisabledError();
		}
	}

	getLimits(): MusicLimits {
		const {maxTracks, maxTrackDurationMs, maxTrackBytes} = this.instanceLimits();
		return {maxTracks, maxTrackDurationMs, maxTrackBytes};
	}

	cdnUrlFor(track: GuildMusicTrack): string {
		if (isMusicSubsonicSource(track.source)) {
			const token = createMusicStreamToken(
				Config.mediaProxy.secretKey,
				'stream',
				track.sourceRef ?? track.hash,
				track.guildId.toString(),
			);
			return `${Config.endpoints.apiPublic}/music/stream/${token}`;
		}
		return `${Config.endpoints.media}/${MUSIC_TRACK_PATH_PREFIX}/${track.guildId}/${track.hash}.${track.extension}`;
	}

	private s3KeyFor(guildId: GuildID, hash: string, extension: MusicTrackExtension): string {
		return `${MUSIC_TRACK_PATH_PREFIX}/${guildId}/${hash}.${extension}`;
	}

	private async resolveUsers(
		tracks: ReadonlyArray<GuildMusicTrack>,
		requestCache: RequestCache,
	): Promise<Map<UserID, UserPartialResponse>> {
		const userIds = [...new Set(tracks.map((track) => track.creatorId))];
		return this.userCacheService.getUserPartialResponses(userIds, requestCache);
	}

	async listLibrary(
		userId: UserID,
		guildId: GuildID,
		requestCache: RequestCache,
	): Promise<{tracks: Array<MusicTrackEntry>; playlists: Array<GuildMusicPlaylist>; limits: MusicLimits}> {
		await this.gatewayService.getGuildData({guildId, userId});
		const [allTracks, playlists] = await Promise.all([
			this.repository.listTracks(guildId),
			this.repository.listPlaylists(guildId),
		]);
		const tracks = this.libraryTracks(allTracks);
		const users = await this.resolveUsers(tracks, requestCache);
		return {
			tracks: tracks.map((track) => ({track, url: this.cdnUrlFor(track), user: users.get(track.creatorId) ?? null})),
			playlists,
			limits: this.getLimits(),
		};
	}

	async getTrackEntry(guildId: GuildID, trackId: MusicTrackID): Promise<MusicTrackEntry | null> {
		const track = await this.repository.getTrack(guildId, trackId);
		if (!track) return null;
		return {track, url: this.cdnUrlFor(track), user: null};
	}

	async getPlaylist(guildId: GuildID, playlistId: MusicPlaylistID): Promise<GuildMusicPlaylist | null> {
		return this.repository.getPlaylist(guildId, playlistId);
	}

	async upload(params: UploadMusicTrackParams, requestCache: RequestCache): Promise<MusicTrackEntry> {
		const {userId, guildId, base64Audio} = params;
		this.assertEnabled();
		await requirePermission(this.gatewayService, {guildId, userId, permission: Permissions.CREATE_EXPRESSIONS});
		const name = this.normalizeText(params.name, 'name');
		const artist = params.artist == null ? null : this.normalizeText(params.artist, 'artist');
		const existing = this.libraryTracks(await this.repository.listTracks(guildId));
		const limits = this.getLimits();
		if (existing.length >= limits.maxTracks) {
			throw InputValidationError.fromCode('audio', ValidationErrorCodes.SOUNDBOARD_SOUND_QUOTA_REACHED, {
				max: limits.maxTracks,
			});
		}
		const trimmed = base64Audio.includes(',') ? (base64Audio.split(',')[1] ?? '') : base64Audio;
		const bytes = Buffer.from(trimmed, 'base64');
		if (bytes.length === 0) {
			throw InputValidationError.fromCode('audio', ValidationErrorCodes.INVALID_BASE64_FORMAT);
		}
		if (bytes.length > limits.maxTrackBytes) {
			throw InputValidationError.fromCode('audio', ValidationErrorCodes.SOUNDBOARD_SOUND_SIZE_EXCEEDS_LIMIT, {
				max_bytes: limits.maxTrackBytes,
			});
		}
		const metadata = await this.mediaService.getMetadata({
			type: 'base64',
			base64: trimmed,
			version: 2,
			nsfw: 'allow',
		});
		if (!metadata) {
			throw InputValidationError.fromCode('audio', ValidationErrorCodes.SOUNDBOARD_SOUND_INVALID_FORMAT);
		}
		const extension =
			musicTrackExtensionFromFormat(metadata.format) ?? musicTrackExtensionFromMime(metadata.content_type);
		if (!extension) {
			throw InputValidationError.fromCode('audio', ValidationErrorCodes.SOUNDBOARD_SOUND_INVALID_FORMAT, {
				format: metadata.format ?? metadata.content_type ?? 'unknown',
			});
		}
		const durationMs =
			typeof metadata.duration === 'number' && Number.isFinite(metadata.duration)
				? Math.round(metadata.duration * 1000)
				: null;
		if (durationMs == null) {
			throw InputValidationError.fromCode('audio', ValidationErrorCodes.SOUNDBOARD_SOUND_INVALID_FORMAT);
		}
		if (durationMs > limits.maxTrackDurationMs) {
			throw InputValidationError.fromCode('audio', ValidationErrorCodes.SOUNDBOARD_SOUND_DURATION_EXCEEDS_LIMIT, {
				max_ms: limits.maxTrackDurationMs,
			});
		}
		if (durationMs < MUSIC_MIN_DURATION_MS) {
			throw InputValidationError.fromCode('audio', ValidationErrorCodes.SOUNDBOARD_SOUND_DURATION_EXCEEDS_LIMIT, {
				min_ms: MUSIC_MIN_DURATION_MS,
			});
		}
		const hash = crypto.createHash('md5').update(bytes).digest('hex').slice(0, 16);
		const contentType = MUSIC_TRACK_EXT_TO_MIME[extension];
		const s3Key = this.s3KeyFor(guildId, hash, extension);
		// An identical upload shares this object with an existing track, so a rollback must leave it alone.
		const keyInUse = existing.some((track) => track.hash === hash && track.extension === extension);
		try {
			await this.storageService.uploadObject({
				bucket: Config.s3.buckets.cdn,
				key: s3Key,
				body: new Uint8Array(bytes),
				contentType,
			});
		} catch (error) {
			Logger.error({error, guildId: guildId.toString(), s3Key}, 'Failed to upload music track to S3');
			throw InputValidationError.fromCode('audio', ValidationErrorCodes.FAILED_TO_UPLOAD_IMAGE);
		}
		const track = new GuildMusicTrack({
			guild_id: guildId,
			track_id: createMusicTrackID(generateSnowflake()),
			name,
			artist,
			creator_id: userId,
			hash,
			extension,
			content_type: contentType,
			duration_ms: durationMs,
			size_bytes: bytes.length,
			source: 'upload',
			source_ref: null,
			created_at: new Date(),
			version: 1,
		});
		try {
			await this.repository.upsertTrack(track);
		} catch (error) {
			Logger.error({error, guildId: guildId.toString(), s3Key}, 'Failed to persist music track; rolling back S3');
			if (!keyInUse) {
				await this.storageService.deleteObject(Config.s3.buckets.cdn, s3Key).catch(() => {});
			}
			throw error;
		}
		const users = await this.resolveUsers([track], requestCache);
		await this.dispatchLibraryUpdate(guildId);
		return {track, url: this.cdnUrlFor(track), user: users.get(track.creatorId) ?? null};
	}

	private async loadNavidromeSettings(guildId: GuildID) {
		const row = await this.repository.getSettings(guildId);
		return {
			enabled: row?.navidrome_enabled === true,
			addPermission: normalizeNavidromeAddPermission(row?.navidrome_add_permission),
			version: row?.version ?? 0,
			url: row?.navidrome_url ?? null,
			username: row?.navidrome_username ?? null,
			passwordBlob: row?.navidrome_password ?? null,
			defaultShuffle: row?.default_shuffle === true,
		};
	}

	private readonly navidromeClients = new Map<string, {key: string; client: SubsonicClient}>();

	/** The community's own Navidrome connection, or null when it has not been set up (or cannot be decrypted). */
	private navidromeClientFor(
		guildId: GuildID,
		settings: Awaited<ReturnType<GuildMusicService['loadNavidromeSettings']>>,
	): SubsonicClient | null {
		if (!settings.url || !settings.username) return null;
		const key = guildId.toString();
		// Keyed by the connection itself: two concurrent saves can end up with the same version number.
		const connectionKey = `${settings.version}|${settings.url}|${settings.username}|${settings.passwordBlob}`;
		const cached = this.navidromeClients.get(key);
		if (cached && cached.key === connectionKey) return cached.client;
		const password = decryptNavidromePassword(settings.passwordBlob);
		if (!password) return null;
		if (this.navidromeClients.size >= 500) this.navidromeClients.clear();
		const client = new SubsonicClient({baseUrl: settings.url, username: settings.username, password});
		this.navidromeClients.set(key, {key: connectionKey, client});
		return client;
	}

	private navidromeAddPermissionFlag(level: MusicNavidromeAddPermission): bigint {
		switch (level) {
			case 'create_expressions':
				return Permissions.CREATE_EXPRESSIONS;
			case 'manage_expressions':
				return Permissions.MANAGE_EXPRESSIONS;
			default:
				return Permissions.MANAGE_GUILD;
		}
	}

	/** What the music popover needs to know: is Navidrome usable here, and who may use it. */
	async navidromeStatus(
		userId: UserID,
		guildId: GuildID,
	): Promise<{enabled: boolean; add_permission: MusicNavidromeAddPermission}> {
		await this.gatewayService.getGuildData({guildId, userId});
		const settings = await this.loadNavidromeSettings(guildId);
		return {
			enabled: this.instanceLimits().enabled && settings.enabled && this.navidromeClientFor(guildId, settings) != null,
			add_permission: settings.addPermission,
		};
	}

	/** Checks the user is in the guild and the community has Navidrome connected and on, then returns its client. */
	async assertSubsonicAccess(userId: UserID, guildId: GuildID) {
		this.assertEnabled();
		await this.gatewayService.getGuildData({guildId, userId});
		const settings = await this.loadNavidromeSettings(guildId);
		const client = settings.enabled ? this.navidromeClientFor(guildId, settings) : null;
		if (!client) {
			throw new FeatureTemporarilyDisabledError();
		}
		return client;
	}

	/** The client for stream and cover requests, or null the moment the community turns Navidrome off. */
	async activeNavidromeClient(guildId: GuildID): Promise<SubsonicClient | null> {
		if (!this.instanceLimits().enabled) return null;
		const settings = await this.loadNavidromeSettings(guildId);
		return settings.enabled ? this.navidromeClientFor(guildId, settings) : null;
	}

	async isNavidromeActiveForGuild(guildId: GuildID): Promise<boolean> {
		return (await this.activeNavidromeClient(guildId)) != null;
	}

	/** Whether a plain Play starts shuffled in this community. */
	async getDefaultShuffle(guildId: GuildID): Promise<boolean> {
		return (await this.loadNavidromeSettings(guildId)).defaultShuffle;
	}

	/** The caller's own music volume and mute choice, or nulls when they never saved one. */
	async getUserPreferences(userId: UserID): Promise<{volume_percent: number | null; muted: boolean | null}> {
		const row = await this.repository.getUserPreferences(userId);
		return {volume_percent: row?.volume_percent ?? null, muted: row?.muted ?? null};
	}

	async setUserPreferences(
		userId: UserID,
		patch: {volumePercent?: number; muted?: boolean},
	): Promise<{volume_percent: number | null; muted: boolean | null}> {
		const row = await this.repository.getUserPreferences(userId);
		await this.repository.setUserPreferences({
			user_id: userId,
			volume_percent: patch.volumePercent ?? row?.volume_percent ?? null,
			muted: patch.muted ?? row?.muted ?? null,
			version: 1,
		});
		return this.getUserPreferences(userId);
	}

	/** The caller's own ticked music sources in this community, or null when they never saved any. */
	async getSourcePreferences(userId: UserID, guildId: GuildID): Promise<Array<string> | null> {
		await this.gatewayService.getGuildData({guildId, userId});
		return this.repository.getUserSources(userId, guildId);
	}

	async setSourcePreferences(userId: UserID, guildId: GuildID, keys: ReadonlyArray<string>): Promise<Array<string>> {
		await this.gatewayService.getGuildData({guildId, userId});
		const unique = [...new Set(keys)];
		await this.repository.setUserSources(userId, guildId, unique);
		return unique;
	}

	async getSettings(userId: UserID, guildId: GuildID) {
		await requirePermission(this.gatewayService, {guildId, userId, permission: Permissions.MANAGE_GUILD});
		return this.settingsView(await this.loadNavidromeSettings(guildId));
	}

	private settingsView(settings: Awaited<ReturnType<GuildMusicService['loadNavidromeSettings']>>) {
		return {
			navidrome_enabled: settings.enabled,
			navidrome_add_permission: settings.addPermission,
			navidrome_url: settings.url,
			navidrome_username: settings.username,
			navidrome_password_set: settings.passwordBlob != null,
			default_shuffle: settings.defaultShuffle,
		};
	}

	async updateSettings(params: {
		userId: UserID;
		guildId: GuildID;
		navidromeEnabled?: boolean;
		navidromeAddPermission?: MusicNavidromeAddPermission;
		navidromeUrl?: string | null;
		navidromeUsername?: string | null;
		navidromePassword?: string | null;
		defaultShuffle?: boolean;
	}) {
		const {userId, guildId} = params;
		this.assertEnabled();
		await requirePermission(this.gatewayService, {guildId, userId, permission: Permissions.MANAGE_GUILD});
		const current = await this.loadNavidromeSettings(guildId);
		let url = current.url;
		let username = current.username;
		let passwordBlob = current.passwordBlob;
		if (params.navidromeUrl !== undefined) {
			const requested = params.navidromeUrl?.trim() ?? '';
			if (requested === '') {
				url = null;
			} else {
				const normalized = normalizeNavidromeUrl(requested);
				if (!normalized) {
					throw InputValidationError.fromCode('navidrome_url', ValidationErrorCodes.INVALID_URL_FORMAT);
				}
				if ((await checkNavidromeUrl(normalized)) !== 'ok') {
					throw InputValidationError.fromCode('navidrome_url', ValidationErrorCodes.URL_NOT_PUBLICLY_ROUTABLE);
				}
				url = normalized;
			}
		}
		if (params.navidromeUsername !== undefined) {
			username = params.navidromeUsername?.trim() || null;
		}
		if (params.navidromePassword !== undefined) {
			passwordBlob = params.navidromePassword ? encryptNavidromePassword(params.navidromePassword) : null;
		} else if (url !== current.url) {
			// A stored password must never be sent to a different server than the one it was saved for.
			passwordBlob = null;
		}
		if (url === null) {
			username = null;
			passwordBlob = null;
		}
		const connected = url != null && username != null && passwordBlob != null;
		const enabled = connected && (params.navidromeEnabled ?? current.enabled);
		if (params.navidromeEnabled === true && !connected) {
			throw new FeatureTemporarilyDisabledError();
		}
		const next = {
			guild_id: guildId,
			navidrome_enabled: enabled,
			navidrome_add_permission: params.navidromeAddPermission ?? current.addPermission,
			navidrome_url: url,
			navidrome_username: username,
			navidrome_password: passwordBlob,
			default_shuffle: params.defaultShuffle ?? current.defaultShuffle,
			version: current.version + 1,
		};
		await this.repository.upsertSettings(next);
		this.navidromeClients.delete(guildId.toString());
		// Song ids belong to one server: they mean nothing (or the wrong song) on another.
		if (current.url !== null && url !== current.url) await this.purgeNavidromeTracks(guildId);
		await this.dispatchLibraryUpdate(guildId);
		return this.settingsView(await this.loadNavidromeSettings(guildId));
	}

	/** Removes every Navidrome-sourced track (and strips them from playlists) after the server changed. */
	private async purgeNavidromeTracks(guildId: GuildID): Promise<void> {
		const tracks = (await this.repository.listTracks(guildId)).filter((track) => isMusicSubsonicSource(track.source));
		if (tracks.length === 0) return;
		const ids = new Set(tracks.map((track) => track.trackId.toString()));
		for (const track of tracks) await this.repository.deleteTrack(guildId, track.trackId);
		for (const playlist of await this.repository.listPlaylists(guildId)) {
			if (!playlist.trackIds.some((id) => ids.has(id.toString()))) continue;
			await this.repository.upsertPlaylist({
				...playlist,
				trackIds: playlist.trackIds.filter((id) => !ids.has(id.toString())),
				version: playlist.version + 1,
			});
		}
	}

	/**
	 * Tries a Navidrome address and login without saving anything. The stored password is only used for the
	 * server it was saved for, so this can never be turned into a way to send it somewhere else.
	 */
	async testNavidromeConnection(params: {
		userId: UserID;
		guildId: GuildID;
		url: string;
		username: string;
		password?: string | null;
	}): Promise<{
		ok: boolean;
		server: string | null;
		error: 'invalid_url' | 'blocked' | 'unreachable' | 'auth_failed' | 'no_password' | null;
	}> {
		const {userId, guildId} = params;
		this.assertEnabled();
		await requirePermission(this.gatewayService, {guildId, userId, permission: Permissions.MANAGE_GUILD});
		const normalized = normalizeNavidromeUrl(params.url);
		if (!normalized) return {ok: false, server: null, error: 'invalid_url'};
		if ((await checkNavidromeUrl(normalized)) !== 'ok') return {ok: false, server: null, error: 'blocked'};
		const current = await this.loadNavidromeSettings(guildId);
		const password = params.password
			? params.password
			: normalized === current.url
				? decryptNavidromePassword(current.passwordBlob)
				: null;
		if (!password) return {ok: false, server: null, error: 'no_password'};
		try {
			const server = await new SubsonicClient({baseUrl: normalized, username: params.username.trim(), password}).ping();
			return {ok: true, server, error: null};
		} catch (error) {
			return {ok: false, server: null, error: error instanceof SubsonicAuthError ? 'auth_failed' : 'unreachable'};
		}
	}

	/** Tracks a member can see and that count toward the library limit (queue-only Navidrome rows are hidden). */
	private libraryTracks(tracks: ReadonlyArray<GuildMusicTrack>): Array<GuildMusicTrack> {
		return tracks.filter((track) => track.source !== MUSIC_SOURCE_SUBSONIC_STREAM);
	}

	/**
	 * Keeps only ids that exist, in order, as strings. Explicit lists must not reach queue-only Navidrome rows
	 * (they bypass the add permission); only ids the server itself produced from sources may.
	 */
	async filterPlayableTrackIds(
		guildId: GuildID,
		ids: ReadonlyArray<MusicTrackID>,
		allowQueueOnly: boolean,
	): Promise<Array<string>> {
		const tracks = await this.repository.listTracks(guildId);
		const playable = new Set(
			(allowQueueOnly ? tracks : this.libraryTracks(tracks)).map((track) => track.trackId.toString()),
		);
		return ids.map((id) => id.toString()).filter((id) => playable.has(id));
	}

	/** Navidrome must be on for the guild and the user must hold the community's chosen permission. */
	private async assertNavidromeUse(userId: UserID, guildId: GuildID) {
		this.assertEnabled();
		const settings = await this.loadNavidromeSettings(guildId);
		const client = settings.enabled ? this.navidromeClientFor(guildId, settings) : null;
		if (!client) {
			throw new FeatureTemporarilyDisabledError();
		}
		await requirePermission(this.gatewayService, {
			guildId,
			userId,
			permission: this.navidromeAddPermissionFlag(settings.addPermission),
		});
		return client;
	}

	private trackFromSubsonicSong(
		guildId: GuildID,
		userId: UserID,
		song: SubsonicSong,
		source: string,
		limits: MusicLimits,
	): {track: GuildMusicTrack} | {reason: string} {
		if (!song.id) return {reason: 'not_found'};
		const extension = musicTrackExtensionFromFormat(song.suffix) ?? musicTrackExtensionFromMime(song.contentType);
		if (!extension) return {reason: 'unsupported_format'};
		if (song.durationMs < MUSIC_MIN_DURATION_MS || song.durationMs > limits.maxTrackDurationMs) {
			return {reason: 'duration_out_of_range'};
		}
		return {
			track: new GuildMusicTrack({
				guild_id: guildId,
				track_id: createMusicTrackID(generateSnowflake()),
				name: this.normalizeText(song.title, 'name').slice(0, MUSIC_NAME_MAX_LENGTH),
				artist: song.artist ? song.artist.trim().slice(0, MUSIC_ARTIST_MAX_LENGTH) : null,
				creator_id: userId,
				hash: song.id,
				extension,
				content_type: MUSIC_TRACK_EXT_TO_MIME[extension],
				duration_ms: song.durationMs,
				size_bytes: song.sizeBytes,
				source,
				source_ref: song.id,
				created_at: new Date(),
				version: 1,
			}),
		};
	}

	/**
	 * Adds Navidrome songs to the guild library by reference. Nothing is copied: the track row
	 * stores the song id and the audio is proxied from Navidrome when played.
	 */
	async addSubsonicTracks(
		params: {userId: UserID; guildId: GuildID; songIds: ReadonlyArray<string>},
		requestCache: RequestCache,
	): Promise<{added: Array<MusicTrackEntry>; skipped: Array<{song_id: string; reason: string}>}> {
		const {userId, guildId} = params;
		const client = await this.assertNavidromeUse(userId, guildId);
		const all = await this.repository.listTracks(guildId);
		const visibleCount = this.libraryTracks(all).length;
		const limits = this.getLimits();
		const bySongId = new Map(
			all
				.filter((track) => isMusicSubsonicSource(track.source) && track.sourceRef)
				.map((track) => [track.sourceRef, track]),
		);
		const added: Array<GuildMusicTrack> = [];
		const skipped: Array<{song_id: string; reason: string}> = [];
		for (const songId of new Set(params.songIds)) {
			const known = bySongId.get(songId);
			if (known && known.source === MUSIC_SOURCE_SUBSONIC) {
				skipped.push({song_id: songId, reason: 'already_added'});
				continue;
			}
			if (visibleCount + added.length >= limits.maxTracks) {
				skipped.push({song_id: songId, reason: 'library_full'});
				continue;
			}
			if (known) {
				// Already materialised for playback: promote it into the visible library.
				const promoted = new GuildMusicTrack({
					...known.toRow(),
					source: MUSIC_SOURCE_SUBSONIC,
					creator_id: userId,
					version: known.version + 1,
				});
				await this.repository.upsertTrack(promoted);
				added.push(promoted);
				continue;
			}
			const song = await client.getSong(songId).catch((error) => {
				if (error instanceof SubsonicAuthError) throw error;
				return null;
			});
			const built = song ? this.trackFromSubsonicSong(guildId, userId, song, MUSIC_SOURCE_SUBSONIC, limits) : null;
			if (!built || 'reason' in built) {
				skipped.push({song_id: songId, reason: built ? built.reason : 'not_found'});
				continue;
			}
			await this.repository.upsertTrack(built.track);
			added.push(built.track);
		}
		if (added.length > 0) await this.dispatchLibraryUpdate(guildId);
		const users = await this.resolveUsers(added, requestCache);
		return {
			added: added.map((track) => ({track, url: this.cdnUrlFor(track), user: users.get(track.creatorId) ?? null})),
			skipped,
		};
	}

	/** Makes sure every playable Navidrome song has a track row so the session can queue it by id. */
	private async ensureQueueTracks(
		guildId: GuildID,
		userId: UserID,
		songs: ReadonlyArray<SubsonicSong>,
	): Promise<Array<GuildMusicTrack>> {
		const all = await this.repository.listTracks(guildId);
		const cutoff = Date.now() - QUEUE_ROW_MAX_AGE_MS;
		const stale = all
			.filter((track) => track.source === MUSIC_SOURCE_SUBSONIC_STREAM && track.createdAt.getTime() < cutoff)
			.slice(0, QUEUE_ROW_GC_BATCH);
		for (const track of stale) await this.repository.deleteTrack(guildId, track.trackId);
		const staleIds = new Set(stale.map((track) => track.trackId.toString()));
		const bySongId = new Map(
			all
				.filter((track) => !staleIds.has(track.trackId.toString()))
				.filter((track) => isMusicSubsonicSource(track.source) && track.sourceRef)
				.map((track) => [track.sourceRef, track]),
		);
		const limits = this.getLimits();
		const out: Array<GuildMusicTrack> = [];
		for (const song of songs) {
			const known = bySongId.get(song.id);
			if (known) {
				out.push(known);
				continue;
			}
			const built = this.trackFromSubsonicSong(guildId, userId, song, MUSIC_SOURCE_SUBSONIC_STREAM, limits);
			if ('reason' in built) continue;
			await this.repository.upsertTrack(built.track);
			bySongId.set(song.id, built.track);
			out.push(built.track);
		}
		return out;
	}

	/**
	 * Turns the sources a member ticked (community library, playlists, Navidrome) into one ordered,
	 * de-duplicated list of track ids for the queue.
	 */
	async resolveSources(
		userId: UserID,
		guildId: GuildID,
		sources: ReadonlyArray<{type: MusicSourceType; id?: string | undefined}>,
	): Promise<Array<MusicTrackID>> {
		const ids: Array<MusicTrackID> = [];
		const seen = new Set<string>();
		const push = (id: MusicTrackID) => {
			const key = id.toString();
			if (seen.has(key) || ids.length >= MUSIC_MAX_QUEUE_LENGTH) return;
			seen.add(key);
			ids.push(id);
		};
		for (const source of sources) {
			if (source.type === 'library') {
				for (const track of this.libraryTracks(await this.repository.listTracks(guildId))) push(track.trackId);
			} else if (source.type === 'playlist') {
				if (!source.id || !/^\d+$/.test(source.id)) {
					throw InputValidationError.fromCode('sources', ValidationErrorCodes.SOUNDBOARD_SOUND_NOT_FOUND);
				}
				const playlist = await this.repository.getPlaylist(guildId, createMusicPlaylistID(BigInt(source.id)));
				if (!playlist) {
					throw InputValidationError.fromCode('sources', ValidationErrorCodes.SOUNDBOARD_SOUND_NOT_FOUND);
				}
				for (const trackId of playlist.trackIds) push(trackId);
			} else {
				const client = await this.assertNavidromeUse(userId, guildId);
				const songs =
					source.type === 'navidrome_library'
						? await client.randomSongs(MUSIC_NAVIDROME_RANDOM_SAMPLE)
						: source.id
							? (await client.getPlaylist(source.id)).songs.slice(0, MUSIC_MAX_QUEUE_LENGTH)
							: [];
				for (const track of await this.ensureQueueTracks(guildId, userId, songs)) push(track.trackId);
			}
		}
		return ids;
	}

	async update(params: UpdateMusicTrackParams, requestCache: RequestCache): Promise<MusicTrackEntry> {
		const {userId, guildId, trackId} = params;
		const existing = await this.repository.getTrack(guildId, trackId);
		if (!existing) {
			throw InputValidationError.fromCode('track_id', ValidationErrorCodes.SOUNDBOARD_SOUND_NOT_FOUND);
		}
		await this.checkModifyPermission({userId, guildId, creatorId: existing.creatorId});
		const next = new GuildMusicTrack({
			...existing.toRow(),
			name: params.name !== undefined ? this.normalizeText(params.name, 'name') : existing.name,
			artist:
				params.artist !== undefined
					? params.artist === null
						? null
						: this.normalizeText(params.artist, 'artist')
					: existing.artist,
			version: existing.version + 1,
		});
		await this.repository.upsertTrack(next);
		const users = await this.resolveUsers([next], requestCache);
		await this.dispatchLibraryUpdate(guildId);
		return {track: next, url: this.cdnUrlFor(next), user: users.get(next.creatorId) ?? null};
	}

	async delete(userId: UserID, guildId: GuildID, trackId: MusicTrackID): Promise<void> {
		const existing = await this.repository.getTrack(guildId, trackId);
		if (!existing) return;
		await this.checkModifyPermission({userId, guildId, creatorId: existing.creatorId});
		await this.repository.deleteTrack(guildId, trackId);
		const sharedHash = (await this.repository.listTracks(guildId)).some((track) => track.hash === existing.hash);
		if (!sharedHash && existing.source === MUSIC_SOURCE_UPLOAD) {
			const s3Key = this.s3KeyFor(guildId, existing.hash, existing.extension as MusicTrackExtension);
			await this.storageService.deleteObject(Config.s3.buckets.cdn, s3Key).catch((error) => {
				Logger.error({error, guildId: guildId.toString(), s3Key}, 'Failed to delete music track from S3');
			});
		}
		const playlists = await this.repository.listPlaylists(guildId);
		for (const playlist of playlists) {
			if (!playlist.trackIds.includes(trackId)) continue;
			await this.repository.upsertPlaylist({
				...playlist,
				trackIds: playlist.trackIds.filter((id) => id !== trackId),
				version: playlist.version + 1,
			});
		}
		await this.dispatchLibraryUpdate(guildId);
	}

	async createPlaylist(params: {
		userId: UserID;
		guildId: GuildID;
		name: string;
		trackIds: Array<MusicTrackID>;
	}): Promise<GuildMusicPlaylist> {
		const {userId, guildId} = params;
		this.assertEnabled();
		await requirePermission(this.gatewayService, {guildId, userId, permission: Permissions.CREATE_EXPRESSIONS});
		const existing = await this.repository.listPlaylists(guildId);
		if (existing.length >= MUSIC_MAX_PLAYLISTS) {
			throw InputValidationError.fromCode('name', ValidationErrorCodes.SOUNDBOARD_SOUND_QUOTA_REACHED, {
				max: MUSIC_MAX_PLAYLISTS,
			});
		}
		const trackIds = await this.validateTrackIds(guildId, params.trackIds);
		const playlist: GuildMusicPlaylist = {
			guildId,
			playlistId: createMusicPlaylistID(generateSnowflake()),
			name: this.normalizeText(params.name, 'name'),
			trackIds,
			creatorId: userId,
			createdAt: new Date(),
			version: 1,
		};
		await this.repository.upsertPlaylist(playlist);
		await this.dispatchLibraryUpdate(guildId);
		return playlist;
	}

	async updatePlaylist(params: {
		userId: UserID;
		guildId: GuildID;
		playlistId: MusicPlaylistID;
		name?: string;
		trackIds?: Array<MusicTrackID>;
	}): Promise<GuildMusicPlaylist> {
		const {userId, guildId, playlistId} = params;
		const existing = await this.repository.getPlaylist(guildId, playlistId);
		if (!existing) {
			throw InputValidationError.fromCode('playlist_id', ValidationErrorCodes.SOUNDBOARD_SOUND_NOT_FOUND);
		}
		await this.checkModifyPermission({userId, guildId, creatorId: existing.creatorId});
		const next: GuildMusicPlaylist = {
			...existing,
			name: params.name !== undefined ? this.normalizeText(params.name, 'name') : existing.name,
			trackIds:
				params.trackIds !== undefined ? await this.validateTrackIds(guildId, params.trackIds) : existing.trackIds,
			version: existing.version + 1,
		};
		await this.repository.upsertPlaylist(next);
		await this.dispatchLibraryUpdate(guildId);
		return next;
	}

	async deletePlaylist(userId: UserID, guildId: GuildID, playlistId: MusicPlaylistID): Promise<void> {
		const existing = await this.repository.getPlaylist(guildId, playlistId);
		if (!existing) return;
		await this.checkModifyPermission({userId, guildId, creatorId: existing.creatorId});
		await this.repository.deletePlaylist(guildId, playlistId);
		await this.dispatchLibraryUpdate(guildId);
	}

	private async validateTrackIds(
		guildId: GuildID,
		trackIds: ReadonlyArray<MusicTrackID>,
	): Promise<Array<MusicTrackID>> {
		if (trackIds.length === 0) return [];
		const known = new Set(this.libraryTracks(await this.repository.listTracks(guildId)).map((track) => track.trackId));
		for (const trackId of trackIds) {
			if (!known.has(trackId)) {
				throw InputValidationError.fromCode('track_ids', ValidationErrorCodes.SOUNDBOARD_SOUND_NOT_FOUND);
			}
		}
		return [...trackIds];
	}

	private normalizeText(raw: string, field: string): string {
		const value = raw.trim().replace(/\s+/g, ' ');
		if (value.length === 0) {
			throw InputValidationError.fromCode(field, ValidationErrorCodes.SOUNDBOARD_SOUND_INVALID_FORMAT);
		}
		return value;
	}

	private async checkModifyPermission(params: {userId: UserID; guildId: GuildID; creatorId: UserID}): Promise<void> {
		const {userId, guildId, creatorId} = params;
		if (userId === creatorId) {
			await requirePermission(this.gatewayService, {guildId, userId, permission: Permissions.CREATE_EXPRESSIONS});
			return;
		}
		await requirePermission(this.gatewayService, {guildId, userId, permission: Permissions.MANAGE_EXPRESSIONS});
	}

	async dispatchLibraryUpdate(guildId: GuildID): Promise<void> {
		try {
			await this.gatewayService.dispatchGuild({
				guildId,
				event: 'MUSIC_LIBRARY_UPDATE',
				data: {guild_id: guildId.toString()},
			});
		} catch (error) {
			Logger.warn({error, guildId: guildId.toString()}, 'Failed to dispatch MUSIC_LIBRARY_UPDATE');
		}
	}
}
