// SPDX-License-Identifier: AGPL-3.0-or-later

import {MUSIC_DEFAULT_VOLUME_PERCENT} from '@fluxer/constants/src/MusicConstants';
import type {MusicStateResponse} from '@fluxer/schema/src/domains/guild/GuildMusicSchemas';
import {makeAutoObservable} from 'mobx';

const VOLUME_STORAGE_KEY = 'fluxer:music:volume';
const MUTED_STORAGE_KEY = 'fluxer:music:muted';

function readStorage(key: string): string | null {
	try {
		return globalThis.localStorage?.getItem(key) ?? null;
	} catch {
		return null;
	}
}

function writeStorage(key: string, value: string): void {
	try {
		globalThis.localStorage?.setItem(key, value);
	} catch {}
}

function clampPercent(value: number): number {
	if (!Number.isFinite(value)) return MUSIC_DEFAULT_VOLUME_PERCENT;
	return Math.min(100, Math.max(0, Math.round(value)));
}

function loadVolume(): number {
	const raw = readStorage(VOLUME_STORAGE_KEY);
	if (raw == null) return MUSIC_DEFAULT_VOLUME_PERCENT;
	return clampPercent(Number(raw));
}

class MusicSession {
	state: MusicStateResponse | null = null;
	volumePercent = loadVolume();
	muted = readStorage(MUTED_STORAGE_KEY) === '1';
	needsInteraction = false;
	libraryVersions: Record<string, number> = {};

	constructor() {
		makeAutoObservable(this, {}, {autoBind: true});
	}

	get isActive(): boolean {
		return this.state != null && this.state.status !== 'stopped' && this.state.current_track != null;
	}

	setState(state: MusicStateResponse | null): void {
		this.state = state;
	}

	setVolume(percent: number): void {
		this.volumePercent = clampPercent(percent);
		writeStorage(VOLUME_STORAGE_KEY, String(this.volumePercent));
	}

	setMuted(muted: boolean): void {
		this.muted = muted;
		writeStorage(MUTED_STORAGE_KEY, muted ? '1' : '0');
	}

	toggleMuted(): void {
		this.setMuted(!this.muted);
	}

	setNeedsInteraction(value: boolean): void {
		this.needsInteraction = value;
	}

	bumpLibrary(guildId: string): void {
		this.libraryVersions = {...this.libraryVersions, [guildId]: (this.libraryVersions[guildId] ?? 0) + 1};
	}

	libraryVersion(guildId: string): number {
		return this.libraryVersions[guildId] ?? 0;
	}
}

export default new MusicSession();
