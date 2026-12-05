// SPDX-License-Identifier: AGPL-3.0-or-later

import MusicSession, {sourceRefFromKey} from '@app/features/voice/state/MusicSession';
import {beforeEach, describe, expect, it} from 'vitest';

describe('sourceRefFromKey', () => {
	it('maps the plain sources', () => {
		expect(sourceRefFromKey('library')).toEqual({type: 'library'});
		expect(sourceRefFromKey('navidrome_library')).toEqual({type: 'navidrome_library'});
	});

	it('maps playlist sources with their id', () => {
		expect(sourceRefFromKey('playlist:123')).toEqual({type: 'playlist', id: '123'});
		expect(sourceRefFromKey('navidrome_playlist:abc')).toEqual({type: 'navidrome_playlist', id: 'abc'});
	});

	it('rejects unknown keys and playlists without an id', () => {
		expect(sourceRefFromKey('playlist')).toBeNull();
		expect(sourceRefFromKey('navidrome_playlist:')).toBeNull();
		expect(sourceRefFromKey('radio')).toBeNull();
	});

	it('keeps playlist ids that contain a colon whole', () => {
		expect(sourceRefFromKey('navidrome_playlist:pl:123')).toEqual({type: 'navidrome_playlist', id: 'pl:123'});
	});
});

describe('MusicSession selected sources', () => {
	beforeEach(() => {
		MusicSession.selectedSourceKeys = {};
	});

	it('starts with the community library ticked so Play works out of the box', () => {
		expect(MusicSession.selectedSources('g1')).toEqual(['library']);
	});

	it('toggles a source on and off per community', () => {
		MusicSession.toggleSource('g1', 'navidrome_library');
		expect(MusicSession.selectedSources('g1')).toEqual(['library', 'navidrome_library']);
		MusicSession.toggleSource('g1', 'library');
		expect(MusicSession.selectedSources('g1')).toEqual(['navidrome_library']);
		expect(MusicSession.selectedSources('g2')).toEqual(['library']);
	});

	it('can be emptied completely', () => {
		MusicSession.toggleSource('g1', 'library');
		expect(MusicSession.selectedSources('g1')).toEqual([]);
	});
});

describe('MusicSession source groups', () => {
	beforeEach(() => {
		MusicSession.selectedSourceKeys = {};
		MusicSession.collapsedGroups = {};
	});

	it('ticks a whole group without duplicating sources that were already ticked', () => {
		MusicSession.toggleSource('g1', 'playlist:1');
		MusicSession.setSources('g1', ['playlist:1', 'playlist:2', 'playlist:3'], true);
		expect(MusicSession.selectedSources('g1')).toEqual(['library', 'playlist:1', 'playlist:2', 'playlist:3']);
	});

	it('clears only the sources of that group', () => {
		MusicSession.setSources('g1', ['playlist:1', 'playlist:2'], true);
		MusicSession.setSources('g1', ['playlist:1', 'playlist:2'], false);
		expect(MusicSession.selectedSources('g1')).toEqual(['library']);
	});

	it('remembers collapsed groups per community', () => {
		expect(MusicSession.isGroupCollapsed('g1', 'playlists')).toBe(false);
		MusicSession.toggleGroupCollapsed('g1', 'playlists');
		expect(MusicSession.isGroupCollapsed('g1', 'playlists')).toBe(true);
		expect(MusicSession.isGroupCollapsed('g2', 'playlists')).toBe(false);
		expect(MusicSession.isGroupCollapsed('g1', 'navidrome')).toBe(false);
		MusicSession.toggleGroupCollapsed('g1', 'playlists');
		expect(MusicSession.isGroupCollapsed('g1', 'playlists')).toBe(false);
	});
});
