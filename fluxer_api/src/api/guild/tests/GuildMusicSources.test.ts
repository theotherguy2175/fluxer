// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	MUSIC_MAX_QUEUE_LENGTH,
	MUSIC_SOURCE_SUBSONIC,
	MUSIC_SOURCE_SUBSONIC_STREAM,
	MUSIC_SOURCE_UPLOAD,
} from '@fluxer/constants/src/MusicConstants';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {createGuildID, createMusicPlaylistID, createMusicTrackID, createUserID} from '../../BrandedTypes';
import {GuildMusicTrack} from '../../models/GuildMusicTrack';
import {GuildMusicService} from '../music/GuildMusicService';
import {encryptNavidromePassword} from '../music/subsonic/NavidromeCredentials';
import {SubsonicClient, type SubsonicSong} from '../music/subsonic/SubsonicClient';

const fakeClient = {
	randomSongs: vi.spyOn(SubsonicClient.prototype, 'randomSongs'),
	getPlaylist: vi.spyOn(SubsonicClient.prototype, 'getPlaylist'),
};

const GUILD = createGuildID(100n);
const USER = createUserID(200n);

function track(id: bigint, source: string, sourceRef: string | null = null): GuildMusicTrack {
	return new GuildMusicTrack({
		guild_id: GUILD,
		track_id: createMusicTrackID(id),
		name: `track ${id}`,
		artist: null,
		creator_id: USER,
		hash: sourceRef ?? `hash-${id}`,
		extension: 'mp3',
		content_type: 'audio/mpeg',
		duration_ms: 60_000,
		size_bytes: 1000,
		source,
		source_ref: sourceRef,
		created_at: new Date(0),
		version: 1,
	});
}

function song(id: string, overrides: Partial<SubsonicSong> = {}): SubsonicSong {
	return {
		id,
		title: `song ${id}`,
		artist: 'Artist',
		album: 'Album',
		durationMs: 120_000,
		sizeBytes: 4000,
		suffix: 'mp3',
		contentType: 'audio/mpeg',
		coverArt: null,
		...overrides,
	};
}

describe('GuildMusicService.resolveSources', () => {
	let rows: Array<GuildMusicTrack>;
	let playlistRows: Array<{
		playlistId: bigint;
		trackIds: Array<ReturnType<typeof createMusicTrackID>>;
		version: number;
	}> = [];
	let navidromeEnabled: boolean;
	let service: GuildMusicService;
	const upsertTrack = vi.fn(async (next: GuildMusicTrack) => {
		rows.push(next);
		return next;
	});
	const playlists = new Map<string, {trackIds: Array<ReturnType<typeof createMusicTrackID>>}>();

	beforeEach(() => {
		rows = [];
		playlistRows = [];
		navidromeEnabled = true;
		playlists.clear();
		upsertTrack.mockClear();
		fakeClient.randomSongs.mockReset();
		fakeClient.getPlaylist.mockReset();
		const repository = {
			listTracks: async () => [...rows],
			getPlaylist: async (_guild: unknown, id: bigint) => playlists.get(id.toString()) ?? null,
			getSettings: async () => ({
				guild_id: GUILD,
				navidrome_enabled: navidromeEnabled,
				navidrome_add_permission: 'create_expressions',
				navidrome_url: 'https://navidrome.test',
				navidrome_username: 'fluxer',
				navidrome_password: encryptNavidromePassword('pw'),
				version: 1,
			}),
			upsertTrack,
			listPlaylists: async () => playlistRows,
			upsertPlaylist: vi.fn(async (playlist: (typeof playlistRows)[number]) => {
				playlistRows = playlistRows.map((row) => (row.playlistId === playlist.playlistId ? playlist : row));
			}),
			upsertSettings: vi.fn(async () => undefined),
			deleteTrack: vi.fn(async (_guild: unknown, id: bigint) => {
				rows = rows.filter((row) => row.trackId !== id);
			}),
		};
		const gateway = {
			getGuildData: async () => ({}),
			checkPermission: async () => true,
			hasPermission: async () => true,
		};
		const limits = {getConfigSnapshot: () => null};
		service = new GuildMusicService(
			repository as never,
			{} as never,
			{} as never,
			gateway as never,
			{} as never,
			limits as never,
		);
	});

	it('queues every visible community track for the library source, hiding queue-only Navidrome rows', async () => {
		rows = [
			track(1n, MUSIC_SOURCE_UPLOAD),
			track(2n, MUSIC_SOURCE_SUBSONIC_STREAM, 'n1'),
			track(3n, MUSIC_SOURCE_SUBSONIC, 'n2'),
		];
		const ids = await service.resolveSources(USER, GUILD, [{type: 'library'}]);
		expect(ids.map(String)).toEqual(['1', '3']);
	});

	it('combines sources in order and de-duplicates a song that is in more than one', async () => {
		rows = [track(1n, MUSIC_SOURCE_UPLOAD), track(2n, MUSIC_SOURCE_UPLOAD), track(3n, MUSIC_SOURCE_UPLOAD)];
		playlists.set('7', {trackIds: [createMusicTrackID(3n), createMusicTrackID(1n)]});
		const ids = await service.resolveSources(USER, GUILD, [{type: 'playlist', id: '7'}, {type: 'library'}]);
		expect(ids.map(String)).toEqual(['3', '1', '2']);
		void createMusicPlaylistID;
	});

	it('rejects a playlist that does not exist or has a malformed id', async () => {
		await expect(service.resolveSources(USER, GUILD, [{type: 'playlist', id: '999'}])).rejects.toThrow();
		await expect(service.resolveSources(USER, GUILD, [{type: 'playlist', id: 'abc'}])).rejects.toThrow();
	});

	it('creates hidden queue rows for a Navidrome mix, reusing songs the community already has', async () => {
		rows = [track(10n, MUSIC_SOURCE_SUBSONIC, 'n-known')];
		fakeClient.randomSongs.mockResolvedValue([
			song('n-known'),
			song('n-new'),
			song('n-bad', {suffix: 'wma', contentType: ''}),
		]);
		const ids = await service.resolveSources(USER, GUILD, [{type: 'navidrome_library'}]);
		expect(ids).toHaveLength(2);
		expect(ids[0]?.toString()).toBe('10');
		expect(upsertTrack).toHaveBeenCalledTimes(1);
		const created = upsertTrack.mock.calls[0]?.[0] as GuildMusicTrack;
		expect(created.source).toBe(MUSIC_SOURCE_SUBSONIC_STREAM);
		expect(created.sourceRef).toBe('n-new');
	});

	it('queues the songs of a Navidrome playlist', async () => {
		fakeClient.getPlaylist.mockResolvedValue({
			playlist: {id: 'p1', name: 'Mix', songCount: 2, coverArt: null},
			songs: [song('a'), song('b')],
		});
		const ids = await service.resolveSources(USER, GUILD, [{type: 'navidrome_playlist', id: 'p1'}]);
		expect(ids).toHaveLength(2);
		expect(fakeClient.getPlaylist).toHaveBeenCalledWith('p1');
	});

	it('refuses Navidrome sources while the community has Navidrome turned off', async () => {
		navidromeEnabled = false;
		await expect(service.resolveSources(USER, GUILD, [{type: 'navidrome_library'}])).rejects.toThrow();
		expect(fakeClient.randomSongs).not.toHaveBeenCalled();
	});

	it('caps the queue at the maximum length', async () => {
		rows = Array.from({length: MUSIC_MAX_QUEUE_LENGTH + 50}, (_, index) =>
			track(BigInt(index + 1), MUSIC_SOURCE_UPLOAD),
		);
		const ids = await service.resolveSources(USER, GUILD, [{type: 'library'}]);
		expect(ids).toHaveLength(MUSIC_MAX_QUEUE_LENGTH);
	});

	it('keeps queue-only Navidrome rows out of explicit track lists but allows them for sources', async () => {
		rows = [track(1n, MUSIC_SOURCE_UPLOAD), track(2n, MUSIC_SOURCE_SUBSONIC_STREAM, 'n1')];
		const ids = [createMusicTrackID(1n), createMusicTrackID(2n)];
		expect(await service.filterPlayableTrackIds(GUILD, ids, false)).toEqual(['1']);
		expect(await service.filterPlayableTrackIds(GUILD, ids, true)).toEqual(['1', '2']);
	});

	it('removes old queue-only rows and recreates the song if it is needed again', async () => {
		const old = track(5n, MUSIC_SOURCE_SUBSONIC_STREAM, 'n-old');
		rows = [
			new GuildMusicTrack({...old.toRow(), created_at: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000)}),
			new GuildMusicTrack({...track(6n, MUSIC_SOURCE_SUBSONIC_STREAM, 'n-fresh').toRow(), created_at: new Date()}),
		];
		fakeClient.randomSongs.mockResolvedValue([song('n-old'), song('n-fresh')]);
		const ids = await service.resolveSources(USER, GUILD, [{type: 'navidrome_library'}]);
		expect(ids.map(String)).toContain('6');
		expect(ids.map(String)).not.toContain('5');
		expect(rows.some((row) => row.trackId === createMusicTrackID(5n))).toBe(false);
		expect(rows.filter((row) => row.sourceRef === 'n-old')).toHaveLength(1);
	});

	it('stops treating Navidrome as active the moment the community turns it off', async () => {
		expect(await service.isNavidromeActiveForGuild(GUILD)).toBe(true);
		navidromeEnabled = false;
		expect(await service.isNavidromeActiveForGuild(GUILD)).toBe(false);
	});

	it('forgets Navidrome songs and playlist entries when the community points at a different server', async () => {
		rows = [
			track(1n, MUSIC_SOURCE_UPLOAD),
			track(2n, MUSIC_SOURCE_SUBSONIC, 'old-song'),
			track(3n, MUSIC_SOURCE_SUBSONIC_STREAM, 'old-queue'),
		];
		playlistRows = [{playlistId: 7n, trackIds: [createMusicTrackID(1n), createMusicTrackID(2n)], version: 1}];
		await service.updateSettings({
			userId: USER,
			guildId: GUILD,
			navidromeUrl: 'https://93.184.216.34',
			navidromeUsername: 'fluxer',
			navidromePassword: 'new-pw',
		});
		expect(rows.map((row) => row.trackId.toString())).toEqual(['1']);
		expect(playlistRows[0]?.trackIds.map(String)).toEqual(['1']);
	});

	it('keeps the Navidrome songs when only the username or permission changes', async () => {
		rows = [track(2n, MUSIC_SOURCE_SUBSONIC, 'old-song')];
		await service.updateSettings({userId: USER, guildId: GUILD, navidromeAddPermission: 'manage_expressions'});
		expect(rows).toHaveLength(1);
	});
});
