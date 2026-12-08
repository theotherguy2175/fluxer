// SPDX-License-Identifier: AGPL-3.0-or-later

import {MUSIC_DEFAULT_VOLUME_PERCENT, type MusicSourceType} from '@fluxer/constants/src/MusicConstants';
import type {MusicStateResponse} from '@fluxer/schema/src/domains/guild/GuildMusicSchemas';
import {makeAutoObservable} from 'mobx';

const VOLUME_STORAGE_KEY = 'fluxer:music:volume';
const MUTED_STORAGE_KEY = 'fluxer:music:muted';
const SOURCES_STORAGE_KEY = 'fluxer:music:sources';
const COLLAPSED_STORAGE_KEY = 'fluxer:music:collapsed-groups';
const DEFAULT_SOURCE_KEYS = ['library'];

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

function loadSelectedSources(): Record<string, Array<string>> {
	try {
		const parsed: unknown = JSON.parse(readStorage(SOURCES_STORAGE_KEY) ?? '{}');
		if (!parsed || typeof parsed !== 'object') return {};
		const result: Record<string, Array<string>> = {};
		for (const [guildId, keys] of Object.entries(parsed)) {
			if (Array.isArray(keys)) result[guildId] = keys.filter((key): key is string => typeof key === 'string');
		}
		return result;
	} catch {
		return {};
	}
}

function loadCollapsedGroups(): Record<string, boolean> {
	try {
		const parsed: unknown = JSON.parse(readStorage(COLLAPSED_STORAGE_KEY) ?? '{}');
		if (!parsed || typeof parsed !== 'object') return {};
		const result: Record<string, boolean> = {};
		for (const [key, value] of Object.entries(parsed)) if (value === true) result[key] = true;
		return result;
	} catch {
		return {};
	}
}

/**
 * A source is identified by a key: `library`, `playlist:<id>`, `navidrome_library` or
 * `navidrome_playlist:<id>`. This turns a key into the request shape the server takes.
 */
export function sourceRefFromKey(key: string): {type: MusicSourceType; id?: string} | null {
	const separator = key.indexOf(':');
	const type = separator === -1 ? key : key.slice(0, separator);
	const id = separator === -1 ? '' : key.slice(separator + 1);
	if (type === 'library' || type === 'navidrome_library') return {type};
	if ((type === 'playlist' || type === 'navidrome_playlist') && id) return {type, id};
	return null;
}

interface SourcesRemote {
	load(guildId: string): Promise<Array<string> | null>;
	save(guildId: string, keys: ReadonlyArray<string>): Promise<void>;
}

interface PreferencesRemote {
	load(): Promise<{volume_percent: number | null; muted: boolean | null} | null>;
	save(prefs: {volume_percent?: number; muted?: boolean}): Promise<void>;
}

const PREFERENCES_SAVE_DELAY_MS = 600;

class MusicSession {
	private preferencesRemote: PreferencesRemote | null = null;
	private preferencesSynced = false;
	private preferencesSaveTimer: ReturnType<typeof setTimeout> | null = null;
	private pendingPreferences: {volume_percent?: number; muted?: boolean} = {};
	private sourcesRemote: SourcesRemote | null = null;
	private syncedGuilds = new Set<string>();
	state: MusicStateResponse | null = null;
	volumePercent = loadVolume();
	muted = readStorage(MUTED_STORAGE_KEY) === '1';
	needsInteraction = false;
	libraryVersions: Record<string, number> = {};
	selectedSourceKeys: Record<string, Array<string>> = loadSelectedSources();
	collapsedGroups: Record<string, boolean> = loadCollapsedGroups();

	constructor() {
		makeAutoObservable(this, {}, {autoBind: true});
	}

	get isActive(): boolean {
		return this.state != null && this.state.status !== 'stopped' && this.state.current_track != null;
	}

	setState(state: MusicStateResponse | null): void {
		this.state = state;
	}

	/** Where the volume and mute choice are kept besides this browser, so they follow the user across devices. */
	configurePreferencesRemote(remote: PreferencesRemote): void {
		this.preferencesRemote = remote;
	}

	/**
	 * Adopts the volume saved on the account. An account with none yet is seeded from this browser's choice, so
	 * what the user already set is kept. Runs once per page load.
	 */
	async syncPreferences(): Promise<void> {
		const remote = this.preferencesRemote;
		if (!remote || this.preferencesSynced) return;
		this.preferencesSynced = true;
		const saved = await remote.load();
		if (!saved) return;
		if (saved.volume_percent != null) this.applyVolume(saved.volume_percent);
		if (saved.muted != null) this.applyMuted(saved.muted);
		if (saved.volume_percent == null && saved.muted == null) {
			const local = readStorage(VOLUME_STORAGE_KEY);
			if (local != null) this.queuePreferencesSave({volume_percent: this.volumePercent, muted: this.muted});
		}
	}

	private queuePreferencesSave(patch: {volume_percent?: number; muted?: boolean}): void {
		if (!this.preferencesRemote) return;
		this.pendingPreferences = {...this.pendingPreferences, ...patch};
		if (this.preferencesSaveTimer != null) clearTimeout(this.preferencesSaveTimer);
		this.preferencesSaveTimer = setTimeout(() => {
			this.preferencesSaveTimer = null;
			const toSave = this.pendingPreferences;
			this.pendingPreferences = {};
			void this.preferencesRemote?.save(toSave);
		}, PREFERENCES_SAVE_DELAY_MS);
	}

	private applyVolume(percent: number): void {
		this.volumePercent = clampPercent(percent);
		writeStorage(VOLUME_STORAGE_KEY, String(this.volumePercent));
	}

	private applyMuted(muted: boolean): void {
		this.muted = muted;
		writeStorage(MUTED_STORAGE_KEY, muted ? '1' : '0');
	}

	setVolume(percent: number): void {
		this.applyVolume(percent);
		this.queuePreferencesSave({volume_percent: this.volumePercent});
	}

	setMuted(muted: boolean): void {
		this.applyMuted(muted);
		this.queuePreferencesSave({muted});
	}

	toggleMuted(): void {
		this.setMuted(!this.muted);
	}

	setNeedsInteraction(value: boolean): void {
		this.needsInteraction = value;
	}

	selectedSources(guildId: string): Array<string> {
		return this.selectedSourceKeys[guildId] ?? DEFAULT_SOURCE_KEYS;
	}

	/** Where the ticked sources are kept besides this browser, so they follow the user across devices. */
	configureSourcesRemote(remote: SourcesRemote): void {
		this.sourcesRemote = remote;
	}

	/**
	 * Adopts the selection saved on the server for this community. A server that has none yet is seeded from this
	 * browser's copy, so selections made before the server kept them are not lost. Runs once per community.
	 */
	async syncSources(guildId: string): Promise<void> {
		const remote = this.sourcesRemote;
		if (!remote || this.syncedGuilds.has(guildId)) return;
		this.syncedGuilds.add(guildId);
		const saved = await remote.load(guildId);
		if (saved) {
			this.selectedSourceKeys = {...this.selectedSourceKeys, [guildId]: saved};
			writeStorage(SOURCES_STORAGE_KEY, JSON.stringify(this.selectedSourceKeys));
		} else if (this.selectedSourceKeys[guildId]) {
			void remote.save(guildId, this.selectedSourceKeys[guildId]);
		}
	}

	private storeSources(guildId: string, keys: Array<string>): void {
		this.selectedSourceKeys = {...this.selectedSourceKeys, [guildId]: keys};
		writeStorage(SOURCES_STORAGE_KEY, JSON.stringify(this.selectedSourceKeys));
		if (this.sourcesRemote) void this.sourcesRemote.save(guildId, keys);
	}

	toggleSource(guildId: string, key: string): void {
		const current = this.selectedSources(guildId);
		this.storeSources(guildId, current.includes(key) ? current.filter((entry) => entry !== key) : [...current, key]);
	}

	/** Ticks or clears several sources at once (a whole group). */
	setSources(guildId: string, keys: ReadonlyArray<string>, selected: boolean): void {
		const current = this.selectedSources(guildId);
		const next = selected
			? [...current, ...keys.filter((key) => !current.includes(key))]
			: current.filter((key) => !keys.includes(key));
		this.storeSources(guildId, next);
	}

	isGroupCollapsed(guildId: string, groupId: string): boolean {
		return this.collapsedGroups[`${guildId}:${groupId}`] === true;
	}

	toggleGroupCollapsed(guildId: string, groupId: string): void {
		const key = `${guildId}:${groupId}`;
		const next = {...this.collapsedGroups};
		if (next[key]) delete next[key];
		else next[key] = true;
		this.collapsedGroups = next;
		writeStorage(COLLAPSED_STORAGE_KEY, JSON.stringify(next));
	}

	bumpLibrary(guildId: string): void {
		this.libraryVersions = {...this.libraryVersions, [guildId]: (this.libraryVersions[guildId] ?? 0) + 1};
	}

	libraryVersion(guildId: string): number {
		return this.libraryVersions[guildId] ?? 0;
	}
}

export default new MusicSession();
