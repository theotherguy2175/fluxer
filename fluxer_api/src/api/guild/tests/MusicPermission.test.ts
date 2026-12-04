// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	DEFAULT_PERMISSIONS,
	ElevatedPermissions,
	Permissions,
	PermissionsDescriptions,
} from '@fluxer/constants/src/ChannelConstants';
import {describe, expect, it} from 'vitest';

describe('CONTROL_MUSIC permission', () => {
	it('uses bit 55 and does not collide with any other permission', () => {
		expect(Permissions.CONTROL_MUSIC).toBe(1n << 55n);
		const values = Object.values(Permissions);
		expect(new Set(values).size).toBe(values.length);
		for (const value of values) {
			expect(value > 0n && (value & (value - 1n)) === 0n).toBe(true);
		}
	});

	it('is granted to everyone by default but is not an elevated permission', () => {
		expect(DEFAULT_PERMISSIONS & Permissions.CONTROL_MUSIC).toBe(Permissions.CONTROL_MUSIC);
		expect(ElevatedPermissions & Permissions.CONTROL_MUSIC).toBe(0n);
	});

	it('has a description for the permission editor', () => {
		expect(PermissionsDescriptions.CONTROL_MUSIC.length).toBeGreaterThan(10);
	});
});
