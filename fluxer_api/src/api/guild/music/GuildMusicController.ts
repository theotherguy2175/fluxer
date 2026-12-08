// SPDX-License-Identifier: AGPL-3.0-or-later

import {GuildIdParam} from '@fluxer/schema/src/domains/common/CommonParamSchemas';
import {
	GuildIdMusicPlaylistIdParam,
	GuildIdMusicTrackIdParam,
	GuildMusicLibraryResponse,
	GuildMusicPlaylistCreateRequest,
	GuildMusicPlaylistResponse,
	GuildMusicPlaylistUpdateRequest,
	GuildMusicSettingsResponse,
	GuildMusicSettingsUpdateRequest,
	GuildMusicSourcePreferencesRequest,
	GuildMusicSourcePreferencesResponse,
	GuildMusicTrackResponse,
	GuildMusicTrackUpdateRequest,
	GuildMusicTrackUploadRequest,
	NavidromeTestRequest,
	NavidromeTestResponse,
	UserMusicPreferencesRequest,
	UserMusicPreferencesResponse,
} from '@fluxer/schema/src/domains/guild/GuildMusicSchemas';
import {createGuildID, createMusicPlaylistID, createMusicTrackID} from '../../BrandedTypes';
import {LoginRequired} from '../../middleware/AuthMiddleware';
import {RateLimitMiddleware} from '../../middleware/RateLimitMiddleware';
import {OpenAPI} from '../../middleware/ResponseTypeMiddleware';
import {RateLimitConfigs} from '../../RateLimitConfig';
import type {HonoApp} from '../../types/HonoEnv';
import {Validator} from '../../Validator';
import type {GuildMusicPlaylist} from './GuildMusicRepository';
import type {MusicTrackEntry} from './GuildMusicService';
import {musicTrackCoverUrl} from './subsonic/SubsonicProvider';

export function serializeMusicTrack(entry: MusicTrackEntry) {
	const {track} = entry;
	return {
		id: track.trackId.toString(),
		name: track.name,
		artist: track.artist,
		hash: track.hash,
		extension: track.extension,
		content_type: track.contentType,
		duration_ms: track.durationMs,
		size_bytes: track.sizeBytes,
		source: track.source,
		creator_id: track.creatorId.toString(),
		user: entry.user,
		url: entry.url,
		cover_url: musicTrackCoverUrl(track),
		created_at: track.createdAt.toISOString(),
	};
}

export function serializeMusicPlaylist(playlist: GuildMusicPlaylist) {
	return {
		id: playlist.playlistId.toString(),
		name: playlist.name,
		track_ids: playlist.trackIds.map((id) => id.toString()),
		creator_id: playlist.creatorId.toString(),
		created_at: playlist.createdAt.toISOString(),
	};
}

export function GuildMusicController(app: HonoApp) {
	app.get(
		'/guilds/:guild_id/music',
		RateLimitMiddleware(RateLimitConfigs.GUILD_MUSIC_LIST),
		LoginRequired,
		Validator('param', GuildIdParam),
		OpenAPI({
			operationId: 'list_guild_music',
			summary: 'List guild music library',
			description: 'Returns the music tracks and playlists of the guild, plus the effective upload limits.',
			responseSchema: GuildMusicLibraryResponse,
			statusCode: 200,
			security: ['botToken', 'bearerToken', 'sessionToken'],
			tags: ['Guilds'],
		}),
		async (ctx) => {
			const userId = ctx.get('user').id;
			const guildId = createGuildID(ctx.req.valid('param').guild_id);
			const service = ctx.get('guildMusicService');
			service.assertEnabled();
			const {tracks, playlists, limits} = await service.listLibrary(userId, guildId, ctx.get('requestCache'));
			return ctx.json(
				{
					tracks: tracks.map(serializeMusicTrack),
					playlists: playlists.map(serializeMusicPlaylist),
					max_tracks: limits.maxTracks,
					max_track_duration_ms: limits.maxTrackDurationMs,
					max_track_bytes: limits.maxTrackBytes,
				},
				200,
			);
		},
	);
	app.post(
		'/guilds/:guild_id/music-tracks',
		RateLimitMiddleware(RateLimitConfigs.GUILD_MUSIC_TRACK_CREATE),
		LoginRequired,
		Validator('param', GuildIdParam),
		Validator('json', GuildMusicTrackUploadRequest),
		OpenAPI({
			operationId: 'upload_guild_music_track',
			summary: 'Upload a guild music track',
			description:
				'Uploads a song to the guild music library. Validates format, duration, and size server-side. Requires the Create Expressions permission.',
			requestSchema: GuildMusicTrackUploadRequest,
			responseSchema: GuildMusicTrackResponse,
			statusCode: 201,
			security: ['botToken', 'bearerToken', 'sessionToken'],
			tags: ['Guilds'],
		}),
		async (ctx) => {
			const userId = ctx.get('user').id;
			const guildId = createGuildID(ctx.req.valid('param').guild_id);
			const {name, artist, audio} = ctx.req.valid('json');
			const created = await ctx
				.get('guildMusicService')
				.upload({userId, guildId, name, artist: artist ?? null, base64Audio: audio}, ctx.get('requestCache'));
			return ctx.json(serializeMusicTrack(created), 201);
		},
	);
	app.patch(
		'/guilds/:guild_id/music-tracks/:track_id',
		RateLimitMiddleware(RateLimitConfigs.GUILD_MUSIC_MUTATE),
		LoginRequired,
		Validator('param', GuildIdMusicTrackIdParam),
		Validator('json', GuildMusicTrackUpdateRequest),
		OpenAPI({
			operationId: 'update_guild_music_track',
			summary: 'Update a guild music track',
			description: 'Updates the title and/or artist of a track in the guild music library.',
			requestSchema: GuildMusicTrackUpdateRequest,
			responseSchema: GuildMusicTrackResponse,
			statusCode: 200,
			security: ['botToken', 'bearerToken', 'sessionToken'],
			tags: ['Guilds'],
		}),
		async (ctx) => {
			const userId = ctx.get('user').id;
			const {guild_id, track_id} = ctx.req.valid('param');
			const body = ctx.req.valid('json');
			const updated = await ctx.get('guildMusicService').update(
				{
					userId,
					guildId: createGuildID(guild_id),
					trackId: createMusicTrackID(track_id),
					name: body.name,
					artist: body.artist,
				},
				ctx.get('requestCache'),
			);
			return ctx.json(serializeMusicTrack(updated), 200);
		},
	);
	app.delete(
		'/guilds/:guild_id/music-tracks/:track_id',
		RateLimitMiddleware(RateLimitConfigs.GUILD_MUSIC_MUTATE),
		LoginRequired,
		Validator('param', GuildIdMusicTrackIdParam),
		OpenAPI({
			operationId: 'delete_guild_music_track',
			summary: 'Delete a guild music track',
			description: 'Removes a track from the guild music library and from every playlist that contains it.',
			responseSchema: null,
			statusCode: 204,
			security: ['botToken', 'bearerToken', 'sessionToken'],
			tags: ['Guilds'],
		}),
		async (ctx) => {
			const userId = ctx.get('user').id;
			const {guild_id, track_id} = ctx.req.valid('param');
			await ctx.get('guildMusicService').delete(userId, createGuildID(guild_id), createMusicTrackID(track_id));
			return ctx.body(null, 204);
		},
	);
	app.post(
		'/guilds/:guild_id/music-playlists',
		RateLimitMiddleware(RateLimitConfigs.GUILD_MUSIC_MUTATE),
		LoginRequired,
		Validator('param', GuildIdParam),
		Validator('json', GuildMusicPlaylistCreateRequest),
		OpenAPI({
			operationId: 'create_guild_music_playlist',
			summary: 'Create a guild music playlist',
			description: 'Creates an ordered playlist of tracks from the guild music library.',
			requestSchema: GuildMusicPlaylistCreateRequest,
			responseSchema: GuildMusicPlaylistResponse,
			statusCode: 201,
			security: ['botToken', 'bearerToken', 'sessionToken'],
			tags: ['Guilds'],
		}),
		async (ctx) => {
			const userId = ctx.get('user').id;
			const guildId = createGuildID(ctx.req.valid('param').guild_id);
			const {name, track_ids} = ctx.req.valid('json');
			const playlist = await ctx.get('guildMusicService').createPlaylist({
				userId,
				guildId,
				name,
				trackIds: track_ids.map((id) => createMusicTrackID(id)),
			});
			return ctx.json(serializeMusicPlaylist(playlist), 201);
		},
	);
	app.patch(
		'/guilds/:guild_id/music-playlists/:playlist_id',
		RateLimitMiddleware(RateLimitConfigs.GUILD_MUSIC_MUTATE),
		LoginRequired,
		Validator('param', GuildIdMusicPlaylistIdParam),
		Validator('json', GuildMusicPlaylistUpdateRequest),
		OpenAPI({
			operationId: 'update_guild_music_playlist',
			summary: 'Update a guild music playlist',
			description: 'Renames a playlist and/or replaces its ordered track list.',
			requestSchema: GuildMusicPlaylistUpdateRequest,
			responseSchema: GuildMusicPlaylistResponse,
			statusCode: 200,
			security: ['botToken', 'bearerToken', 'sessionToken'],
			tags: ['Guilds'],
		}),
		async (ctx) => {
			const userId = ctx.get('user').id;
			const {guild_id, playlist_id} = ctx.req.valid('param');
			const body = ctx.req.valid('json');
			const playlist = await ctx.get('guildMusicService').updatePlaylist({
				userId,
				guildId: createGuildID(guild_id),
				playlistId: createMusicPlaylistID(playlist_id),
				name: body.name,
				trackIds: body.track_ids?.map((id) => createMusicTrackID(id)),
			});
			return ctx.json(serializeMusicPlaylist(playlist), 200);
		},
	);
	app.delete(
		'/guilds/:guild_id/music-playlists/:playlist_id',
		RateLimitMiddleware(RateLimitConfigs.GUILD_MUSIC_MUTATE),
		LoginRequired,
		Validator('param', GuildIdMusicPlaylistIdParam),
		OpenAPI({
			operationId: 'delete_guild_music_playlist',
			summary: 'Delete a guild music playlist',
			description: 'Removes a playlist. The tracks stay in the library.',
			responseSchema: null,
			statusCode: 204,
			security: ['botToken', 'bearerToken', 'sessionToken'],
			tags: ['Guilds'],
		}),
		async (ctx) => {
			const userId = ctx.get('user').id;
			const {guild_id, playlist_id} = ctx.req.valid('param');
			await ctx
				.get('guildMusicService')
				.deletePlaylist(userId, createGuildID(guild_id), createMusicPlaylistID(playlist_id));
			return ctx.body(null, 204);
		},
	);
	app.get(
		'/users/@me/music-preferences',
		RateLimitMiddleware(RateLimitConfigs.GUILD_MUSIC_LIST),
		LoginRequired,
		OpenAPI({
			operationId: 'get_user_music_preferences',
			summary: 'Get your music volume',
			description: 'Returns the music volume and mute choice the caller saved, or nulls when none were saved.',
			responseSchema: UserMusicPreferencesResponse,
			statusCode: 200,
			security: ['botToken', 'bearerToken', 'sessionToken'],
			tags: ['Users'],
		}),
		async (ctx) => ctx.json(await ctx.get('guildMusicService').getUserPreferences(ctx.get('user').id), 200),
	);
	app.put(
		'/users/@me/music-preferences',
		RateLimitMiddleware(RateLimitConfigs.GUILD_MUSIC_MUTATE),
		LoginRequired,
		Validator('json', UserMusicPreferencesRequest),
		OpenAPI({
			operationId: 'set_user_music_preferences',
			summary: 'Save your music volume',
			description: 'Saves the music volume and mute choice so they follow the caller across devices.',
			requestSchema: UserMusicPreferencesRequest,
			responseSchema: UserMusicPreferencesResponse,
			statusCode: 200,
			security: ['botToken', 'bearerToken', 'sessionToken'],
			tags: ['Users'],
		}),
		async (ctx) => {
			const body = ctx.req.valid('json');
			const saved = await ctx
				.get('guildMusicService')
				.setUserPreferences(ctx.get('user').id, {volumePercent: body.volume_percent, muted: body.muted});
			return ctx.json(saved, 200);
		},
	);
	app.get(
		'/guilds/:guild_id/music-sources',
		RateLimitMiddleware(RateLimitConfigs.GUILD_MUSIC_LIST),
		LoginRequired,
		Validator('param', GuildIdParam),
		OpenAPI({
			operationId: 'get_guild_music_sources',
			summary: 'Get your selected music sources',
			description:
				"Returns the music sources the caller has ticked in this community's music menu, or null when none were saved.",
			responseSchema: GuildMusicSourcePreferencesResponse,
			statusCode: 200,
			security: ['botToken', 'bearerToken', 'sessionToken'],
			tags: ['Guilds'],
		}),
		async (ctx) => {
			const guildId = createGuildID(ctx.req.valid('param').guild_id);
			const keys = await ctx.get('guildMusicService').getSourcePreferences(ctx.get('user').id, guildId);
			return ctx.json({source_keys: keys}, 200);
		},
	);
	app.put(
		'/guilds/:guild_id/music-sources',
		RateLimitMiddleware(RateLimitConfigs.GUILD_MUSIC_MUTATE),
		LoginRequired,
		Validator('param', GuildIdParam),
		Validator('json', GuildMusicSourcePreferencesRequest),
		OpenAPI({
			operationId: 'set_guild_music_sources',
			summary: 'Save your selected music sources',
			description:
				"Saves which music sources the caller has ticked in this community's music menu, so the selection follows them across devices.",
			requestSchema: GuildMusicSourcePreferencesRequest,
			responseSchema: GuildMusicSourcePreferencesResponse,
			statusCode: 200,
			security: ['botToken', 'bearerToken', 'sessionToken'],
			tags: ['Guilds'],
		}),
		async (ctx) => {
			const guildId = createGuildID(ctx.req.valid('param').guild_id);
			const keys = await ctx
				.get('guildMusicService')
				.setSourcePreferences(ctx.get('user').id, guildId, ctx.req.valid('json').source_keys);
			return ctx.json({source_keys: keys}, 200);
		},
	);
	app.get(
		'/guilds/:guild_id/music-settings',
		RateLimitMiddleware(RateLimitConfigs.GUILD_MUSIC_LIST),
		LoginRequired,
		Validator('param', GuildIdParam),
		OpenAPI({
			operationId: 'get_guild_music_settings',
			summary: 'Get guild music settings',
			description: 'Returns the music source settings of the guild. Requires the Manage Guild permission.',
			responseSchema: GuildMusicSettingsResponse,
			statusCode: 200,
			security: ['botToken', 'bearerToken', 'sessionToken'],
			tags: ['Guilds'],
		}),
		async (ctx) => {
			const guildId = createGuildID(ctx.req.valid('param').guild_id);
			return ctx.json(await ctx.get('guildMusicService').getSettings(ctx.get('user').id, guildId), 200);
		},
	);
	app.patch(
		'/guilds/:guild_id/music-settings',
		RateLimitMiddleware(RateLimitConfigs.GUILD_MUSIC_MUTATE),
		LoginRequired,
		Validator('param', GuildIdParam),
		Validator('json', GuildMusicSettingsUpdateRequest),
		OpenAPI({
			operationId: 'update_guild_music_settings',
			summary: 'Update guild music settings',
			description:
				'Turns the Navidrome music source on or off for the guild and chooses who may add songs from it. Requires the Manage Guild permission.',
			requestSchema: GuildMusicSettingsUpdateRequest,
			responseSchema: GuildMusicSettingsResponse,
			statusCode: 200,
			security: ['botToken', 'bearerToken', 'sessionToken'],
			tags: ['Guilds'],
		}),
		async (ctx) => {
			const body = ctx.req.valid('json');
			const result = await ctx.get('guildMusicService').updateSettings({
				userId: ctx.get('user').id,
				guildId: createGuildID(ctx.req.valid('param').guild_id),
				navidromeEnabled: body.navidrome_enabled,
				navidromeAddPermission: body.navidrome_add_permission,
				navidromeUrl: body.navidrome_url,
				navidromeUsername: body.navidrome_username,
				navidromePassword: body.navidrome_password,
				defaultShuffle: body.default_shuffle,
			});
			return ctx.json(result, 200);
		},
	);
	app.post(
		'/guilds/:guild_id/music-settings/navidrome/test',
		RateLimitMiddleware(RateLimitConfigs.GUILD_MUSIC_NAVIDROME_TEST),
		LoginRequired,
		Validator('param', GuildIdParam),
		Validator('json', NavidromeTestRequest),
		OpenAPI({
			operationId: 'test_guild_music_navidrome',
			summary: 'Test a Navidrome connection',
			description:
				'Checks a Navidrome address and login without saving them. The server address must be reachable from the instance and, unless the instance admin allowed it, public. Requires the Manage Guild permission.',
			requestSchema: NavidromeTestRequest,
			responseSchema: NavidromeTestResponse,
			statusCode: 200,
			security: ['botToken', 'bearerToken', 'sessionToken'],
			tags: ['Guilds'],
		}),
		async (ctx) => {
			const body = ctx.req.valid('json');
			const result = await ctx.get('guildMusicService').testNavidromeConnection({
				userId: ctx.get('user').id,
				guildId: createGuildID(ctx.req.valid('param').guild_id),
				url: body.url,
				username: body.username,
				password: body.password,
			});
			return ctx.json(result, 200);
		},
	);
}
