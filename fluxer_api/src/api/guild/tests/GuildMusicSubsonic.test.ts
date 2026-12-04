// SPDX-License-Identifier: AGPL-3.0-or-later

import crypto from 'node:crypto';
import {describe, expect, it, vi} from 'vitest';
import {createMusicStreamToken, verifyMusicStreamToken} from '../music/subsonic/MusicStreamToken';
import {loadSubsonicConfig, SubsonicClient, type SubsonicConfig} from '../music/subsonic/SubsonicClient';

const SECRET = 'test-secret';

function config(overrides: Partial<SubsonicConfig> = {}): SubsonicConfig {
	return {baseUrl: 'http://navidrome.test', username: 'fluxer', password: 'pw', allowedGuilds: 'all', ...overrides};
}

function jsonResponse(payload: Record<string, unknown>): Response {
	return new Response(JSON.stringify({'subsonic-response': {status: 'ok', version: '1.16.1', ...payload}}), {
		status: 200,
		headers: {'content-type': 'application/json'},
	});
}

describe('MusicStreamToken', () => {
	it('round-trips the item id for the matching kind', () => {
		const token = createMusicStreamToken(SECRET, 'stream', 'song-1', '42');
		expect(verifyMusicStreamToken(SECRET, token, 'stream')).toEqual({id: 'song-1', guildId: '42'});
	});

	it('rejects a different kind, a different secret and a tampered body', () => {
		const token = createMusicStreamToken(SECRET, 'stream', 'song-1', '42');
		expect(verifyMusicStreamToken(SECRET, token, 'cover')).toBeNull();
		expect(verifyMusicStreamToken('other-secret', token, 'stream')).toBeNull();
		const [body, signature] = token.split('.');
		const forged = Buffer.from(JSON.stringify({k: 'stream', id: 'song-2', g: '42', exp: Date.now() + 1e9})).toString(
			'base64url',
		);
		expect(body).not.toBe(forged);
		expect(verifyMusicStreamToken(SECRET, `${forged}.${signature}`, 'stream')).toBeNull();
	});

	it('rejects expired and malformed tokens', () => {
		const now = 1_000_000;
		const token = createMusicStreamToken(SECRET, 'cover', 'cover-1', '42', now, 1000);
		expect(verifyMusicStreamToken(SECRET, token, 'cover', now + 999)).toEqual({id: 'cover-1', guildId: '42'});
		expect(verifyMusicStreamToken(SECRET, token, 'cover', now + 1000)).toBeNull();
		expect(verifyMusicStreamToken(SECRET, 'not-a-token', 'cover')).toBeNull();
		expect(verifyMusicStreamToken(SECRET, 'a.b.c', 'cover')).toBeNull();
	});
});

describe('MusicStreamToken binding', () => {
	it('carries the guild it was issued for and rejects a token whose body names another guild', () => {
		const token = createMusicStreamToken(SECRET, 'stream', 'song-1', '42');
		const [, signature] = token.split('.');
		const other = Buffer.from(JSON.stringify({k: 'stream', id: 'song-1', g: '43', exp: Date.now() + 1e9})).toString(
			'base64url',
		);
		expect(verifyMusicStreamToken(SECRET, `${other}.${signature}`, 'stream')).toBeNull();
	});

	it('is domain separated: a plain HMAC of the body (as the media proxy would sign) is not accepted', () => {
		const body = Buffer.from(JSON.stringify({k: 'stream', id: 'song-1', g: '42', exp: Date.now() + 1e9})).toString(
			'base64url',
		);
		const plain = crypto.createHmac('sha256', SECRET).update(body).digest('base64url');
		expect(verifyMusicStreamToken(SECRET, `${body}.${plain}`, 'stream')).toBeNull();
	});

	it('rejects a token without a numeric guild id', () => {
		const body = Buffer.from(JSON.stringify({k: 'stream', id: 'song-1', g: 'abc', exp: Date.now() + 1e9})).toString(
			'base64url',
		);
		const signature = crypto.createHmac('sha256', SECRET).update(`fluxer:music-stream:v1:${body}`).digest('base64url');
		expect(verifyMusicStreamToken(SECRET, `${body}.${signature}`, 'stream')).toBeNull();
	});
});

describe('loadSubsonicConfig', () => {
	it('is null unless the URL, user and password are all set', () => {
		expect(loadSubsonicConfig({})).toBeNull();
		expect(loadSubsonicConfig({FLUXER_NAVIDROME_URL: 'http://n', FLUXER_NAVIDROME_USER: 'u'})).toBeNull();
	});

	it('trims the trailing slash and parses the guild allowlist', () => {
		const loaded = loadSubsonicConfig({
			FLUXER_NAVIDROME_URL: 'http://n///',
			FLUXER_NAVIDROME_USER: 'u',
			FLUXER_NAVIDROME_PASSWORD: 'p',
			FLUXER_NAVIDROME_GUILDS: '1, 2',
		});
		expect(loaded?.baseUrl).toBe('http://n');
		expect(new SubsonicClient(loaded as SubsonicConfig).isGuildAllowed('2')).toBe(true);
		expect(new SubsonicClient(loaded as SubsonicConfig).isGuildAllowed('3')).toBe(false);
	});

	it('allows every guild with a wildcard, and none when the list is empty', () => {
		const base = {FLUXER_NAVIDROME_URL: 'http://n', FLUXER_NAVIDROME_USER: 'u', FLUXER_NAVIDROME_PASSWORD: 'p'};
		const wildcard = loadSubsonicConfig({...base, FLUXER_NAVIDROME_GUILDS: '*'}) as SubsonicConfig;
		const none = loadSubsonicConfig(base) as SubsonicConfig;
		expect(new SubsonicClient(wildcard).isGuildAllowed('42')).toBe(true);
		expect(new SubsonicClient(none).isGuildAllowed('42')).toBe(false);
	});
});

describe('SubsonicClient', () => {
	it('authenticates with a salted md5 token and never sends the password', async () => {
		const fetchMock = vi.fn(async () => jsonResponse({searchResult3: {}}));
		await new SubsonicClient(config(), fetchMock as unknown as typeof fetch).search('abba');
		const url = new URL((fetchMock.mock.calls[0] as unknown as [string])[0]);
		expect(url.pathname).toBe('/rest/search3');
		expect(url.searchParams.get('u')).toBe('fluxer');
		expect(url.toString()).not.toContain('p=pw');
		const salt = url.searchParams.get('s') ?? '';
		expect(url.searchParams.get('t')).toBe(crypto.createHash('md5').update(`pw${salt}`).digest('hex'));
	});

	it('maps songs and albums from the search response', async () => {
		const fetchMock = vi.fn(async () =>
			jsonResponse({
				searchResult3: {
					album: [{id: 'a1', name: 'Arrival', artist: 'ABBA', year: 1976, songCount: 10, coverArt: 'al-a1'}],
					song: [
						{
							id: 's1',
							title: 'Dancing Queen',
							artist: 'ABBA',
							album: 'Arrival',
							duration: 231,
							size: 5000,
							suffix: 'MP3',
						},
					],
				},
			}),
		);
		const result = await new SubsonicClient(config(), fetchMock as unknown as typeof fetch).search('abba');
		expect(result.albums[0]).toMatchObject({id: 'a1', name: 'Arrival', year: 1976, songCount: 10});
		expect(result.songs[0]).toMatchObject({id: 's1', durationMs: 231_000, suffix: 'mp3', coverArt: null});
	});

	it('turns a Subsonic error payload into a thrown error', async () => {
		const fetchMock = vi.fn(
			async () =>
				new Response(
					JSON.stringify({'subsonic-response': {status: 'failed', error: {code: 40, message: 'Wrong username'}}}),
				),
		);
		await expect(new SubsonicClient(config(), fetchMock as unknown as typeof fetch).getSong('x')).rejects.toThrow(
			'Wrong username',
		);
	});

	it('forwards the Range header when streaming', async () => {
		const fetchMock = vi.fn(async () => new Response('abc', {status: 206}));
		await new SubsonicClient(config(), fetchMock as unknown as typeof fetch).stream('s1', 'bytes=100-');
		const [url, init] = fetchMock.mock.calls[0] as unknown as [string, {headers: Record<string, string>}];
		expect(new URL(url).searchParams.get('id')).toBe('s1');
		expect(init.headers['Range']).toBe('bytes=100-');
	});

	it('maps an unreachable server, an HTML error page and a non-200 to a 502-style error', async () => {
		const down = vi.fn(async () => {
			throw new Error('connect ECONNREFUSED');
		});
		await expect(new SubsonicClient(config(), down as unknown as typeof fetch).getSong('x')).rejects.toMatchObject({
			status: 502,
		});
		const html = vi.fn(async () => new Response('<html>Bad gateway</html>', {status: 200}));
		await expect(new SubsonicClient(config(), html as unknown as typeof fetch).getSong('x')).rejects.toMatchObject({
			status: 502,
		});
		const notOk = vi.fn(async () => new Response('nope', {status: 503}));
		await expect(new SubsonicClient(config(), notOk as unknown as typeof fetch).getSong('x')).rejects.toMatchObject({
			status: 502,
		});
	});
});
