// SPDX-License-Identifier: AGPL-3.0-or-later

import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';
import {type ApiTestHarness, createApiTestHarness} from '../../test/ApiTestHarness';
import {HTTP_STATUS} from '../../test/TestConstants';
import {createBuilder} from '../../test/TestRequestBuilder';
import {setupTestGuildWithMembers} from './GuildTestUtils';

interface SourcePreferences {
	source_keys: Array<string> | null;
}

describe('Per-user music source selection', () => {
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

	it('is null until the user saves a selection', async () => {
		const {owner, guild} = await setupTestGuildWithMembers(harness, 0);
		const saved = await createBuilder<SourcePreferences>(harness, owner.token)
			.get(`/guilds/${guild.id}/music-sources`)
			.execute();
		expect(saved.source_keys).toBeNull();
	});

	it('saves, de-duplicates and returns the selection', async () => {
		const {owner, guild} = await setupTestGuildWithMembers(harness, 0);
		const keys = ['library', 'navidrome_library', 'navidrome_playlist:abc-123', 'library'];
		const result = await createBuilder<SourcePreferences>(harness, owner.token)
			.put(`/guilds/${guild.id}/music-sources`)
			.body({source_keys: keys})
			.execute();
		expect(result.source_keys).toEqual(['library', 'navidrome_library', 'navidrome_playlist:abc-123']);
		const saved = await createBuilder<SourcePreferences>(harness, owner.token)
			.get(`/guilds/${guild.id}/music-sources`)
			.execute();
		expect(saved.source_keys).toEqual(['library', 'navidrome_library', 'navidrome_playlist:abc-123']);
	});

	it("keeps one user's selection private from another member", async () => {
		const {owner, guild, members} = await setupTestGuildWithMembers(harness, 1);
		await createBuilder(harness, owner.token)
			.put(`/guilds/${guild.id}/music-sources`)
			.body({source_keys: ['navidrome_library']})
			.execute();
		const other = await createBuilder<SourcePreferences>(harness, members[0]!.token)
			.get(`/guilds/${guild.id}/music-sources`)
			.execute();
		expect(other.source_keys).toBeNull();
	});

	it('can clear the selection to an empty list', async () => {
		const {owner, guild} = await setupTestGuildWithMembers(harness, 0);
		await createBuilder(harness, owner.token)
			.put(`/guilds/${guild.id}/music-sources`)
			.body({source_keys: ['library']})
			.execute();
		const cleared = await createBuilder<SourcePreferences>(harness, owner.token)
			.put(`/guilds/${guild.id}/music-sources`)
			.body({source_keys: []})
			.execute();
		expect(cleared.source_keys).toEqual([]);
	});

	it('rejects keys that are not music sources', async () => {
		const {owner, guild} = await setupTestGuildWithMembers(harness, 0);
		await createBuilder(harness, owner.token)
			.put(`/guilds/${guild.id}/music-sources`)
			.body({source_keys: ['../etc/passwd']})
			.expect(HTTP_STATUS.BAD_REQUEST)
			.execute();
	});
});
