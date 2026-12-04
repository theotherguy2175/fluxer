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

describe('Guild music settings and Navidrome gating', () => {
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

	it('defaults to Navidrome off with the most restrictive add permission', async () => {
		const {owner, guild} = await setupTestGuildWithMembers(harness, 0);
		const settings = await createBuilder<MusicSettings>(harness, owner.token)
			.get(`/guilds/${guild.id}/music-settings`)
			.execute();
		expect(settings.navidrome_enabled).toBe(false);
		expect(settings.navidrome_add_permission).toBe('manage_guild');
	});

	it('reports Navidrome as disabled to members until the community turns it on', async () => {
		const {guild, members} = await setupTestGuildWithMembers(harness, 1);
		const status = await createBuilder<{enabled: boolean; add_permission: string}>(harness, members[0]!.token)
			.get(`/guilds/${guild.id}/music/navidrome`)
			.execute();
		expect(status.enabled).toBe(false);
		expect(status.add_permission).toBe('manage_guild');
	});

	it('keeps the settings private to people who can manage the community', async () => {
		const {guild, members} = await setupTestGuildWithMembers(harness, 1);
		await createBuilder(harness, members[0]!.token)
			.get(`/guilds/${guild.id}/music-settings`)
			.expect(HTTP_STATUS.FORBIDDEN, 'MISSING_PERMISSIONS')
			.execute();
		await createBuilder(harness, members[0]!.token)
			.patch(`/guilds/${guild.id}/music-settings`)
			.body({navidrome_add_permission: 'create_expressions'})
			.expect(HTTP_STATUS.FORBIDDEN, 'MISSING_PERMISSIONS')
			.execute();
	});

	it('saves who may use Navidrome and rejects unknown levels', async () => {
		const {owner, guild} = await setupTestGuildWithMembers(harness, 0);
		const saved = await createBuilder<MusicSettings>(harness, owner.token)
			.patch(`/guilds/${guild.id}/music-settings`)
			.body({navidrome_add_permission: 'create_expressions'})
			.execute();
		expect(saved.navidrome_add_permission).toBe('create_expressions');
		const reloaded = await createBuilder<MusicSettings>(harness, owner.token)
			.get(`/guilds/${guild.id}/music-settings`)
			.execute();
		expect(reloaded.navidrome_add_permission).toBe('create_expressions');
		await createBuilder(harness, owner.token)
			.patch(`/guilds/${guild.id}/music-settings`)
			.body({navidrome_add_permission: 'everyone'})
			.expect(HTTP_STATUS.BAD_REQUEST)
			.execute();
	});

	it('refuses to turn Navidrome on when the instance has no server connected', async () => {
		const {owner, guild} = await setupTestGuildWithMembers(harness, 0);
		const settings = await createBuilder<MusicSettings>(harness, owner.token)
			.get(`/guilds/${guild.id}/music-settings`)
			.execute();
		expect(settings.instance_navidrome_available).toBe(false);
		await createBuilder(harness, owner.token)
			.patch(`/guilds/${guild.id}/music-settings`)
			.body({navidrome_enabled: true})
			.expect(HTTP_STATUS.FORBIDDEN)
			.execute();
	});

	it('blocks browsing and adding Navidrome songs while it is unavailable', async () => {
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
