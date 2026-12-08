// SPDX-License-Identifier: AGPL-3.0-or-later

import * as GuildMusicCommands from '@app/features/expressions/commands/GuildMusicCommands';
import MediaEngine from '@app/features/voice/engine/MediaEngineFacade';
import MusicPlaybackEngine, {musicGainFromPercent} from '@app/features/voice/engine/MusicPlaybackEngine';
import MusicSession from '@app/features/voice/state/MusicSession';
import type {MusicStateResponse} from '@fluxer/schema/src/domains/guild/GuildMusicSchemas';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@app/features/voice/engine/MediaEngineFacade', () => ({
	default: {connected: true, channelId: 'channel-1', guildId: 'guild-1'},
}));

vi.mock('@app/features/voice/state/VoiceSettings', () => ({
	default: {getOutputDeviceId: () => 'default'},
}));

vi.mock('@app/features/expressions/commands/GuildMusicCommands', () => ({
	getState: vi.fn(() => Promise.resolve(null)),
	next: vi.fn(() => Promise.resolve(null)),
	getMusicPreferences: vi.fn(() => Promise.resolve(null)),
	saveMusicPreferences: vi.fn(() => Promise.resolve()),
}));

class FakeAudio {
	static instances: Array<FakeAudio> = [];
	src = '';
	preload = '';
	volume = 1;
	muted = false;
	paused = true;
	readyState = 4;
	currentTime = 0;
	error: {code: number} | null = null;
	private listeners = new Map<string, Array<() => void>>();
	playMock = vi.fn(() => {
		this.paused = false;
		return Promise.resolve();
	});

	constructor() {
		FakeAudio.instances.push(this);
	}

	play(): Promise<void> {
		return this.playMock();
	}

	pause(): void {
		this.paused = true;
	}

	load(): void {}

	removeAttribute(): void {
		this.src = '';
	}

	addEventListener(type: string, listener: () => void): void {
		this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
	}

	emit(type: string): void {
		for (const listener of this.listeners.get(type) ?? []) listener();
	}
}

function makeState(overrides: Partial<MusicStateResponse> = {}): MusicStateResponse {
	return {
		channel_id: 'channel-1',
		guild_id: 'guild-1',
		status: 'playing',
		queue: ['t1', 't2'],
		index: 0,
		position_ms: 0,
		server_time_ms: Date.now(),
		repeat: 'off',
		shuffle: false,
		started_by: 'user-1',
		revision: 1,
		current_track: {
			id: 't1',
			name: 'Song One',
			artist: null,
			duration_ms: 60_000,
			content_type: 'audio/mpeg',
			url: 'https://example.invalid/t1.mp3',
		},
		next_track: {
			id: 't2',
			name: 'Song Two',
			artist: null,
			duration_ms: 30_000,
			content_type: 'audio/mpeg',
			url: 'https://example.invalid/t2.mp3',
		},
		...overrides,
	};
}

function mainAudio(): FakeAudio {
	const audio = FakeAudio.instances[0];
	if (!audio) throw new Error('no audio element was created');
	return audio;
}

describe('MusicPlaybackEngine', () => {
	beforeEach(() => {
		MusicPlaybackEngine.reset();
		FakeAudio.instances = [];
		vi.stubGlobal('Audio', FakeAudio);
		vi.mocked(MediaEngine).connected = true;
		vi.mocked(MediaEngine).channelId = 'channel-1';
		vi.mocked(GuildMusicCommands.next).mockClear();
		MusicSession.setMuted(false);
		MusicSession.setVolume(10);
		MusicSession.setState(null);
		MusicSession.setNeedsInteraction(false);
	});

	afterEach(() => {
		MusicPlaybackEngine.reset();
		vi.unstubAllGlobals();
		vi.useRealTimers();
	});

	it('loads the current track and starts playing at the server position', () => {
		MusicPlaybackEngine.applyState(makeState({revision: 1}));
		const audio = mainAudio();
		expect(audio.src).toBe('https://example.invalid/t1.mp3');
		expect(audio.playMock).toHaveBeenCalled();
		expect(MusicSession.state?.current_track?.name).toBe('Song One');
	});

	it('starts at the server position and tracks elapsed time when the element cannot report it', () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date('2026-12-04T00:00:00Z'));
		MusicPlaybackEngine.applyState(makeState({revision: 20, position_ms: 5_000, server_time_ms: Date.now()}));
		const audio = mainAudio();
		expect(audio.currentTime).toBeCloseTo(5, 1);
		audio.readyState = 0;
		vi.setSystemTime(new Date('2026-12-04T00:00:03Z'));
		expect(MusicPlaybackEngine.getPositionMs()).toBeGreaterThanOrEqual(7_900);
		expect(MusicPlaybackEngine.getPositionMs()).toBeLessThanOrEqual(8_100);
	});

	it('snaps a drifting element back to the server position on the next state', () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date('2026-12-04T00:00:00Z'));
		MusicPlaybackEngine.applyState(makeState({revision: 25, position_ms: 10_000, server_time_ms: Date.now()}));
		const audio = mainAudio();
		audio.currentTime = 30;
		MusicPlaybackEngine.applyState(makeState({revision: 26, position_ms: 10_000, server_time_ms: Date.now()}));
		expect(audio.currentTime).toBeCloseTo(10, 1);
	});

	it('maps the slider to gain on a perceptual curve: 1% is -60 dB, 100% is 0 dB, 0% is silent', () => {
		expect(musicGainFromPercent(100)).toBe(1);
		expect(musicGainFromPercent(0)).toBe(0);
		expect(20 * Math.log10(musicGainFromPercent(1))).toBeCloseTo(-60, 5);
		expect(20 * Math.log10(musicGainFromPercent(10))).toBeCloseTo(-30, 5);
		expect(20 * Math.log10(musicGainFromPercent(50))).toBeCloseTo(-9.03, 1);
		expect(musicGainFromPercent(150)).toBe(1);
		expect(musicGainFromPercent(-5)).toBe(0);
	});

	it('applies the local volume through the curve and the mute switch', () => {
		MusicPlaybackEngine.initialize();
		MusicPlaybackEngine.applyState(makeState({revision: 30}));
		expect(mainAudio().volume).toBeCloseTo(musicGainFromPercent(10), 5);
		MusicSession.setVolume(40);
		expect(mainAudio().volume).toBeCloseTo(musicGainFromPercent(40), 5);
		MusicSession.setMuted(true);
		expect(mainAudio().muted).toBe(true);
	});

	it('pauses and holds the position when the session is paused', () => {
		MusicPlaybackEngine.applyState(makeState({revision: 40}));
		MusicPlaybackEngine.applyState(makeState({revision: 41, status: 'paused', position_ms: 12_000}));
		const audio = mainAudio();
		expect(audio.paused).toBe(true);
		expect(audio.currentTime).toBeCloseTo(12, 1);
	});

	it('stops and clears the source when the session stops', () => {
		MusicPlaybackEngine.applyState(makeState({revision: 50}));
		MusicPlaybackEngine.applyState(makeState({revision: 51, status: 'stopped', current_track: null, next_track: null}));
		const audio = mainAudio();
		expect(audio.paused).toBe(true);
		expect(audio.src).toBe('');
	});

	it('ignores stale revisions, other channels, and states while not in voice', () => {
		MusicPlaybackEngine.applyState(makeState({revision: 60, position_ms: 1_000}));
		MusicPlaybackEngine.applyState(makeState({revision: 59, status: 'paused'}));
		expect(MusicSession.state?.revision).toBe(60);
		MusicPlaybackEngine.applyState(makeState({revision: 61, channel_id: 'channel-2'}));
		expect(MusicSession.state?.revision).toBe(60);
		vi.mocked(MediaEngine).connected = false;
		MusicPlaybackEngine.applyState(makeState({revision: 62}));
		expect(MusicSession.state?.revision).toBe(60);
	});

	it('reports the end of a track once, naming the track that ended', () => {
		vi.useFakeTimers();
		MusicPlaybackEngine.applyState(makeState({revision: 70}));
		const audio = mainAudio();
		audio.emit('ended');
		audio.emit('ended');
		vi.advanceTimersByTime(1_000);
		expect(GuildMusicCommands.next).toHaveBeenCalledTimes(1);
		expect(GuildMusicCommands.next).toHaveBeenCalledWith('channel-1', 't1');
	});

	it('reports the end again when the same track restarts (repeat one)', () => {
		vi.useFakeTimers();
		MusicPlaybackEngine.applyState(makeState({revision: 200, repeat: 'one', next_track: null}));
		mainAudio().emit('ended');
		vi.advanceTimersByTime(1_000);
		expect(GuildMusicCommands.next).toHaveBeenCalledTimes(1);
		MusicPlaybackEngine.applyState(
			makeState({revision: 201, repeat: 'one', next_track: null, position_ms: 0, server_time_ms: Date.now()}),
		);
		mainAudio().emit('ended');
		vi.advanceTimersByTime(1_000);
		expect(GuildMusicCommands.next).toHaveBeenCalledTimes(2);
	});

	it('retries a failed end-of-track report', async () => {
		vi.useFakeTimers();
		vi.mocked(GuildMusicCommands.next).mockRejectedValueOnce(new Error('boom'));
		MusicPlaybackEngine.applyState(makeState({revision: 210}));
		mainAudio().emit('ended');
		await vi.advanceTimersByTimeAsync(1_000);
		expect(GuildMusicCommands.next).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(2_000);
		expect(GuildMusicCommands.next).toHaveBeenCalledTimes(2);
	});

	it('does not restart the preload when only the signed url of the next track changes', () => {
		MusicPlaybackEngine.applyState(makeState({revision: 220}));
		const before = FakeAudio.instances.length;
		const rotated = makeState({revision: 221});
		if (rotated.next_track)
			rotated.next_track = {...rotated.next_track, url: 'https://example.invalid/t2.mp3?token=new'};
		MusicPlaybackEngine.applyState(rotated);
		expect(FakeAudio.instances.length).toBe(before);
	});

	it('frees the preload download when the next track changes and when playback stops', () => {
		MusicPlaybackEngine.applyState(makeState({revision: 230}));
		const preload = FakeAudio.instances.find((audio) => audio.src === 'https://example.invalid/t2.mp3');
		expect(preload).toBeDefined();
		MusicPlaybackEngine.applyState(
			makeState({
				revision: 231,
				next_track: {
					id: 't3',
					name: 'Song Three',
					artist: null,
					duration_ms: 1000,
					content_type: 'audio/mpeg',
					url: 'https://example.invalid/t3.mp3',
				},
			}),
		);
		expect(preload?.src).toBe('');
		const second = FakeAudio.instances.find((audio) => audio.src === 'https://example.invalid/t3.mp3');
		MusicPlaybackEngine.applyState(
			makeState({revision: 232, status: 'stopped', current_track: null, next_track: null}),
		);
		expect(second?.src).toBe('');
	});

	it('preloads the next track so the transition has no gap', () => {
		MusicPlaybackEngine.applyState(makeState({revision: 80}));
		const sources = FakeAudio.instances.map((audio) => audio.src);
		expect(sources).toContain('https://example.invalid/t2.mp3');
	});

	it('flags that a click is needed when the browser blocks autoplay', async () => {
		const blocked = new DOMException('blocked', 'NotAllowedError');
		const original = FakeAudio.prototype.play;
		FakeAudio.prototype.play = () => Promise.reject(blocked);
		try {
			MusicPlaybackEngine.applyState(makeState({revision: 90}));
			await Promise.resolve();
			await Promise.resolve();
			expect(MusicSession.needsInteraction).toBe(true);
		} finally {
			FakeAudio.prototype.play = original;
		}
	});
});
