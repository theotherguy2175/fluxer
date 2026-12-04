// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	MUSIC_NAVIDROME_DEFAULT_ADD_PERMISSION,
	normalizeNavidromeAddPermission,
} from '@fluxer/constants/src/MusicConstants';
import {describe, expect, it} from 'vitest';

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
