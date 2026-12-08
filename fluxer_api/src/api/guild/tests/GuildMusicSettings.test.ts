// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	MUSIC_NAVIDROME_DEFAULT_ADD_PERMISSION,
	normalizeNavidromeAddPermission,
} from '@fluxer/constants/src/MusicConstants';
import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';
import {type ApiTestHarness, createApiTestHarness} from '../../test/ApiTestHarness';
import {HTTP_STATUS} from '../../test/TestConstants';
import {createBuilder, createBuilderWithoutAuth} from '../../test/TestRequestBuilder';
import {setupTestGuildWithMembers} from './GuildTestUtils';

interface MusicSettings {
	instance_navidrome_available: boolean;
	navidrome_enabled: boolean;
	navidrome_add_permission: string;
}

describe('normalizeNavidromeAddPermission', () => {
	it('keeps the known levels', () => {
		expect(normalizeNavidromeAddPermission('manage_guild')).toBe('manage_guild');
		expect(normalizeNavidromeAddPermission('manage_expressions')).toBe('manage_expressions');
		expect(normalizeNavidromeAddPermission('create_expressions')).toBe('create_expressions');
	});

	it('falls back to the most restrictive level for missing or unknown values', () => {
		expect(MUSIC_NAVIDROME_DEFAULT_ADD_PERMISSION).toBe('manage_guild');
		expect(normalizeNavidromeAddPermission(null)).toBe('manage_guild');
		expect(normalizeNavidromeAddPermission(undefined)).toBe('manage_guild');
		expect(normalizeNavidromeAddPermission('everyone')).toBe('manage_guild');
		expect(normalizeNavidromeAddPermission('')).toBe('manage_guild');
	});
});

interface MusicSettings {
	navidrome_enabled: boolean;
	navidrome_add_permission: string;
	navidrome_url: string | null;
	navidrome_username: string | null;
	navidrome_password_set: boolean;
}

interface TestResult {
	ok: boolean;
	server: string | null;
	error: string | null;
}

const PUBLIC_URL = 'https://93.184.216.34';

describe('Guild music settings and the per-community Navidrome connection', () => {
	let harness: ApiTestHarness;
	beforeAll(async () => {
		harness = await createApiTestHarness();
	});
	afterAll(async () => {
		await harness?.shutdown();
	});
	beforeEach(async () => {
		await harness.reset();
	});

	const connect = (token: string, guildId: string, extra: Record<string, unknown> = {}) =>
		createBuilder<MusicSettings>(harness, token)
			.patch(`/guilds/${guildId}/music-settings`)
			.body({navidrome_url: PUBLIC_URL, navidrome_username: 'fluxer', navidrome_password: 'secret-pw', ...extra})
			.execute();

	it('defaults to nothing connected, Navidrome off and the most restrictive add permission', async () => {
		const {owner, guild} = await setupTestGuildWithMembers(harness, 0);
		const settings = await createBuilder<MusicSettings>(harness, owner.token)
			.get(`/guilds/${guild.id}/music-settings`)
			.execute();
		expect(settings).toEqual({
			navidrome_enabled: false,
			navidrome_add_permission: 'manage_guild',
			navidrome_url: null,
			navidrome_username: null,
			navidrome_password_set: false,
			default_shuffle: false,
		});
	});

	it('stores the shuffle default and keeps it when other settings change', async () => {
		const {owner, guild} = await setupTestGuildWithMembers(harness, 0);
		const on = await createBuilder<{default_shuffle: boolean}>(harness, owner.token)
			.patch(`/guilds/${guild.id}/music-settings`)
			.body({default_shuffle: true})
			.execute();
		expect(on.default_shuffle).toBe(true);
		const after = await createBuilder<{default_shuffle: boolean}>(harness, owner.token)
			.patch(`/guilds/${guild.id}/music-settings`)
			.body({navidrome_add_permission: 'create_expressions'})
			.execute();
		expect(after.default_shuffle).toBe(true);
	});

	it('reports Navidrome as disabled to members until the community connects and enables it', async () => {
		const {guild, members} = await setupTestGuildWithMembers(harness, 1);
		const status = await createBuilder<{enabled: boolean; add_permission: string}>(harness, members[0]!.token)
			.get(`/guilds/${guild.id}/music/navidrome`)
			.execute();
		expect(status.enabled).toBe(false);
		expect(status.add_permission).toBe('manage_guild');
	});

	it('keeps the settings and the connection test private to people who can manage the community', async () => {
		const {guild, members} = await setupTestGuildWithMembers(harness, 1);
		const member = members[0]!.token;
		await createBuilder(harness, member)
			.get(`/guilds/${guild.id}/music-settings`)
			.expect(HTTP_STATUS.FORBIDDEN, 'MISSING_PERMISSIONS')
			.execute();
		await createBuilder(harness, member)
			.patch(`/guilds/${guild.id}/music-settings`)
			.body({navidrome_add_permission: 'create_expressions'})
			.expect(HTTP_STATUS.FORBIDDEN, 'MISSING_PERMISSIONS')
			.execute();
		await createBuilder(harness, member)
			.post(`/guilds/${guild.id}/music-settings/navidrome/test`)
			.body({url: PUBLIC_URL, username: 'u', password: 'p'})
			.expect(HTTP_STATUS.FORBIDDEN, 'MISSING_PERMISSIONS')
			.execute();
	});

	it('saves the connection, never returns the password, and lets the community turn Navidrome on', async () => {
		const {owner, guild} = await setupTestGuildWithMembers(harness, 0);
		const saved = await connect(owner.token, guild.id);
		expect(saved.navidrome_url).toBe(PUBLIC_URL);
		expect(saved.navidrome_username).toBe('fluxer');
		expect(saved.navidrome_password_set).toBe(true);
		expect(JSON.stringify(saved)).not.toContain('secret-pw');
		const enabled = await createBuilder<MusicSettings>(harness, owner.token)
			.patch(`/guilds/${guild.id}/music-settings`)
			.body({navidrome_enabled: true})
			.execute();
		expect(enabled.navidrome_enabled).toBe(true);
		const reloaded = await createBuilder<MusicSettings>(harness, owner.token)
			.get(`/guilds/${guild.id}/music-settings`)
			.execute();
		expect(reloaded.navidrome_password_set).toBe(true);
		expect(JSON.stringify(reloaded)).not.toContain('secret-pw');
		const status = await createBuilder<{enabled: boolean}>(harness, owner.token)
			.get(`/guilds/${guild.id}/music/navidrome`)
			.execute();
		expect(status.enabled).toBe(true);
	});

	it('refuses to turn Navidrome on before a server and login are saved', async () => {
		const {owner, guild} = await setupTestGuildWithMembers(harness, 0);
		await createBuilder(harness, owner.token)
			.patch(`/guilds/${guild.id}/music-settings`)
			.body({navidrome_enabled: true})
			.expect(HTTP_STATUS.FORBIDDEN)
			.execute();
		await createBuilder(harness, owner.token)
			.patch(`/guilds/${guild.id}/music-settings`)
			.body({navidrome_url: PUBLIC_URL, navidrome_username: 'fluxer', navidrome_enabled: true})
			.expect(HTTP_STATUS.FORBIDDEN)
			.execute();
	});

	it('rejects addresses that are not public or not http(s)', async () => {
		const {owner, guild} = await setupTestGuildWithMembers(harness, 0);
		for (const [url, code] of [
			['http://127.0.0.1:4533', 'URL_NOT_PUBLICLY_ROUTABLE'],
			['http://169.254.169.254', 'URL_NOT_PUBLICLY_ROUTABLE'],
			['http://10.1.2.3', 'URL_NOT_PUBLICLY_ROUTABLE'],
			['ftp://example.com', 'INVALID_URL_FORMAT'],
			['https://user:pw@example.com', 'INVALID_URL_FORMAT'],
		] as const) {
			const response = await createBuilder<{errors?: Array<{code?: string}>}>(harness, owner.token)
				.patch(`/guilds/${guild.id}/music-settings`)
				.body({navidrome_url: url, navidrome_username: 'u', navidrome_password: 'p'})
				.expect(HTTP_STATUS.BAD_REQUEST)
				.execute();
			expect(response.errors?.some((error) => error.code === code)).toBe(true);
		}
	});

	it('forgets the stored password and switches Navidrome off when the server address changes', async () => {
		const {owner, guild} = await setupTestGuildWithMembers(harness, 0);
		await connect(owner.token, guild.id);
		await createBuilder(harness, owner.token)
			.patch(`/guilds/${guild.id}/music-settings`)
			.body({navidrome_enabled: true})
			.execute();
		const moved = await createBuilder<MusicSettings>(harness, owner.token)
			.patch(`/guilds/${guild.id}/music-settings`)
			.body({navidrome_url: 'https://93.184.216.35'})
			.execute();
		expect(moved.navidrome_url).toBe('https://93.184.216.35');
		expect(moved.navidrome_password_set).toBe(false);
		expect(moved.navidrome_enabled).toBe(false);
	});

	it('keeps the stored password when only the username or the permission changes', async () => {
		const {owner, guild} = await setupTestGuildWithMembers(harness, 0);
		await connect(owner.token, guild.id);
		const changed = await createBuilder<MusicSettings>(harness, owner.token)
			.patch(`/guilds/${guild.id}/music-settings`)
			.body({navidrome_username: 'other', navidrome_add_permission: 'create_expressions'})
			.execute();
		expect(changed.navidrome_password_set).toBe(true);
		expect(changed.navidrome_username).toBe('other');
		expect(changed.navidrome_add_permission).toBe('create_expressions');
	});

	it('disconnects completely when the address is cleared', async () => {
		const {owner, guild} = await setupTestGuildWithMembers(harness, 0);
		await connect(owner.token, guild.id);
		await createBuilder(harness, owner.token)
			.patch(`/guilds/${guild.id}/music-settings`)
			.body({navidrome_enabled: true})
			.execute();
		const cleared = await createBuilder<MusicSettings>(harness, owner.token)
			.patch(`/guilds/${guild.id}/music-settings`)
			.body({navidrome_url: null})
			.execute();
		expect(cleared).toMatchObject({
			navidrome_url: null,
			navidrome_username: null,
			navidrome_password_set: false,
			navidrome_enabled: false,
		});
	});

	it('rejects unknown add-permission levels', async () => {
		const {owner, guild} = await setupTestGuildWithMembers(harness, 0);
		await createBuilder(harness, owner.token)
			.patch(`/guilds/${guild.id}/music-settings`)
			.body({navidrome_add_permission: 'everyone'})
			.expect(HTTP_STATUS.BAD_REQUEST)
			.execute();
	});

	it('tests a connection without saving it, and reports blocked, invalid and passwordless attempts', async () => {
		const {owner, guild} = await setupTestGuildWithMembers(harness, 0);
		const test = (body: Record<string, unknown>) =>
			createBuilder<TestResult>(harness, owner.token)
				.post(`/guilds/${guild.id}/music-settings/navidrome/test`)
				.body(body)
				.execute();
		expect((await test({url: 'http://127.0.0.1:4533', username: 'u', password: 'p'})).error).toBe('blocked');
		expect((await test({url: 'http://169.254.169.254', username: 'u', password: 'p'})).error).toBe('blocked');
		expect((await test({url: 'ftp://x.example', username: 'u', password: 'p'})).error).toBe('invalid_url');
		expect((await test({url: PUBLIC_URL, username: 'u'})).error).toBe('no_password');
		const after = await createBuilder<MusicSettings>(harness, owner.token)
			.get(`/guilds/${guild.id}/music-settings`)
			.execute();
		expect(after.navidrome_url).toBeNull();
	});

	it('never uses the stored password for a different server than the one it was saved for', async () => {
		const {owner, guild} = await setupTestGuildWithMembers(harness, 0);
		await connect(owner.token, guild.id);
		const result = await createBuilder<TestResult>(harness, owner.token)
			.post(`/guilds/${guild.id}/music-settings/navidrome/test`)
			.body({url: 'https://93.184.216.99', username: 'fluxer'})
			.execute();
		expect(result.error).toBe('no_password');
	});

	it('blocks browsing and adding Navidrome songs while it is not connected and on', async () => {
		const {owner, guild} = await setupTestGuildWithMembers(harness, 0);
		await createBuilder(harness, owner.token)
			.get(`/guilds/${guild.id}/music/navidrome/search?q=abba`)
			.expect(HTTP_STATUS.FORBIDDEN)
			.execute();
		await createBuilder(harness, owner.token)
			.post(`/guilds/${guild.id}/music-tracks/navidrome`)
			.body({song_ids: ['x']})
			.expect(HTTP_STATUS.FORBIDDEN)
			.execute();
	});

	it('serves nothing for a forged or expired stream token', async () => {
		const {response} = await createBuilderWithoutAuth(harness)
			.get('/music/stream/not-a-real-token.with-a-bad-signature')
			.executeRaw();
		expect(response.status).toBe(HTTP_STATUS.NOT_FOUND);
		const cover = await createBuilderWithoutAuth(harness)
			.get('/music/cover/not-a-real-token.with-a-bad-signature')
			.executeRaw();
		expect(cover.response.status).toBe(HTTP_STATUS.NOT_FOUND);
	});
});
