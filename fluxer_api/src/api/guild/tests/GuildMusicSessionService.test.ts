// SPDX-License-Identifier: AGPL-3.0-or-later

import {Permissions} from '@fluxer/constants/src/ChannelConstants';
import type {IKVProvider} from '@pkgs/kv_client/src/IKVProvider';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {
	createChannelID,
	createGuildID,
	createMusicPlaylistID,
	createMusicTrackID,
	createUserID,
} from '../../BrandedTypes';
import {GuildMusicSessionService} from '../music/GuildMusicSessionService';

const GUILD = createGuildID(10n);
const CHANNEL = createChannelID(20n);
const ALICE = createUserID(1n);
const BOB = createUserID(2n);
const T1 = createMusicTrackID(101n);
const T2 = createMusicTrackID(102n);
const T3 = createMusicTrackID(103n);
const DURATIONS = new Map<bigint, number>([
	[101n, 60_000],
	[102n, 30_000],
	[103n, 45_000],
]);

function createKv(): {kv: IKVProvider; store: Map<string, string>} {
	const store = new Map<string, string>();
	const kv = {
		get: async (key: string) => store.get(key) ?? null,
		setex: async (key: string, _ttl: number, value: string) => {
			store.set(key, value);
		},
		setnx: async (key: string, value: string) => {
			if (store.has(key)) return false;
			store.set(key, value);
			return true;
		},
		del: async (...keys: Array<string>) => {
			for (const key of keys) store.delete(key);
			return keys.length;
		},
	} as unknown as IKVProvider;
	return {kv, store};
}

function createHarness(voiceUserIds: Array<string> = ['1', '2']) {
	let nowMs = 1_000_000;
	const dispatched: Array<{userId: bigint; event: string; data: Record<string, unknown>}> = [];
	const gateway = {
		checkPermission: vi.fn(async () => true),
		getVoiceStatesForChannel: vi.fn(async () => ({voiceStates: voiceUserIds.map((userId) => ({userId}))})),
		dispatchPresence: vi.fn(async (params: {userId: bigint; event: string; data: Record<string, unknown>}) => {
			dispatched.push(params);
		}),
	};
	const musicService = {
		assertEnabled: vi.fn(),
		isEnabled: vi.fn(() => true),
		getDefaultShuffle: vi.fn(async () => false),
		getTrackEntry: vi.fn(async (_guildId: bigint, trackId: bigint) => {
			const durationMs = DURATIONS.get(trackId);
			if (durationMs == null) return null;
			return {
				track: {
					trackId,
					name: `Track ${trackId}`,
					artist: null,
					durationMs,
					contentType: 'audio/mpeg',
				},
				url: `https://example.invalid/${trackId}.mp3`,
				user: null,
			};
		}),
		filterPlayableTrackIds: vi.fn(async (_guildId: bigint, ids: Array<bigint>, _allowQueueOnly: boolean) =>
			ids.filter((id) => DURATIONS.has(id)).map((id) => id.toString()),
		),
		resolveSources: vi.fn(async () => [T1, T2]),
		getPlaylist: vi.fn(async (_guildId: bigint, playlistId: bigint) =>
			playlistId === 900n ? {trackIds: [T1, T2, T3]} : null,
		),
	};
	const channelRepository = {channelData: {findUnique: vi.fn(async () => ({guildId: GUILD}))}};
	const rateLimitService = {checkLimit: vi.fn(async () => ({allowed: true}))};
	const {kv, store} = createKv();
	const service = new GuildMusicSessionService(
		musicService as never,
		gateway as never,
		channelRepository as never,
		kv,
		rateLimitService as never,
		() => nowMs,
	);
	return {
		service,
		musicService,
		kvStore: store,
		dispatched,
		rateLimitService,
		gateway,
		advance: (ms: number) => {
			nowMs += ms;
		},
		clock: () => nowMs,
	};
}

describe('GuildMusicSessionService', () => {
	let h: ReturnType<typeof createHarness>;

	beforeEach(() => {
		h = createHarness();
	});

	it('reports a stopped, empty session when nothing is playing', async () => {
		const state = await h.service.getState(ALICE, CHANNEL);
		expect(state.status).toBe('stopped');
		expect(state.queue).toEqual([]);
		expect(state.current_track).toBeNull();
	});

	it('starts playback from a track list and tells everyone in the channel', async () => {
		const state = await h.service.play({userId: ALICE, channelId: CHANNEL, trackIds: [T1, T2]});
		expect(state.status).toBe('playing');
		expect(state.queue).toEqual(['101', '102']);
		expect(state.index).toBe(0);
		expect(state.position_ms).toBe(0);
		expect(state.revision).toBe(1);
		expect(state.current_track?.url).toBe('https://example.invalid/101.mp3');
		expect(state.next_track?.id).toBe('102');
		expect(state.started_by).toBe('1');
		expect(h.dispatched.map((d) => [d.userId, d.event])).toEqual([
			[1n, 'MUSIC_STATE_UPDATE'],
			[2n, 'MUSIC_STATE_UPDATE'],
		]);
	});

	it('plays a playlist in order', async () => {
		const state = await h.service.play({userId: ALICE, channelId: CHANNEL, playlistId: createMusicPlaylistID(900n)});
		expect(state.queue).toEqual(['101', '102', '103']);
	});

	it('rejects an unknown playlist and a queue of unknown tracks', async () => {
		await expect(
			h.service.play({userId: ALICE, channelId: CHANNEL, playlistId: createMusicPlaylistID(999n)}),
		).rejects.toThrow();
		await expect(
			h.service.play({userId: ALICE, channelId: CHANNEL, trackIds: [createMusicTrackID(555n)]}),
		).rejects.toThrow();
	});

	it('advances the reported position with the server clock while playing', async () => {
		await h.service.play({userId: ALICE, channelId: CHANNEL, trackIds: [T1]});
		h.advance(12_345);
		const state = await h.service.getState(BOB, CHANNEL);
		expect(state.position_ms).toBe(12_345);
		expect(state.server_time_ms).toBe(h.clock());
	});

	it('freezes the position on pause and continues from it on resume', async () => {
		await h.service.play({userId: ALICE, channelId: CHANNEL, trackIds: [T1]});
		h.advance(10_000);
		const paused = await h.service.pause(ALICE, CHANNEL);
		expect(paused.status).toBe('paused');
		expect(paused.position_ms).toBe(10_000);
		h.advance(50_000);
		expect((await h.service.getState(BOB, CHANNEL)).position_ms).toBe(10_000);
		const resumed = await h.service.resume(ALICE, CHANNEL);
		expect(resumed.status).toBe('playing');
		h.advance(5_000);
		expect((await h.service.getState(BOB, CHANNEL)).position_ms).toBe(15_000);
	});

	it('pauses the music, keeping its position, once the last person leaves the voice channel', async () => {
		await h.service.play({userId: ALICE, channelId: CHANNEL, trackIds: [T1]});
		h.advance(10_000);
		h.gateway.getVoiceStatesForChannel.mockResolvedValue({voiceStates: []});
		await h.service.pauseIfEmpty(GUILD, CHANNEL);
		h.gateway.getVoiceStatesForChannel.mockResolvedValue({voiceStates: [{userId: '2'}]});
		h.advance(60_000);
		const state = await h.service.getState(BOB, CHANNEL);
		expect(state.status).toBe('paused');
		expect(state.position_ms).toBe(10_000);
	});

	it('starts shuffled on a plain play when the community default is shuffle, unless told otherwise', async () => {
		h.musicService.getDefaultShuffle.mockResolvedValue(true);
		const fromDefault = await h.service.play({userId: ALICE, channelId: CHANNEL, trackIds: [T1, T2]});
		expect(fromDefault.shuffle).toBe(true);
		const explicit = await h.service.play({userId: ALICE, channelId: CHANNEL, trackIds: [T1, T2], shuffle: false});
		expect(explicit.shuffle).toBe(false);
	});

	it('keeps playing when someone is still in the voice channel', async () => {
		await h.service.play({userId: ALICE, channelId: CHANNEL, trackIds: [T1]});
		await h.service.pauseIfEmpty(GUILD, CHANNEL);
		expect((await h.service.getState(BOB, CHANNEL)).status).toBe('playing');
	});

	it('does not broadcast or bump the revision for a no-op command', async () => {
		await h.service.play({userId: ALICE, channelId: CHANNEL, trackIds: [T1]});
		const before = h.dispatched.length;
		const state = await h.service.resume(ALICE, CHANNEL);
		expect(state.revision).toBe(1);
		expect(h.dispatched.length).toBe(before);
	});

	it('seeks, clamping to just before the end of the track', async () => {
		await h.service.play({userId: ALICE, channelId: CHANNEL, trackIds: [T2]});
		const seeked = await h.service.seek(ALICE, CHANNEL, 20_000);
		expect(seeked.position_ms).toBe(20_000);
		const clamped = await h.service.seek(ALICE, CHANNEL, 999_999);
		expect(clamped.position_ms).toBe(29_500);
	});

	it('skips to the next track, then stops at the end when repeat is off', async () => {
		await h.service.play({userId: ALICE, channelId: CHANNEL, trackIds: [T1, T2]});
		const second = await h.service.next(ALICE, CHANNEL);
		expect(second.index).toBe(1);
		expect(second.position_ms).toBe(0);
		const ended = await h.service.next(ALICE, CHANNEL);
		expect(ended.status).toBe('stopped');
	});

	it('wraps around with repeat all and replays with repeat one', async () => {
		await h.service.play({userId: ALICE, channelId: CHANNEL, trackIds: [T1, T2], repeat: 'all'});
		await h.service.next(ALICE, CHANNEL);
		const wrapped = await h.service.next(ALICE, CHANNEL);
		expect(wrapped.status).toBe('playing');
		expect(wrapped.index).toBe(0);
		await h.service.update(ALICE, CHANNEL, {repeat: 'one'});
		h.advance(70_000);
		const replayed = await h.service.getState(ALICE, CHANNEL);
		expect(replayed.index).toBe(0);
		expect(replayed.position_ms).toBe(10_000);
	});

	it('ignores a track-ended report for a stale track or from a client that is early', async () => {
		await h.service.play({userId: ALICE, channelId: CHANNEL, trackIds: [T1, T2]});
		h.advance(5_000);
		const early = await h.service.next(ALICE, CHANNEL, T1);
		expect(early.index).toBe(0);
		h.advance(55_000);
		const stale = await h.service.next(ALICE, CHANNEL, T2);
		expect(stale.index).toBe(1);
	});

	it('advances once when many clients report the same track ending', async () => {
		await h.service.play({userId: ALICE, channelId: CHANNEL, trackIds: [T1, T2, T3]});
		h.advance(60_100);
		const state = await h.service.getState(ALICE, CHANNEL);
		expect(state.index).toBe(1);
		const firstReport = await h.service.next(ALICE, CHANNEL, T1);
		const secondReport = await h.service.next(BOB, CHANNEL, T1);
		expect(firstReport.index).toBe(1);
		expect(secondReport.index).toBe(1);
	});

	it('fast-forwards past finished tracks for a late joiner', async () => {
		await h.service.play({userId: ALICE, channelId: CHANNEL, trackIds: [T1, T2, T3]});
		h.advance(60_000 + 30_000 + 5_000);
		const state = await h.service.getState(BOB, CHANNEL);
		expect(state.status).toBe('playing');
		expect(state.index).toBe(2);
		expect(state.position_ms).toBe(5_000);
	});

	it('stops once the whole queue has finished', async () => {
		await h.service.play({userId: ALICE, channelId: CHANNEL, trackIds: [T2]});
		h.advance(40_000);
		const state = await h.service.getState(ALICE, CHANNEL);
		expect(state.status).toBe('stopped');
		expect(state.position_ms).toBe(0);
	});

	it('goes back to the previous track near the start, but restarts the track later on', async () => {
		await h.service.play({userId: ALICE, channelId: CHANNEL, trackIds: [T1, T2]});
		await h.service.next(ALICE, CHANNEL);
		const back = await h.service.previous(ALICE, CHANNEL);
		expect(back.index).toBe(0);
		await h.service.next(ALICE, CHANNEL);
		h.advance(10_000);
		const restarted = await h.service.previous(ALICE, CHANNEL);
		expect(restarted.index).toBe(1);
		expect(restarted.position_ms).toBe(0);
	});

	it('keeps the current track first when shuffling and keeps every track', async () => {
		const state = await h.service.play({
			userId: ALICE,
			channelId: CHANNEL,
			trackIds: [T1, T2, T3],
			startIndex: 1,
			shuffle: true,
		});
		expect(state.queue[0]).toBe('102');
		expect([...state.queue].sort()).toEqual(['101', '102', '103']);
		expect(state.shuffle).toBe(true);
	});

	it('refuses commands from someone who is not in the voice channel', async () => {
		const outsider = createUserID(99n);
		await expect(h.service.play({userId: outsider, channelId: CHANNEL, trackIds: [T1]})).rejects.toThrow();
		await expect(h.service.getState(outsider, CHANNEL)).rejects.toThrow();
	});

	it('refuses commands from members without the permission', async () => {
		h.gateway.checkPermission.mockResolvedValueOnce(false);
		await expect(h.service.play({userId: ALICE, channelId: CHANNEL, trackIds: [T1]})).rejects.toThrow();
	});

	it('asks for the dedicated Control Music permission, not the soundboard one', async () => {
		await h.service.play({userId: ALICE, channelId: CHANNEL, trackIds: [T1]});
		const asked = (h.gateway.checkPermission.mock.calls as unknown as Array<[{permission: bigint}]>).map(
			(call) => call[0].permission,
		);
		expect(asked).toContain(Permissions.CONTROL_MUSIC);
		expect(asked).not.toContain(Permissions.USE_SOUNDBOARD);
	});

	it('does not delete a lock that expired and was taken over by another command', async () => {
		const lockKey = `music:lock:${CHANNEL}`;
		h.musicService.getTrackEntry.mockImplementationOnce(async () => {
			h.kvStore.set(lockKey, 'someone-else');
			return null;
		});
		await h.service.play({userId: ALICE, channelId: CHANNEL, trackIds: [T1]});
		expect(h.kvStore.get(lockKey)).toBe('someone-else');
	});

	it('releases its own lock after a normal command', async () => {
		await h.service.play({userId: ALICE, channelId: CHANNEL, trackIds: [T1]});
		expect(h.kvStore.has(`music:lock:${CHANNEL}`)).toBe(false);
	});

	it('reports no next track at the end of the queue unless repeat will wrap or replay', async () => {
		const last = await h.service.play({userId: ALICE, channelId: CHANNEL, trackIds: [T1, T2], startIndex: 1});
		expect(last.next_track).toBeNull();
		const wrapped = await h.service.update(ALICE, CHANNEL, {repeat: 'all'});
		expect(wrapped.next_track?.id).toBe(T1.toString());
		const again = await h.service.update(ALICE, CHANNEL, {repeat: 'one'});
		expect(again.next_track?.id).toBe(T2.toString());
	});

	it('lets any listener report that a track ended, but not skip, without the Control Music permission', async () => {
		await h.service.play({userId: ALICE, channelId: CHANNEL, trackIds: [T1, T2]});
		h.advance(61_000);
		h.gateway.checkPermission.mockResolvedValue(false);
		const advanced = await h.service.next(BOB, CHANNEL, T1);
		expect(advanced.current_track?.id).toBe(T2.toString());
		await expect(h.service.next(BOB, CHANNEL)).rejects.toThrow();
		await expect(h.service.pause(BOB, CHANNEL)).rejects.toThrow();
	});

	it('only lets sources reach queue-only rows, never an explicit track list', async () => {
		await h.service.play({userId: ALICE, channelId: CHANNEL, trackIds: [T1]});
		expect(h.musicService.filterPlayableTrackIds).toHaveBeenLastCalledWith(GUILD, [T1], false);
		await h.service.play({userId: ALICE, channelId: CHANNEL, sources: [{type: 'library'}]});
		expect(h.musicService.filterPlayableTrackIds).toHaveBeenLastCalledWith(GUILD, [T1, T2], true);
	});

	it('resolves sources before taking the lock', async () => {
		const lockKey = `music:lock:${CHANNEL}`;
		let lockHeldDuringResolve = true;
		h.musicService.resolveSources.mockImplementationOnce(async () => {
			lockHeldDuringResolve = h.kvStore.has(lockKey);
			return [T1];
		});
		await h.service.play({userId: ALICE, channelId: CHANNEL, sources: [{type: 'navidrome_library'}]});
		expect(lockHeldDuringResolve).toBe(false);
	});

	it('looks a track duration up once however many repeats a late joiner missed', async () => {
		await h.service.play({userId: ALICE, channelId: CHANNEL, trackIds: [T2], repeat: 'one'});
		h.musicService.getTrackEntry.mockClear();
		h.advance(100_000);
		const state = await h.service.getState(BOB, CHANNEL);
		expect(state.status).toBe('playing');
		expect(state.position_ms).toBe(10_000);
		expect(h.musicService.getTrackEntry.mock.calls.length).toBeLessThan(8);
	});

	it('skips whole laps arithmetically for a short repeat-all queue within the grace period', async () => {
		await h.service.play({userId: ALICE, channelId: CHANNEL, trackIds: [T2], repeat: 'all'});
		h.musicService.getTrackEntry.mockClear();
		h.advance(170_000);
		const state = await h.service.getState(BOB, CHANNEL);
		expect(state.status).toBe('playing');
		expect(state.index).toBe(0);
		expect(state.position_ms).toBe(20_000);
		expect(h.musicService.getTrackEntry.mock.calls.length).toBeLessThan(8);
	});

	it('saves and announces the advance once when a late end report catches the session up', async () => {
		const started = await h.service.play({userId: ALICE, channelId: CHANNEL, trackIds: [T1, T2]});
		h.dispatched.length = 0;
		h.advance(60_400);
		const first = await h.service.next(BOB, CHANNEL, T1);
		expect(first.current_track?.id).toBe(T2.toString());
		expect(first.revision).toBe(started.revision + 1);
		expect(h.dispatched.length).toBe(2);
		const second = await h.service.next(ALICE, CHANNEL, T1);
		expect(second.revision).toBe(first.revision);
		expect(h.dispatched.length).toBe(2);
	});

	it('treats a session as abandoned when a track ended long ago and nobody reported it', async () => {
		await h.service.play({userId: ALICE, channelId: CHANNEL, trackIds: [T1, T2], repeat: 'all'});
		h.advance(60_000 + 6 * 60_000);
		const state = await h.service.getState(BOB, CHANNEL);
		expect(state.status).toBe('stopped');
		expect(state.position_ms).toBe(0);
	});

	it('does not stop a session whose listeners keep reporting track ends', async () => {
		await h.service.play({userId: ALICE, channelId: CHANNEL, trackIds: [T1, T2], repeat: 'all'});
		for (let lap = 0; lap < 6; lap++) {
			h.advance(61_000);
			await h.service.next(BOB, CHANNEL, T1);
			h.advance(31_000);
			await h.service.next(BOB, CHANNEL, T2);
		}
		expect((await h.service.getState(BOB, CHANNEL)).status).toBe('playing');
	});

	it('still fast-forwards a late joiner when the track only just ended', async () => {
		await h.service.play({userId: ALICE, channelId: CHANNEL, trackIds: [T1, T2]});
		h.advance(60_000 + 20_000);
		const state = await h.service.getState(BOB, CHANNEL);
		expect(state.status).toBe('playing');
		expect(state.current_track?.id).toBe(T2.toString());
		expect(state.position_ms).toBe(20_000);
	});

	it('applies the per-user command rate limit', async () => {
		h.rateLimitService.checkLimit.mockResolvedValueOnce({
			allowed: false,
			retryAfter: 1,
			retryAfterDecimal: 1,
			limit: 5,
			resetTime: new Date(),
			resetAfterDecimal: 1,
		} as never);
		await expect(h.service.pause(ALICE, CHANNEL)).rejects.toThrow();
	});

	it('increments the revision on every change so clients can drop stale events', async () => {
		const first = await h.service.play({userId: ALICE, channelId: CHANNEL, trackIds: [T1, T2]});
		const second = await h.service.pause(ALICE, CHANNEL);
		const third = await h.service.resume(ALICE, CHANNEL);
		expect([first.revision, second.revision, third.revision]).toEqual([1, 2, 3]);
	});
});
