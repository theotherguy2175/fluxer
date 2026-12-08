// SPDX-License-Identifier: AGPL-3.0-or-later

import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';
import {type ApiTestHarness, createApiTestHarness} from '../../test/ApiTestHarness';
import {HTTP_STATUS} from '../../test/TestConstants';
import {createBuilder} from '../../test/TestRequestBuilder';
import {setupTestGuildWithMembers} from './GuildTestUtils';

interface MusicPreferences {
	volume_percent: number | null;
	muted: boolean | null;
}

describe('Per-user music volume', () => {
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

	it('is empty until the user saves something', async () => {
		const {owner} = await setupTestGuildWithMembers(harness, 0);
		const saved = await createBuilder<MusicPreferences>(harness, owner.token)
			.get('/users/@me/music-preferences')
			.execute();
		expect(saved).toEqual({volume_percent: null, muted: null});
	});

	it('saves volume and mute separately, keeping what was not sent', async () => {
		const {owner} = await setupTestGuildWithMembers(harness, 0);
		await createBuilder(harness, owner.token).put('/users/@me/music-preferences').body({volume_percent: 35}).execute();
		const result = await createBuilder<MusicPreferences>(harness, owner.token)
			.put('/users/@me/music-preferences')
			.body({muted: true})
			.execute();
		expect(result).toEqual({volume_percent: 35, muted: true});
	});

	it("keeps one user's volume private from another", async () => {
		const {owner, members} = await setupTestGuildWithMembers(harness, 1);
		await createBuilder(harness, owner.token).put('/users/@me/music-preferences').body({volume_percent: 80}).execute();
		const other = await createBuilder<MusicPreferences>(harness, members[0]!.token)
			.get('/users/@me/music-preferences')
			.execute();
		expect(other.volume_percent).toBeNull();
	});

	it('rejects a volume outside 0 to 100', async () => {
		const {owner} = await setupTestGuildWithMembers(harness, 0);
		await createBuilder(harness, owner.token)
			.put('/users/@me/music-preferences')
			.body({volume_percent: 150})
			.expect(HTTP_STATUS.BAD_REQUEST)
			.execute();
	});
});
