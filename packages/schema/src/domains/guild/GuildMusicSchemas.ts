// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	MUSIC_ARTIST_MAX_LENGTH,
	MUSIC_MAX_BYTES,
	MUSIC_MAX_PLAYLIST_TRACKS,
	MUSIC_MAX_QUEUE_LENGTH,
	MUSIC_NAME_MAX_LENGTH,
	MUSIC_NAVIDROME_ADD_PERMISSIONS,
	MUSIC_PLAYLIST_NAME_MAX_LENGTH,
	MUSIC_REPEAT_MODES,
	MUSIC_SOURCE_TYPES,
	MUSIC_TRACK_EXTENSIONS,
} from '@fluxer/constants/src/MusicConstants';
import {UserPartialResponse} from '@fluxer/schema/src/domains/user/UserResponseSchemas';
import {createBase64StringType} from '@fluxer/schema/src/primitives/FileValidators';
import {createStringType, SnowflakeStringType, SnowflakeType} from '@fluxer/schema/src/primitives/SchemaPrimitives';
import {z} from 'zod';

const MUSIC_TRACK_BASE64_MAX_CHARS = Math.ceil((MUSIC_MAX_BYTES * 4) / 3) + 32;

function toNonEmptyStringTuple<TValue extends string>(values: ReadonlyArray<TValue>): [TValue, ...Array<TValue>] {
	const [first, ...rest] = values;
	if (first === undefined) {
		throw new Error('Expected at least one enum value');
	}
	return [first, ...rest];
}

const MusicTrackExtensionValues = toNonEmptyStringTuple(MUSIC_TRACK_EXTENSIONS);
const MusicRepeatModeValues = toNonEmptyStringTuple(MUSIC_REPEAT_MODES);

export const GuildMusicTrackUploadRequest = z.object({
	name: createStringType(1, MUSIC_NAME_MAX_LENGTH).describe('Display title of the track'),
	artist: createStringType(1, MUSIC_ARTIST_MAX_LENGTH).nullish().describe('Artist name'),
	audio: createBase64StringType(1, MUSIC_TRACK_BASE64_MAX_CHARS).describe('Base64-encoded audio bytes'),
});

export type GuildMusicTrackUploadRequest = z.infer<typeof GuildMusicTrackUploadRequest>;

export const GuildMusicTrackUpdateRequest = z.object({
	name: createStringType(1, MUSIC_NAME_MAX_LENGTH).optional(),
	artist: createStringType(1, MUSIC_ARTIST_MAX_LENGTH).nullish(),
});

export type GuildMusicTrackUpdateRequest = z.infer<typeof GuildMusicTrackUpdateRequest>;

export const GuildMusicTrackResponse = z.object({
	id: SnowflakeStringType,
	name: z.string(),
	artist: z.string().nullable(),
	hash: z.string(),
	extension: z.enum(MusicTrackExtensionValues),
	content_type: z.string(),
	duration_ms: z.number().int().min(0),
	size_bytes: z.number().int().min(0),
	source: z.string(),
	creator_id: SnowflakeStringType,
	user: z
		.lazy(() => UserPartialResponse)
		.nullable()
		.describe('The user who uploaded this track, when resolved'),
	url: z.string().url(),
	cover_url: z.string().url().nullable().optional().describe('Cover art, when the source provides it'),
	created_at: z.string().datetime(),
});

export type GuildMusicTrackResponse = z.infer<typeof GuildMusicTrackResponse>;

export const GuildMusicPlaylistCreateRequest = z.object({
	name: createStringType(1, MUSIC_PLAYLIST_NAME_MAX_LENGTH).describe('Playlist name'),
	track_ids: z.array(SnowflakeType).max(MUSIC_MAX_PLAYLIST_TRACKS).default([]).describe('Ordered track IDs'),
});

export type GuildMusicPlaylistCreateRequest = z.infer<typeof GuildMusicPlaylistCreateRequest>;

export const GuildMusicPlaylistUpdateRequest = z.object({
	name: createStringType(1, MUSIC_PLAYLIST_NAME_MAX_LENGTH).optional(),
	track_ids: z.array(SnowflakeType).max(MUSIC_MAX_PLAYLIST_TRACKS).optional(),
});

export type GuildMusicPlaylistUpdateRequest = z.infer<typeof GuildMusicPlaylistUpdateRequest>;

export const GuildMusicPlaylistResponse = z.object({
	id: SnowflakeStringType,
	name: z.string(),
	track_ids: z.array(SnowflakeStringType),
	creator_id: SnowflakeStringType,
	created_at: z.string().datetime(),
});

export type GuildMusicPlaylistResponse = z.infer<typeof GuildMusicPlaylistResponse>;

export const GuildMusicLibraryResponse = z.object({
	tracks: z.array(GuildMusicTrackResponse),
	playlists: z.array(GuildMusicPlaylistResponse),
	max_tracks: z.number().int(),
	max_track_duration_ms: z.number().int(),
	max_track_bytes: z.number().int(),
});

export type GuildMusicLibraryResponse = z.infer<typeof GuildMusicLibraryResponse>;

export const MusicPlaybackStatusValues = ['playing', 'paused', 'stopped'] as const;

export const MusicTrackPayload = z.object({
	id: SnowflakeStringType,
	name: z.string(),
	artist: z.string().nullable(),
	duration_ms: z.number().int().min(0),
	content_type: z.string(),
	url: z.string().url(),
	cover_url: z.string().url().nullable().optional(),
});

export type MusicTrackPayload = z.infer<typeof MusicTrackPayload>;

export const MusicStateResponse = z.object({
	channel_id: SnowflakeStringType,
	guild_id: SnowflakeStringType,
	status: z.enum(MusicPlaybackStatusValues),
	queue: z.array(SnowflakeStringType),
	index: z.number().int().min(0),
	position_ms: z.number().int().min(0).describe('Playback position at server_time_ms'),
	server_time_ms: z.number().int().describe('Server clock when this state was produced'),
	repeat: z.enum(MusicRepeatModeValues),
	shuffle: z.boolean(),
	started_by: SnowflakeStringType.nullable(),
	revision: z.number().int().min(0),
	current_track: MusicTrackPayload.nullable(),
	next_track: MusicTrackPayload.nullable(),
});

export type MusicStateResponse = z.infer<typeof MusicStateResponse>;

export const MusicSourceRef = z
	.object({
		type: z.enum(MUSIC_SOURCE_TYPES),
		id: z.string().min(1).max(64).optional().describe('Playlist ID, for the playlist source types'),
	})
	.refine((value) => (value.type === 'playlist' || value.type === 'navidrome_playlist' ? value.id != null : true), {
		message: 'A playlist source needs an id',
		path: ['id'],
	});

export type MusicSourceRef = z.infer<typeof MusicSourceRef>;

export const MusicPlayRequest = z
	.object({
		playlist_id: SnowflakeType.optional().describe('Play every track of this playlist'),
		track_ids: z.array(SnowflakeType).min(1).max(MUSIC_MAX_QUEUE_LENGTH).optional().describe('Explicit queue'),
		sources: z
			.array(MusicSourceRef)
			.min(1)
			.max(20)
			.optional()
			.describe('Build the queue from one or more sources (community library, playlists, Navidrome)'),
		start_index: z.number().int().min(0).optional(),
		shuffle: z.boolean().optional(),
		repeat: z.enum(MusicRepeatModeValues).optional(),
	})
	.refine(
		(value) => [value.playlist_id, value.track_ids, value.sources].filter((entry) => entry != null).length === 1,
		{
			message: 'Provide exactly one of playlist_id, track_ids or sources',
			path: ['playlist_id'],
		},
	);

export type MusicPlayRequest = z.infer<typeof MusicPlayRequest>;

export const MusicSeekRequest = z.object({
	position_ms: z.number().int().min(0),
});

export type MusicSeekRequest = z.infer<typeof MusicSeekRequest>;

export const MusicNextRequest = z.object({
	expected_track_id: SnowflakeType.optional().describe('Only advance if this track is still the current one'),
});

export type MusicNextRequest = z.infer<typeof MusicNextRequest>;

export const MusicUpdateRequest = z.object({
	repeat: z.enum(MusicRepeatModeValues).optional(),
	shuffle: z.boolean().optional(),
});

export type MusicUpdateRequest = z.infer<typeof MusicUpdateRequest>;

export const GuildIdMusicTrackIdParam = z.object({
	guild_id: SnowflakeType.describe('The ID of the guild'),
	track_id: SnowflakeType.describe('The ID of the music track'),
});

export type GuildIdMusicTrackIdParam = z.infer<typeof GuildIdMusicTrackIdParam>;

export const GuildIdMusicPlaylistIdParam = z.object({
	guild_id: SnowflakeType.describe('The ID of the guild'),
	playlist_id: SnowflakeType.describe('The ID of the music playlist'),
});

export type GuildIdMusicPlaylistIdParam = z.infer<typeof GuildIdMusicPlaylistIdParam>;

export const SubsonicSongResponse = z.object({
	id: z.string(),
	title: z.string(),
	artist: z.string().nullable(),
	album: z.string().nullable(),
	duration_ms: z.number().int().min(0),
	cover_url: z.string().url().nullable(),
});

export const SubsonicAlbumResponse = z.object({
	id: z.string(),
	name: z.string(),
	artist: z.string().nullable(),
	year: z.number().int().nullable(),
	song_count: z.number().int().min(0),
	cover_url: z.string().url().nullable(),
});

export const SubsonicPlaylistResponse = z.object({
	id: z.string(),
	name: z.string(),
	song_count: z.number().int().min(0),
	cover_url: z.string().url().nullable(),
});

export const SubsonicStatusResponse = z.object({
	enabled: z.boolean().describe('Whether Navidrome can be used from this guild'),
	add_permission: z.enum(MUSIC_NAVIDROME_ADD_PERMISSIONS).describe('Permission needed to add songs from Navidrome'),
});

export const GuildMusicSettingsResponse = z.object({
	navidrome_enabled: z.boolean(),
	navidrome_add_permission: z.enum(MUSIC_NAVIDROME_ADD_PERMISSIONS),
	navidrome_url: z.string().nullable().describe('The Navidrome server this community connected, if any'),
	navidrome_username: z.string().nullable(),
	navidrome_password_set: z.boolean().describe('Whether a password is stored. The password itself is never returned.'),
	default_shuffle: z.boolean().describe('Whether a plain Play starts shuffled in this community'),
});

export const GuildMusicSettingsUpdateRequest = z.object({
	default_shuffle: z.boolean().optional(),
	navidrome_enabled: z.boolean().optional(),
	navidrome_add_permission: z.enum(MUSIC_NAVIDROME_ADD_PERMISSIONS).optional(),
	navidrome_url: z
		.string()
		.max(2048)
		.nullish()
		.describe('Server address. Clearing it disconnects and forgets the login.'),
	navidrome_username: z.string().max(128).nullish(),
	navidrome_password: z
		.string()
		.max(256)
		.nullish()
		.describe('Write-only. Omit to keep the stored password; changing the server address requires sending it again.'),
});

export const NavidromeTestRequest = z.object({
	url: z.string().min(1).max(2048),
	username: z.string().min(1).max(128),
	password: z.string().max(256).nullish().describe('Omit to test with the stored password for the same server.'),
});

export const NavidromeTestResponse = z.object({
	ok: z.boolean(),
	server: z.string().nullable().describe('Server software and version, when the test succeeded'),
	error: z.enum(['invalid_url', 'blocked', 'unreachable', 'auth_failed', 'no_password']).nullable(),
});

export type NavidromeTestRequest = z.infer<typeof NavidromeTestRequest>;
export type NavidromeTestResponse = z.infer<typeof NavidromeTestResponse>;
export type GuildMusicSettingsResponse = z.infer<typeof GuildMusicSettingsResponse>;
export type GuildMusicSettingsUpdateRequest = z.infer<typeof GuildMusicSettingsUpdateRequest>;

export const UserMusicPreferencesRequest = z.object({
	volume_percent: z.number().int().min(0).max(100).optional(),
	muted: z.boolean().optional(),
});

export type UserMusicPreferencesRequest = z.infer<typeof UserMusicPreferencesRequest>;

export const UserMusicPreferencesResponse = z.object({
	volume_percent: z.number().int().nullable().describe('Null when the caller never saved a volume'),
	muted: z.boolean().nullable(),
});

export type UserMusicPreferencesResponse = z.infer<typeof UserMusicPreferencesResponse>;

export const MUSIC_SOURCE_KEY_PATTERN =
	/^(library|navidrome_library|playlist:\d{1,32}|navidrome_playlist:[A-Za-z0-9_-]{1,64})$/;

export const GuildMusicSourcePreferencesRequest = z.object({
	source_keys: z
		.array(z.string().regex(MUSIC_SOURCE_KEY_PATTERN))
		.max(100)
		.describe('The music sources the caller has ticked in this community'),
});

export type GuildMusicSourcePreferencesRequest = z.infer<typeof GuildMusicSourcePreferencesRequest>;

export const GuildMusicSourcePreferencesResponse = z.object({
	source_keys: z.array(z.string()).nullable().describe('Null when the caller never saved a selection here'),
});

export type GuildMusicSourcePreferencesResponse = z.infer<typeof GuildMusicSourcePreferencesResponse>;

export const SubsonicSearchQuery = z.object({q: createStringType(1, 100)});

export const SubsonicAlbumListQuery = z.object({
	offset: z.coerce.number().int().min(0).max(100000).default(0),
	size: z.coerce.number().int().min(1).max(60).default(30),
});

export const SubsonicSearchResponse = z.object({
	albums: z.array(SubsonicAlbumResponse),
	songs: z.array(SubsonicSongResponse),
});

export const SubsonicAlbumListResponse = z.object({albums: z.array(SubsonicAlbumResponse)});

export const SubsonicAlbumDetailResponse = z.object({
	album: SubsonicAlbumResponse,
	songs: z.array(SubsonicSongResponse),
});

export const SubsonicPlaylistListResponse = z.object({playlists: z.array(SubsonicPlaylistResponse)});

export const SubsonicPlaylistDetailResponse = z.object({
	playlist: SubsonicPlaylistResponse,
	songs: z.array(SubsonicSongResponse),
});

export const SubsonicAddTracksRequest = z.object({
	song_ids: z.array(z.string().min(1).max(64)).min(1).max(100).describe('Navidrome song IDs to add by reference'),
});

export const SubsonicAddTracksResponse = z.object({
	tracks: z.array(GuildMusicTrackResponse),
	skipped: z.array(z.object({song_id: z.string(), reason: z.string()})),
});

export const GuildIdSubsonicItemParam = z.object({
	guild_id: SnowflakeType.describe('The ID of the guild'),
	item_id: z.string().min(1).max(64),
});

export const MusicStreamTokenParam = z.object({token: z.string().min(10).max(2048)});

export type SubsonicSong = z.infer<typeof SubsonicSongResponse>;
export type SubsonicAlbum = z.infer<typeof SubsonicAlbumResponse>;
export type SubsonicSearchResponse = z.infer<typeof SubsonicSearchResponse>;
export type SubsonicAlbumListResponse = z.infer<typeof SubsonicAlbumListResponse>;
export type SubsonicAlbumDetailResponse = z.infer<typeof SubsonicAlbumDetailResponse>;
export type SubsonicAddTracksResponse = z.infer<typeof SubsonicAddTracksResponse>;
export type SubsonicStatusResponse = z.infer<typeof SubsonicStatusResponse>;

export type SubsonicPlaylist = z.infer<typeof SubsonicPlaylistResponse>;
export type SubsonicPlaylistListResponse = z.infer<typeof SubsonicPlaylistListResponse>;
