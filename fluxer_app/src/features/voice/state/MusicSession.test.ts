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
