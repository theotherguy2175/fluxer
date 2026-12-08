// SPDX-License-Identifier: AGPL-3.0-or-later

import * as GuildMusicCommands from '@app/features/expressions/commands/GuildMusicCommands';
import {Logger} from '@app/features/platform/utils/AppLogger';
import MediaEngine from '@app/features/voice/engine/MediaEngineFacade';
import MusicSession from '@app/features/voice/state/MusicSession';
import VoiceSettings from '@app/features/voice/state/VoiceSettings';
import type {MusicStateResponse} from '@fluxer/schema/src/domains/guild/GuildMusicSchemas';
import {autorun, reaction} from 'mobx';

const logger = new Logger('MusicPlaybackEngine');

const DRIFT_TOLERANCE_MS = 350;
const DRIFT_CHECK_INTERVAL_MS = 2000;
const END_REPORT_JITTER_MS = 400;
const CLOCK_BLEND = 0.3;
const CLOCK_RESET_THRESHOLD_MS = 2000;
const END_REPORT_RETRY_MS = 1500;
const END_REPORT_MAX_ATTEMPTS = 4;
// A new revision of the current track that is further than this from its end means it restarted (repeat one).
const END_RESET_MARGIN_MS = 3000;

type AudioWithSink = HTMLAudioElement & {setSinkId?: (sinkId: string) => Promise<void>};

// Ears hear loudness logarithmically, so a linear slider crams all the useful range into its first
// few percent. An exponent of 1.5 puts 100% at 0 dB, 50% near -9 dB, 10% near -30 dB and 1% at
// exactly -60 dB; 0% is silent.
const VOLUME_CURVE_EXPONENT = 1.5;

/** Converts the 0-100 slider position to the 0-1 gain applied to the audio element. */
export function musicGainFromPercent(percent: number): number {
	const clamped = Math.min(100, Math.max(0, percent));
	return clamped === 0 ? 0 : (clamped / 100) ** VOLUME_CURVE_EXPONENT;
}

/**
 * Plays the voice channel's shared music session on this client only.
 *
 * The server owns the session (queue, position, status). This engine turns each state update into
 * a local <audio> element positioned where the server says playback should be right now, and
 * corrects drift on a timer. Volume and mute are purely local, and never touch voice or the
 * soundboard.
 */
class MusicPlaybackEngine {
	private audio: AudioWithSink | null = null;
	private preloadAudio: HTMLAudioElement | null = null;
	private preloadTrackId: string | null = null;
	private currentTrackId: string | null = null;
	private clockOffsetMs: number | null = null;
	private lastRevision = -1;
	private lastChannelId: string | null = null;
	private driftTimer: ReturnType<typeof setInterval> | null = null;
	private reportedEndForTrack: string | null = null;
	private appliedSinkId: string | null = null;
	private initialized = false;

	initialize(): void {
		if (this.initialized) return;
		this.initialized = true;
		MusicSession.configurePreferencesRemote({
			load: GuildMusicCommands.getMusicPreferences,
			save: GuildMusicCommands.saveMusicPreferences,
		});
		reaction(
			() => [MediaEngine.connected, MediaEngine.channelId] as const,
			([connected, channelId]) => {
				if (!connected || !channelId) {
					this.reset();
					return;
				}
				void MusicSession.syncPreferences();
				if (channelId !== this.lastChannelId) {
					this.reset();
					this.lastChannelId = channelId;
					void this.fetchState(channelId);
				}
			},
			{fireImmediately: true},
		);
		autorun(() => {
			const volume = MusicSession.volumePercent;
			const muted = MusicSession.muted;
			this.applyVolume(volume, muted);
		});
	}

	private applyVolume(volumePercent: number, muted: boolean): void {
		if (!this.audio) return;
		this.audio.muted = muted;
		this.audio.volume = musicGainFromPercent(volumePercent);
	}

	private serverNow(): number {
		return Date.now() + (this.clockOffsetMs ?? 0);
	}

	private learnClock(state: MusicStateResponse, receivedLocalMs: number): void {
		const sample = state.server_time_ms - receivedLocalMs;
		if (this.clockOffsetMs == null || Math.abs(sample - this.clockOffsetMs) > CLOCK_RESET_THRESHOLD_MS) {
			this.clockOffsetMs = sample;
			return;
		}
		this.clockOffsetMs = this.clockOffsetMs * (1 - CLOCK_BLEND) + sample * CLOCK_BLEND;
	}

	private expectedPositionMs(state: MusicStateResponse): number {
		if (state.status !== 'playing') return state.position_ms;
		return state.position_ms + Math.max(0, this.serverNow() - state.server_time_ms);
	}

	private async fetchState(channelId: string): Promise<void> {
		try {
			const state = await GuildMusicCommands.getState(channelId);
			this.applyState(state);
		} catch (error) {
			logger.debug('Could not fetch music state', {channelId, error});
		}
	}

	applyState(state: MusicStateResponse): void {
		if (!MediaEngine.connected || MediaEngine.channelId !== state.channel_id) return;
		if (state.channel_id === this.lastChannelId && state.revision < this.lastRevision) return;
		this.lastChannelId = state.channel_id;
		this.lastRevision = state.revision;
		this.learnClock(state, Date.now());
		MusicSession.setState(state);
		const current = state.current_track;
		if (current && state.status === 'playing' && this.reportedEndForTrack === current.id) {
			// The same track again with a fresh revision and nowhere near its end: it restarted (repeat one,
			// or repeat all on a single track), so its next ending must be reported again.
			if (this.expectedPositionMs(state) < current.duration_ms - END_RESET_MARGIN_MS) {
				this.reportedEndForTrack = null;
			}
		}
		if (state.status === 'stopped' || !current) {
			this.stopAudio();
			return;
		}
		const audio = this.ensureAudio();
		if (this.currentTrackId !== current.id) {
			this.currentTrackId = current.id;
			this.reportedEndForTrack = null;
			audio.src = current.url;
			audio.load();
		}
		this.preloadNext(state);
		this.applyOutputDevice(audio);
		const target = this.expectedPositionMs(state);
		const seekAndPlay = () => {
			const live = MusicSession.state;
			if (!live || live.current_track?.id !== current.id) return;
			audio.currentTime = Math.max(0, this.expectedPositionMs(live)) / 1000;
			if (live.status === 'playing') void this.tryPlay(audio);
			else audio.pause();
		};
		if (audio.readyState >= 1) {
			if (state.status === 'playing') {
				if (Math.abs(audio.currentTime * 1000 - target) > DRIFT_TOLERANCE_MS) {
					audio.currentTime = Math.max(0, target) / 1000;
				}
				void this.tryPlay(audio);
			} else {
				audio.pause();
				audio.currentTime = Math.max(0, target) / 1000;
			}
		} else {
			audio.addEventListener('loadedmetadata', seekAndPlay, {once: true});
		}
		this.startDriftTimer();
	}

	private ensureAudio(): AudioWithSink {
		if (this.audio) return this.audio;
		const audio: AudioWithSink = new Audio();
		audio.preload = 'auto';
		audio.addEventListener('ended', () => this.handleEnded());
		audio.addEventListener('error', () => {
			logger.warn('Music audio element error', {code: audio.error?.code, trackId: this.currentTrackId});
		});
		this.audio = audio;
		this.applyVolume(MusicSession.volumePercent, MusicSession.muted);
		return audio;
	}

	private async tryPlay(audio: HTMLAudioElement): Promise<void> {
		try {
			await audio.play();
			MusicSession.setNeedsInteraction(false);
		} catch (error) {
			if (error instanceof DOMException && error.name === 'NotAllowedError') {
				MusicSession.setNeedsInteraction(true);
				return;
			}
			logger.debug('Music play() rejected', {error});
		}
	}

	/** Called from a user gesture (for example the Music popover) after the browser blocked autoplay. */
	resumeAfterGesture(): void {
		const state = MusicSession.state;
		if (!this.audio || !state || state.status !== 'playing') return;
		this.audio.currentTime = Math.max(0, this.expectedPositionMs(state)) / 1000;
		void this.tryPlay(this.audio);
	}

	private applyOutputDevice(audio: AudioWithSink): void {
		const deviceId = VoiceSettings.getOutputDeviceId();
		const sinkId = !deviceId || deviceId === 'default' ? '' : deviceId;
		if (sinkId === this.appliedSinkId) return;
		if (typeof audio.setSinkId !== 'function') return;
		this.appliedSinkId = sinkId;
		audio.setSinkId(sinkId).catch((error) => logger.debug('Music setSinkId rejected', {error}));
	}

	private preloadNext(state: MusicStateResponse): void {
		const next = state.next_track;
		if (!next || next.id === state.current_track?.id) {
			this.releasePreload();
			return;
		}
		if (this.preloadTrackId === next.id) return;
		this.releasePreload();
		const preload = new Audio();
		preload.preload = 'auto';
		preload.src = next.url;
		this.preloadAudio = preload;
		this.preloadTrackId = next.id;
	}

	/** Stops a preload download and lets go of its socket and buffer. */
	private releasePreload(): void {
		if (this.preloadAudio) {
			this.preloadAudio.removeAttribute('src');
			this.preloadAudio.load();
		}
		this.preloadAudio = null;
		this.preloadTrackId = null;
	}

	private handleEnded(): void {
		const state = MusicSession.state;
		const trackId = this.currentTrackId;
		const channelId = MediaEngine.channelId;
		if (!state || !trackId || !channelId || this.reportedEndForTrack === trackId) return;
		this.reportedEndForTrack = trackId;
		this.reportEnd(channelId, trackId, 0);
	}

	/**
	 * Tells the server this track ended. The first attempt is jittered so a room of listeners does not all
	 * ask at once (the server only advances once); a failed request, or a server that does not think the track
	 * is over yet, is retried a few times before giving up.
	 */
	private reportEnd(channelId: string, trackId: string, attempt: number): void {
		const delay = attempt === 0 ? Math.random() * END_REPORT_JITTER_MS : END_REPORT_RETRY_MS;
		setTimeout(() => {
			if (this.currentTrackId !== trackId || MediaEngine.channelId !== channelId) return;
			GuildMusicCommands.next(channelId, trackId)
				.then((fresh) => {
					const stillOnTrack = fresh.current_track?.id === trackId && fresh.status === 'playing';
					this.applyState(fresh);
					if (stillOnTrack && this.currentTrackId === trackId && attempt + 1 < END_REPORT_MAX_ATTEMPTS) {
						// The server did not advance (its idea of the track length is longer than the audio): ask again.
						this.reportEnd(channelId, trackId, attempt + 1);
					}
				})
				.catch((error) => {
					logger.debug('Music end-of-track report failed', {error, attempt});
					if (attempt + 1 < END_REPORT_MAX_ATTEMPTS) this.reportEnd(channelId, trackId, attempt + 1);
					else if (this.currentTrackId === trackId) this.reportedEndForTrack = null;
				});
		}, delay);
	}

	private startDriftTimer(): void {
		if (this.driftTimer != null) return;
		this.driftTimer = setInterval(() => this.correctDrift(), DRIFT_CHECK_INTERVAL_MS);
	}

	private correctDrift(): void {
		const state = MusicSession.state;
		const audio = this.audio;
		if (!state || !audio || state.status !== 'playing' || audio.readyState < 2) return;
		const target = this.expectedPositionMs(state);
		if (Math.abs(audio.currentTime * 1000 - target) > DRIFT_TOLERANCE_MS * 2) {
			audio.currentTime = Math.max(0, target) / 1000;
		}
		if (audio.paused && !MusicSession.needsInteraction) void this.tryPlay(audio);
	}

	private stopAudio(): void {
		if (this.audio) {
			this.audio.pause();
			this.audio.removeAttribute('src');
			this.audio.load();
		}
		this.currentTrackId = null;
		this.reportedEndForTrack = null;
		this.releasePreload();
		if (this.driftTimer != null) {
			clearInterval(this.driftTimer);
			this.driftTimer = null;
		}
	}

	reset(): void {
		this.stopAudio();
		this.audio = null;
		this.appliedSinkId = null;
		this.lastRevision = -1;
		this.lastChannelId = null;
		this.clockOffsetMs = null;
		this.releasePreload();
		MusicSession.setState(null);
		MusicSession.setNeedsInteraction(false);
	}

	getPositionMs(): number {
		const state = MusicSession.state;
		if (!state) return 0;
		if (this.audio && this.currentTrackId && !this.audio.paused && this.audio.readyState >= 2) {
			return this.audio.currentTime * 1000;
		}
		return this.expectedPositionMs(state);
	}
}

export default new MusicPlaybackEngine();
