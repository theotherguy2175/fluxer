// SPDX-License-Identifier: AGPL-3.0-or-later

import {afterEach, describe, expect, it, vi} from 'vitest';
import {decryptNavidromePassword, encryptNavidromePassword} from '../music/subsonic/NavidromeCredentials';
import {checkNavidromeUrl, guardedFetch, normalizeNavidromeUrl} from '../music/subsonic/NavidromeNetwork';
import {SubsonicAuthError, SubsonicClient} from '../music/subsonic/SubsonicClient';

describe('Navidrome credential encryption', () => {
	it('round-trips a password and never stores it in the clear', () => {
		const blob = encryptNavidromePassword('hunter2 with ünïcode', 'secret-a');
		expect(blob.startsWith('v1.')).toBe(true);
		expect(blob).not.toContain('hunter2');
		expect(decryptNavidromePassword(blob, 'secret-a')).toBe('hunter2 with ünïcode');
	});

	it('uses a fresh IV each time', () => {
		expect(encryptNavidromePassword('same', 'secret-a')).not.toBe(encryptNavidromePassword('same', 'secret-a'));
	});

	it('refuses a blob under another secret, a tampered blob and garbage', () => {
		const blob = encryptNavidromePassword('pw', 'secret-a');
		expect(decryptNavidromePassword(blob, 'secret-b')).toBeNull();
		const [version, iv, tag, data] = blob.split('.');
		const flipped = `${data?.slice(0, -2)}${data?.endsWith('AA') ? 'BB' : 'AA'}`;
		expect(decryptNavidromePassword([version, iv, tag, flipped].join('.'), 'secret-a')).toBeNull();
		expect(decryptNavidromePassword('nope', 'secret-a')).toBeNull();
		expect(decryptNavidromePassword(null, 'secret-a')).toBeNull();
	});
});

describe('Navidrome address rules', () => {
	afterEach(() => {
		delete process.env['FLUXER_MUSIC_PRIVATE_HOSTS'];
	});

	it('normalizes to an origin plus path and rejects anything that is not a plain http(s) address', () => {
		expect(normalizeNavidromeUrl(' https://music.example.com/ ')).toBe('https://music.example.com');
		expect(normalizeNavidromeUrl('http://music.example.com:4533/navidrome/')).toBe(
			'http://music.example.com:4533/navidrome',
		);
		expect(normalizeNavidromeUrl('ftp://music.example.com')).toBeNull();
		expect(normalizeNavidromeUrl('https://user:pw@music.example.com')).toBeNull();
		expect(normalizeNavidromeUrl('https://music.example.com/?u=a')).toBeNull();
		expect(normalizeNavidromeUrl('not a url')).toBeNull();
	});

	it('blocks internal, loopback, link-local and metadata addresses by default', async () => {
		for (const target of [
			'http://127.0.0.1:4533',
			'http://10.0.0.5:4533',
			'http://192.168.1.10',
			'http://172.16.0.1',
			'http://169.254.169.254',
			'http://[::1]:4533',
		]) {
			expect(await checkNavidromeUrl(target)).toBe('blocked');
		}
		expect(await checkNavidromeUrl('ftp://example.com')).toBe('invalid');
	});

	it('accepts a public https address but refuses plain http to a public host', async () => {
		expect(await checkNavidromeUrl('https://93.184.216.34')).toBe('ok');
		expect(await checkNavidromeUrl('http://93.184.216.34')).toBe('invalid');
	});

	it('lets the instance admin allow specific private hosts, and only those', async () => {
		process.env['FLUXER_MUSIC_PRIVATE_HOSTS'] = '10.0.0.5, other.internal';
		expect(await checkNavidromeUrl('http://10.0.0.5:4533')).toBe('ok');
		expect(await checkNavidromeUrl('http://10.0.0.6:4533')).toBe('blocked');
		expect(await checkNavidromeUrl('http://127.0.0.1:4533')).toBe('blocked');
	});

	it('refuses to fetch a blocked address and never follows a redirect', async () => {
		await expect(guardedFetch('http://127.0.0.1:4533/rest/ping')).rejects.toThrow();
		const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, {status: 302}));
		const response = await guardedFetch('https://93.184.216.34/rest/ping');
		expect(response.status).toBe(302);
		expect(spy.mock.calls[0]?.[1]).toMatchObject({redirect: 'manual'});
		spy.mockRestore();
	});
});

describe('SubsonicClient.ping and login errors', () => {
	const config = {baseUrl: 'http://navidrome.test', username: 'u', password: 'p'};

	it('returns the server software and version', async () => {
		const fetchMock = vi.fn(
			async () =>
				new Response(
					JSON.stringify({'subsonic-response': {status: 'ok', type: 'navidrome', serverVersion: '0.65.0 (abc)'}}),
				),
		);
		expect(await new SubsonicClient(config, fetchMock as unknown as typeof fetch).ping()).toBe(
			'navidrome 0.65.0 (abc)',
		);
	});

	it('tells a wrong login apart from an unreachable server', async () => {
		const wrong = vi.fn(
			async () =>
				new Response(
					JSON.stringify({
						'subsonic-response': {status: 'failed', error: {code: 40, message: 'Wrong username or password'}},
					}),
				),
		);
		await expect(new SubsonicClient(config, wrong as unknown as typeof fetch).ping()).rejects.toBeInstanceOf(
			SubsonicAuthError,
		);
		const other = vi.fn(
			async () =>
				new Response(JSON.stringify({'subsonic-response': {status: 'failed', error: {code: 0, message: 'x'}}})),
		);
		await expect(new SubsonicClient(config, other as unknown as typeof fetch).ping()).rejects.not.toBeInstanceOf(
			SubsonicAuthError,
		);
	});

	it('refuses an oversized response instead of buffering it', async () => {
		const huge = new Response(
			new ReadableStream({
				start(controller) {
					controller.enqueue(new Uint8Array(3 * 1024 * 1024));
					controller.enqueue(new Uint8Array(3 * 1024 * 1024));
					controller.close();
				},
			}),
		);
		const fetchMock = vi.fn(async () => huge);
		await expect(new SubsonicClient(config, fetchMock as unknown as typeof fetch).ping()).rejects.toMatchObject({
			status: 502,
		});
	});
});
