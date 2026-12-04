// SPDX-License-Identifier: AGPL-3.0-or-later

import crypto from 'node:crypto';
import {BadGatewayError} from '@fluxer/errors/src/domains/core/BadGatewayError';
import {guardedFetch} from './NavidromeNetwork';

export interface SubsonicConfig {
	baseUrl: string;
	username: string;
	password: string;
}

export interface SubsonicSong {
	id: string;
	title: string;
	artist: string | null;
	album: string | null;
	durationMs: number;
	sizeBytes: number;
	suffix: string;
	contentType: string;
	coverArt: string | null;
}

export interface SubsonicAlbum {
	id: string;
	name: string;
	artist: string | null;
	year: number | null;
	songCount: number;
	coverArt: string | null;
}

export interface SubsonicPlaylist {
	id: string;
	name: string;
	songCount: number;
	coverArt: string | null;
}

/** Navidrome is unreachable or answered with something we cannot use: the caller sees a 502. */
export class SubsonicError extends BadGatewayError {
	constructor(message: string) {
		super({message});
	}
}

/** Navidrome rejected the username or password. */
export class SubsonicAuthError extends SubsonicError {}

const REQUEST_TIMEOUT_MS = 15_000;
// Subsonic JSON answers are small; a server streaming more than this is broken or hostile.
const MAX_JSON_BYTES = 4 * 1024 * 1024;

async function readJsonLimited(response: Response): Promise<unknown> {
	const reader = response.body?.getReader();
	if (!reader) throw new SubsonicError('Navidrome sent a response that is not valid');
	const chunks: Array<Uint8Array> = [];
	let total = 0;
	for (;;) {
		const {done, value} = await reader.read();
		if (done) break;
		total += value.byteLength;
		if (total > MAX_JSON_BYTES) {
			await reader.cancel().catch(() => {});
			throw new SubsonicError('Navidrome sent a response that is too large');
		}
		chunks.push(value);
	}
	return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
const API_VERSION = '1.16.1';

type RawRecord = Record<string, unknown>;

function str(value: unknown): string | null {
	return typeof value === 'string' && value.length > 0 ? value : null;
}

function num(value: unknown): number {
	return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

export function mapSong(raw: RawRecord): SubsonicSong {
	return {
		id: String(raw['id'] ?? ''),
		title: str(raw['title']) ?? 'Untitled',
		artist: str(raw['artist']),
		album: str(raw['album']),
		durationMs: Math.round(num(raw['duration']) * 1000),
		sizeBytes: num(raw['size']),
		suffix: (str(raw['suffix']) ?? '').toLowerCase(),
		contentType: str(raw['contentType']) ?? '',
		coverArt: str(raw['coverArt']),
	};
}

export function mapAlbum(raw: RawRecord): SubsonicAlbum {
	return {
		id: String(raw['id'] ?? ''),
		name: str(raw['name']) ?? str(raw['title']) ?? 'Unknown album',
		artist: str(raw['artist']),
		year: typeof raw['year'] === 'number' ? raw['year'] : null,
		songCount: num(raw['songCount']),
		// search3 omits coverArt for albums; Navidrome resolves the bare album cover id.
		coverArt: str(raw['coverArt']) ?? (raw['id'] ? `al-${String(raw['id'])}` : null),
	};
}

function mapPlaylist(raw: RawRecord): SubsonicPlaylist {
	return {
		id: String(raw['id'] ?? ''),
		name: str(raw['name']) ?? 'Playlist',
		songCount: num(raw['songCount']),
		coverArt: str(raw['coverArt']),
	};
}

/**
 * Minimal Subsonic/OpenSubsonic client for one Navidrome account.
 *
 * Uses the salted-token scheme (`t = md5(password + salt)`), so the password never appears in a
 * request URL. Callers of the Fluxer API never see this class's base URL or credentials.
 */
export class SubsonicClient {
	constructor(
		private readonly config: SubsonicConfig,
		private readonly fetchImpl: typeof fetch = guardedFetch,
	) {}

	private url(endpoint: string, params: Record<string, string | number> = {}): string {
		const salt = crypto.randomBytes(8).toString('hex');
		const token = crypto.createHash('md5').update(`${this.config.password}${salt}`).digest('hex');
		const query = new URLSearchParams({
			u: this.config.username,
			t: token,
			s: salt,
			v: API_VERSION,
			c: 'fluxer',
			f: 'json',
		});
		for (const [key, value] of Object.entries(params)) query.set(key, String(value));
		return `${this.config.baseUrl}/rest/${endpoint}?${query.toString()}`;
	}

	private async call(endpoint: string, params: Record<string, string | number> = {}): Promise<RawRecord> {
		let response: Response;
		try {
			response = await this.fetchImpl(this.url(endpoint, params), {signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)});
		} catch {
			throw new SubsonicError('Navidrome could not be reached');
		}
		if (!response.ok) throw new SubsonicError(`Navidrome responded ${response.status}`);
		let body: {'subsonic-response'?: RawRecord};
		try {
			body = (await readJsonLimited(response)) as {'subsonic-response'?: RawRecord};
		} catch {
			throw new SubsonicError('Navidrome sent a response that is not valid');
		}
		const payload = body['subsonic-response'];
		if (!payload || payload['status'] !== 'ok') {
			const error = payload?.['error'] as {code?: number; message?: string} | undefined;
			if (error?.code === 40 || error?.code === 41)
				throw new SubsonicAuthError(error.message ?? 'Wrong username or password');
			throw new SubsonicError(error?.message ?? 'Navidrome request failed');
		}
		return payload;
	}

	/** Checks the address and login. Returns the server software and version for display. */
	async ping(): Promise<string> {
		const payload = await this.call('ping');
		const type = typeof payload['type'] === 'string' ? payload['type'] : 'Subsonic';
		const version = typeof payload['serverVersion'] === 'string' ? ` ${payload['serverVersion']}` : '';
		return `${type}${version}`;
	}

	async search(query: string): Promise<{albums: Array<SubsonicAlbum>; songs: Array<SubsonicSong>}> {
		const payload = await this.call('search3', {query, artistCount: 0, albumCount: 12, songCount: 30});
		const result = (payload['searchResult3'] ?? {}) as {album?: Array<RawRecord>; song?: Array<RawRecord>};
		return {albums: (result.album ?? []).map(mapAlbum), songs: (result.song ?? []).map(mapSong)};
	}

	async listAlbums(offset: number, size: number): Promise<Array<SubsonicAlbum>> {
		const payload = await this.call('getAlbumList2', {type: 'alphabeticalByName', offset, size});
		const list = (payload['albumList2'] ?? {}) as {album?: Array<RawRecord>};
		return (list.album ?? []).map(mapAlbum);
	}

	async getAlbum(id: string): Promise<{album: SubsonicAlbum; songs: Array<SubsonicSong>}> {
		const payload = await this.call('getAlbum', {id});
		const album = (payload['album'] ?? {}) as RawRecord & {song?: Array<RawRecord>};
		return {album: mapAlbum(album), songs: (album.song ?? []).map(mapSong)};
	}

	async listPlaylists(): Promise<Array<SubsonicPlaylist>> {
		const payload = await this.call('getPlaylists');
		const list = (payload['playlists'] ?? {}) as {playlist?: Array<RawRecord>};
		return (list.playlist ?? []).map(mapPlaylist);
	}

	async getPlaylist(id: string): Promise<{playlist: SubsonicPlaylist; songs: Array<SubsonicSong>}> {
		const payload = await this.call('getPlaylist', {id});
		const raw = (payload['playlist'] ?? {}) as RawRecord & {entry?: Array<RawRecord>};
		return {playlist: mapPlaylist(raw), songs: (raw.entry ?? []).map(mapSong)};
	}

	async randomSongs(size: number): Promise<Array<SubsonicSong>> {
		const payload = await this.call('getRandomSongs', {size});
		const list = (payload['randomSongs'] ?? {}) as {song?: Array<RawRecord>};
		return (list.song ?? []).map(mapSong);
	}

	async getSong(id: string): Promise<SubsonicSong> {
		const payload = await this.call('getSong', {id});
		return mapSong((payload['song'] ?? {}) as RawRecord);
	}

	/** Opens Navidrome's original-quality stream, forwarding the listener's Range header. */
	stream(id: string, range: string | null, signal?: AbortSignal): Promise<Response> {
		return this.open('stream', {id, format: 'raw'}, range, signal);
	}

	coverArt(id: string, size: number, signal?: AbortSignal): Promise<Response> {
		return this.open('getCoverArt', {id, size}, null, signal);
	}

	// No total timeout here: a song streams for minutes. The caller's signal ends it when the listener leaves.
	private open(
		endpoint: string,
		params: Record<string, string | number>,
		range: string | null,
		signal?: AbortSignal,
	): Promise<Response> {
		const headers: Record<string, string> = {};
		if (range) headers['Range'] = range;
		return this.fetchImpl(this.url(endpoint, params), {headers, ...(signal ? {signal} : {})});
	}
}
