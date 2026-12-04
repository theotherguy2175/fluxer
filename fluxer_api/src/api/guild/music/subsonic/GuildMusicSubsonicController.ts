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
import type {SubsonicAlbum, SubsonicClient, SubsonicPlaylist, SubsonicSong} from './SubsonicClient';
import {subsonicCoverUrl} from './SubsonicProvider';

const COVER_SIZE_PX = 300;
const FORWARDED_HEADERS = ['content-type', 'content-length', 'content-range', 'accept-ranges', 'etag', 'last-modified'];

type GuildRef = {toString(): string};

function serializeSong(song: SubsonicSong, guildId: GuildRef) {
	return {
		id: song.id,
		title: song.title,
		artist: song.artist,
		album: song.album,
		duration_ms: song.durationMs,
		cover_url: subsonicCoverUrl(song.coverArt, guildId),
	};
}

function serializeAlbum(album: SubsonicAlbum, guildId: GuildRef) {
	return {
		id: album.id,
		name: album.name,
		artist: album.artist,
		year: album.year,
		song_count: album.songCount,
		cover_url: subsonicCoverUrl(album.coverArt, guildId),
	};
}

function serializePlaylist(playlist: SubsonicPlaylist, guildId: GuildRef) {
	return {
		id: playlist.id,
		name: playlist.name,
		song_count: playlist.songCount,
		cover_url: subsonicCoverUrl(playlist.coverArt, guildId),
	};
}

const RASTER_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif']);

function baseType(type: string): string {
	return (type.split(';')[0] ?? '').trim();
}

function isAudioType(type: string): boolean {
	return type.startsWith('audio/') || type === 'application/ogg' || type === 'application/octet-stream';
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
			return ctx.json(
				{
					albums: result.albums.map((entry) => serializeAlbum(entry, guildId)),
					songs: result.songs.map((entry) => serializeSong(entry, guildId)),
				},
				200,
			);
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
			return ctx.json({albums: albums.map((entry) => serializeAlbum(entry, guildId))}, 200);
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
			const guildId = createGuildID(guild_id);
			const client = await ctx
				.get('guildMusicService')
				.assertSubsonicAccess(ctx.get('user').id, createGuildID(guild_id));
			const {album, songs} = await client.getAlbum(item_id);
			return ctx.json(
				{album: serializeAlbum(album, guildId), songs: songs.map((entry) => serializeSong(entry, guildId))},
				200,
			);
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
			return ctx.json({playlists: playlists.map((entry) => serializePlaylist(entry, guildId))}, 200);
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
			const guildId = createGuildID(guild_id);
			const client = await ctx
				.get('guildMusicService')
				.assertSubsonicAccess(ctx.get('user').id, createGuildID(guild_id));
			const {playlist, songs} = await client.getPlaylist(item_id);
			return ctx.json(
				{playlist: serializePlaylist(playlist, guildId), songs: songs.map((entry) => serializeSong(entry, guildId))},
				200,
			);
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
	// because an <audio>/<img> element cannot send an Authorization header. The token names the guild it
	// was issued for, and the proxy refuses it once that guild no longer has Navidrome switched on.
	const proxy = async (
		service: {activeNavidromeClient(guildId: ReturnType<typeof createGuildID>): Promise<SubsonicClient | null>},
		token: string,
		kind: 'stream' | 'cover',
		range: string | null,
		signal: AbortSignal,
	): Promise<Response> => {
		const claims = verifyMusicStreamToken(Config.mediaProxy.secretKey, token, kind);
		const client = claims ? await service.activeNavidromeClient(createGuildID(BigInt(claims.guildId))) : null;
		if (!claims || !client) {
			return new Response('Not found', {status: 404});
		}
		let upstream: Response;
		try {
			upstream =
				kind === 'stream'
					? await client.stream(claims.id, range, signal)
					: await client.coverArt(claims.id, COVER_SIZE_PX, signal);
		} catch {
			return new Response('Bad gateway', {status: 502});
		}
		const discard = () => upstream.body?.cancel().catch(() => {});
		if (upstream.status === 416) {
			await discard();
			const headers = new Headers();
			const contentRange = upstream.headers.get('content-range');
			if (contentRange) headers.set('content-range', contentRange);
			return new Response(null, {status: 416, headers});
		}
		if (!upstream.ok) {
			await discard();
			return new Response('Not found', {status: 404});
		}
		// Subsonic reports errors as JSON with HTTP 200; never pass that on as if it were audio or an image.
		const type = (upstream.headers.get('content-type') ?? '').toLowerCase();
		if (kind === 'stream' ? !isAudioType(type) : !RASTER_IMAGE_TYPES.has(baseType(type))) {
			await discard();
			return new Response('Bad gateway', {status: 502});
		}
		const headers = new Headers();
		for (const name of FORWARDED_HEADERS) {
			const value = upstream.headers.get(name);
			if (value) headers.set(name, value);
		}
		headers.set('cache-control', 'private, max-age=3600');
		// The bytes come from a community-controlled server and are served from our origin: never let a browser
		// sniff or run them as a page.
		headers.set('x-content-type-options', 'nosniff');
		headers.set('content-security-policy', "sandbox; default-src 'none'");
		return new Response(upstream.body, {status: upstream.status, headers});
	};

	app.get(
		'/music/stream/:token',
		RateLimitMiddleware(RateLimitConfigs.MUSIC_STREAM),
		Validator('param', MusicStreamTokenParam),
		(ctx) =>
			proxy(
				ctx.get('guildMusicService'),
				ctx.req.valid('param').token,
				'stream',
				ctx.req.header('range') ?? null,
				ctx.req.raw.signal,
			),
	);

	app.get(
		'/music/cover/:token',
		RateLimitMiddleware(RateLimitConfigs.MUSIC_STREAM),
		Validator('param', MusicStreamTokenParam),
		(ctx) => proxy(ctx.get('guildMusicService'), ctx.req.valid('param').token, 'cover', null, ctx.req.raw.signal),
	);
}
