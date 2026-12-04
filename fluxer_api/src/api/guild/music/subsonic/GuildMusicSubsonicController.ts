// SPDX-License-Identifier: AGPL-3.0-or-later

import {GuildIdParam} from '@fluxer/schema/src/domains/common/CommonParamSchemas';
import {
	GuildIdSubsonicItemParam,
	MusicStreamTokenParam,
	SubsonicAddTracksRequest,
	SubsonicAddTracksResponse,
	SubsonicAlbumDetailResponse,
	SubsonicAlbumListQuery,
	SubsonicAlbumListResponse,
	SubsonicPlaylistDetailResponse,
	SubsonicPlaylistListResponse,
	SubsonicSearchQuery,
	SubsonicSearchResponse,
	SubsonicStatusResponse,
} from '@fluxer/schema/src/domains/guild/GuildMusicSchemas';
import {Config} from '../../../Config';
import {createGuildID} from '../../../BrandedTypes';
import {LoginRequired} from '../../../middleware/AuthMiddleware';
import {RateLimitMiddleware} from '../../../middleware/RateLimitMiddleware';
import {OpenAPI} from '../../../middleware/ResponseTypeMiddleware';
import {RateLimitConfigs} from '../../../RateLimitConfig';
import type {HonoApp} from '../../../types/HonoEnv';
import {Validator} from '../../../Validator';
import {serializeMusicTrack} from '../GuildMusicController';
import {verifyMusicStreamToken} from './MusicStreamToken';
import type {SubsonicAlbum, SubsonicPlaylist, SubsonicSong} from './SubsonicClient';
import {getSubsonicClient, subsonicCoverUrl} from './SubsonicProvider';

const COVER_SIZE_PX = 300;
const FORWARDED_HEADERS = ['content-type', 'content-length', 'content-range', 'accept-ranges', 'etag', 'last-modified'];

function serializeSong(song: SubsonicSong) {
	return {
		id: song.id,
		title: song.title,
		artist: song.artist,
		album: song.album,
		duration_ms: song.durationMs,
		cover_url: subsonicCoverUrl(song.coverArt),
	};
}

function serializeAlbum(album: SubsonicAlbum) {
	return {
		id: album.id,
		name: album.name,
		artist: album.artist,
		year: album.year,
		song_count: album.songCount,
		cover_url: subsonicCoverUrl(album.coverArt),
	};
}

function serializePlaylist(playlist: SubsonicPlaylist) {
	return {
		id: playlist.id,
		name: playlist.name,
		song_count: playlist.songCount,
		cover_url: subsonicCoverUrl(playlist.coverArt),
	};
}

/**
 * Navidrome (Subsonic) source for the guild music library. Browsing and adding go through the
 * Fluxer API with the guild's membership checks; the audio and cover art are proxied through
 * signed, expiring URLs so listeners never learn the Navidrome address or login.
 */
export function GuildMusicSubsonicController(app: HonoApp) {
	app.get(
		'/guilds/:guild_id/music/navidrome',
		RateLimitMiddleware(RateLimitConfigs.GUILD_MUSIC_NAVIDROME_BROWSE),
		LoginRequired,
		Validator('param', GuildIdParam),
		OpenAPI({
			operationId: 'get_guild_music_navidrome_status',
			summary: 'Check whether Navidrome is available for the guild',
			description: 'Reports whether the Navidrome music source is enabled for this guild.',
			responseSchema: SubsonicStatusResponse,
			statusCode: 200,
			security: ['botToken', 'bearerToken', 'sessionToken'],
			tags: ['Guilds'],
		}),
		async (ctx) => {
			const guildId = createGuildID(ctx.req.valid('param').guild_id);
			return ctx.json(await ctx.get('guildMusicService').navidromeStatus(ctx.get('user').id, guildId), 200);
		},
	);

	app.get(
		'/guilds/:guild_id/music/navidrome/search',
		RateLimitMiddleware(RateLimitConfigs.GUILD_MUSIC_NAVIDROME_BROWSE),
		LoginRequired,
		Validator('param', GuildIdParam),
		Validator('query', SubsonicSearchQuery),
		OpenAPI({
			operationId: 'search_guild_music_navidrome',
			summary: 'Search Navidrome',
			description: 'Searches albums and songs in the connected Navidrome library.',
			responseSchema: SubsonicSearchResponse,
			statusCode: 200,
			security: ['botToken', 'bearerToken', 'sessionToken'],
			tags: ['Guilds'],
		}),
		async (ctx) => {
			const guildId = createGuildID(ctx.req.valid('param').guild_id);
			const client = await ctx.get('guildMusicService').assertSubsonicAccess(ctx.get('user').id, guildId);
			const result = await client.search(ctx.req.valid('query').q);
			return ctx.json({albums: result.albums.map(serializeAlbum), songs: result.songs.map(serializeSong)}, 200);
		},
	);

	app.get(
		'/guilds/:guild_id/music/navidrome/albums',
		RateLimitMiddleware(RateLimitConfigs.GUILD_MUSIC_NAVIDROME_BROWSE),
		LoginRequired,
		Validator('param', GuildIdParam),
		Validator('query', SubsonicAlbumListQuery),
		OpenAPI({
			operationId: 'list_guild_music_navidrome_albums',
			summary: 'List Navidrome albums',
			description: 'Lists albums in the connected Navidrome library, alphabetically.',
			responseSchema: SubsonicAlbumListResponse,
			statusCode: 200,
			security: ['botToken', 'bearerToken', 'sessionToken'],
			tags: ['Guilds'],
		}),
		async (ctx) => {
			const guildId = createGuildID(ctx.req.valid('param').guild_id);
			const client = await ctx.get('guildMusicService').assertSubsonicAccess(ctx.get('user').id, guildId);
			const {offset, size} = ctx.req.valid('query');
			const albums = await client.listAlbums(offset, size);
			return ctx.json({albums: albums.map(serializeAlbum)}, 200);
		},
	);

	app.get(
		'/guilds/:guild_id/music/navidrome/albums/:item_id',
		RateLimitMiddleware(RateLimitConfigs.GUILD_MUSIC_NAVIDROME_BROWSE),
		LoginRequired,
		Validator('param', GuildIdSubsonicItemParam),
		OpenAPI({
			operationId: 'get_guild_music_navidrome_album',
			summary: 'Get a Navidrome album',
			description: 'Returns an album and its songs from the connected Navidrome library.',
			responseSchema: SubsonicAlbumDetailResponse,
			statusCode: 200,
			security: ['botToken', 'bearerToken', 'sessionToken'],
			tags: ['Guilds'],
		}),
		async (ctx) => {
			const {guild_id, item_id} = ctx.req.valid('param');
			const client = await ctx
				.get('guildMusicService')
				.assertSubsonicAccess(ctx.get('user').id, createGuildID(guild_id));
			const {album, songs} = await client.getAlbum(item_id);
			return ctx.json({album: serializeAlbum(album), songs: songs.map(serializeSong)}, 200);
		},
	);

	app.get(
		'/guilds/:guild_id/music/navidrome/playlists',
		RateLimitMiddleware(RateLimitConfigs.GUILD_MUSIC_NAVIDROME_BROWSE),
		LoginRequired,
		Validator('param', GuildIdParam),
		OpenAPI({
			operationId: 'list_guild_music_navidrome_playlists',
			summary: 'List Navidrome playlists',
			description: 'Lists the playlists visible to the connected Navidrome account.',
			responseSchema: SubsonicPlaylistListResponse,
			statusCode: 200,
			security: ['botToken', 'bearerToken', 'sessionToken'],
			tags: ['Guilds'],
		}),
		async (ctx) => {
			const guildId = createGuildID(ctx.req.valid('param').guild_id);
			const client = await ctx.get('guildMusicService').assertSubsonicAccess(ctx.get('user').id, guildId);
			const playlists = await client.listPlaylists();
			return ctx.json({playlists: playlists.map(serializePlaylist)}, 200);
		},
	);

	app.get(
		'/guilds/:guild_id/music/navidrome/playlists/:item_id',
		RateLimitMiddleware(RateLimitConfigs.GUILD_MUSIC_NAVIDROME_BROWSE),
		LoginRequired,
		Validator('param', GuildIdSubsonicItemParam),
		OpenAPI({
			operationId: 'get_guild_music_navidrome_playlist',
			summary: 'Get a Navidrome playlist',
			description: 'Returns a playlist and its songs from the connected Navidrome library.',
			responseSchema: SubsonicPlaylistDetailResponse,
			statusCode: 200,
			security: ['botToken', 'bearerToken', 'sessionToken'],
			tags: ['Guilds'],
		}),
		async (ctx) => {
			const {guild_id, item_id} = ctx.req.valid('param');
			const client = await ctx
				.get('guildMusicService')
				.assertSubsonicAccess(ctx.get('user').id, createGuildID(guild_id));
			const {playlist, songs} = await client.getPlaylist(item_id);
			return ctx.json({playlist: serializePlaylist(playlist), songs: songs.map(serializeSong)}, 200);
		},
	);

	app.post(
		'/guilds/:guild_id/music-tracks/navidrome',
		RateLimitMiddleware(RateLimitConfigs.GUILD_MUSIC_TRACK_CREATE),
		LoginRequired,
		Validator('param', GuildIdParam),
		Validator('json', SubsonicAddTracksRequest),
		OpenAPI({
			operationId: 'add_guild_music_navidrome_tracks',
			summary: 'Add Navidrome songs to the guild library',
			description:
				'Adds songs from Navidrome to the guild music library by reference. Requires the Create Expressions permission.',
			requestSchema: SubsonicAddTracksRequest,
			responseSchema: SubsonicAddTracksResponse,
			statusCode: 201,
			security: ['botToken', 'bearerToken', 'sessionToken'],
			tags: ['Guilds'],
		}),
		async (ctx) => {
			const guildId = createGuildID(ctx.req.valid('param').guild_id);
			const {added, skipped} = await ctx
				.get('guildMusicService')
				.addSubsonicTracks(
					{userId: ctx.get('user').id, guildId, songIds: ctx.req.valid('json').song_ids},
					ctx.get('requestCache'),
				);
			return ctx.json({tracks: added.map(serializeMusicTrack), skipped}, 201);
		},
	);

	// The two routes below are authenticated by the signed token in the URL, not by a session,
	// because an <audio>/<img> element cannot send an Authorization header.
	const proxy = async (
		token: string,
		kind: 'stream' | 'cover',
		range: string | null,
		signal: AbortSignal,
	): Promise<Response> => {
		const client = getSubsonicClient();
		const id = verifyMusicStreamToken(Config.mediaProxy.secretKey, token, kind);
		if (!client || !id) return new Response('Not found', {status: 404});
		const upstream =
			kind === 'stream' ? await client.stream(id, range, signal) : await client.coverArt(id, COVER_SIZE_PX, signal);
		if (!upstream.ok && upstream.status !== 206) return new Response('Not found', {status: 404});
		const headers = new Headers();
		for (const name of FORWARDED_HEADERS) {
			const value = upstream.headers.get(name);
			if (value) headers.set(name, value);
		}
		headers.set('cache-control', 'private, max-age=3600');
		return new Response(upstream.body, {status: upstream.status, headers});
	};

	app.get(
		'/music/stream/:token',
		RateLimitMiddleware(RateLimitConfigs.MUSIC_STREAM),
		Validator('param', MusicStreamTokenParam),
		(ctx) => proxy(ctx.req.valid('param').token, 'stream', ctx.req.header('range') ?? null, ctx.req.raw.signal),
	);

	app.get(
		'/music/cover/:token',
		RateLimitMiddleware(RateLimitConfigs.MUSIC_STREAM),
		Validator('param', MusicStreamTokenParam),
		(ctx) => proxy(ctx.req.valid('param').token, 'cover', null, ctx.req.raw.signal),
	);
}
