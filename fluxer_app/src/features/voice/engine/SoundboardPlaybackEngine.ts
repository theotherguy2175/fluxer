// SPDX-License-Identifier: AGPL-3.0-or-later

import {Logger} from '@app/features/platform/utils/AppLogger';
import StreamerMode from '@app/features/streamer_mode/state/StreamerMode';
import Sound from '@app/features/ui/state/Sound';
import {getEffectiveAudioState} from '@app/features/voice/engine/VoiceEffectiveAudioState';
import VoiceSettings from '@app/features/voice/state/VoiceSettings';
import {soundboardMultiplierToGain} from '@app/features/voice/utils/SoundboardVolumeCurve';
import {SOUNDBOARD_MAX_VOLUME} from '@fluxer/constants/src/SoundboardConstants';

const logger = new Logger('SoundboardPlaybackEngine');

const BUFFER_CACHE_LIMIT = 16;
const MAX_MASTER_VOLUME_PERCENT = 200;
const MAX_GAIN = 4;

interface PlayParams {
	/** Who triggered the play; sounds are tracked per player so one player cannot cut off another's copy. */
	userId?: string | null;
	hash: string;
	url: string;
	volume?: number;
	restartOnRepeat?: boolean;
	/** Community floor (percent) on the member's own soundboard volume slider. */
	minVolumePercent?: number;
	/** Play at exactly this member volume (percent), ignoring the member's slider and the floor. For previews. */
	memberVolumeOverridePercent?: number;
}

class SoundboardPlaybackEngine {
	private audioContext: AudioContext | null = null;
	private bufferCache: Map<string, AudioBuffer> = new Map();
	private activeSources: Map<string, Set<AudioBufferSourceNode>> = new Map();
	private lastAppliedSinkId: string | null = null;

	private ensureContext(): AudioContext | null {
		if (typeof window === 'undefined') return null;
		if (this.audioContext && this.audioContext.state !== 'closed') {
			if (this.audioContext.state === 'suspended') {
				void this.audioContext.resume().catch((error) => {
					logger.debug('Soundboard AudioContext resume rejected', {error});
				});
			}
			return this.audioContext;
		}
		const Ctor =
			window.AudioContext || (window as typeof window & {webkitAudioContext?: typeof AudioContext}).webkitAudioContext;
		if (!Ctor) return null;
		try {
			this.audioContext = new Ctor({latencyHint: 'interactive'});
			this.lastAppliedSinkId = null;
			return this.audioContext;
		} catch (error) {
			logger.warn('Failed to create AudioContext', {error});
			return null;
		}
	}

	private async fetchAndDecode(url: string, hash: string): Promise<AudioBuffer | null> {
		const cached = this.bufferCache.get(hash);
		if (cached) {
			this.bufferCache.delete(hash);
			this.bufferCache.set(hash, cached);
			return cached;
		}
		const ctx = this.ensureContext();
		if (!ctx) return null;
		try {
			const response = await fetch(url, {cache: 'force-cache'});
			if (!response.ok) {
				logger.warn('Soundboard sound fetch failed', {url, status: response.status});
				return null;
			}
			const bytes = await response.arrayBuffer();
			const buffer = await ctx.decodeAudioData(bytes);
			this.bufferCache.set(hash, buffer);
			while (this.bufferCache.size > BUFFER_CACHE_LIMIT) {
				const firstKey = this.bufferCache.keys().next().value;
				if (!firstKey) break;
				this.bufferCache.delete(firstKey);
			}
			return buffer;
		} catch (error) {
			logger.warn('Soundboard sound decode failed', {url, error});
			return null;
		}
	}

	private getMasterVolumeMultiplier(): number {
		return Math.max(0, Math.min(MAX_MASTER_VOLUME_PERCENT, Sound.getMasterVolume())) / 100;
	}

	private applyOutputDevice(ctx: AudioContext): void {
		const deviceId = VoiceSettings.getOutputDeviceId();
		const sinkId = !deviceId || deviceId === 'default' ? '' : deviceId;
		if (sinkId === this.lastAppliedSinkId) return;
		if (sinkId === '' && this.lastAppliedSinkId === null) return;
		const sinkableContext = ctx as AudioContext & {setSinkId?: (sinkId: string) => Promise<void>};
		if (typeof sinkableContext.setSinkId !== 'function') return;
		const previousSinkId = this.lastAppliedSinkId;
		this.lastAppliedSinkId = sinkId;
		void sinkableContext.setSinkId(sinkId).catch((error) => {
			this.lastAppliedSinkId = previousSinkId;
			logger.debug('Failed to apply output device to soundboard context', {sinkId, error});
		});
	}

	private sourceKey(userId: string | null | undefined, hash: string): string {
		return `${userId ?? ''}:${hash}`;
	}

	private stopActiveSources(key: string): void {
		const sources = this.activeSources.get(key);
		if (!sources) return;
		for (const source of sources) {
			source.onended = null;
			try {
				source.stop();
			} catch {}
		}
		this.activeSources.delete(key);
	}

	stopForUser(userId: string): void {
		const prefix = `${userId}:`;
		for (const key of [...this.activeSources.keys()]) {
			if (key.startsWith(prefix)) this.stopActiveSources(key);
		}
	}

	stopAll(): void {
		for (const key of [...this.activeSources.keys()]) {
			this.stopActiveSources(key);
		}
	}

	async play(params: PlayParams): Promise<void> {
		const {hash, url} = params;
		const key = this.sourceKey(params.userId, hash);
		const soundVolume = Math.max(0, Math.min(SOUNDBOARD_MAX_VOLUME, params.volume ?? 1));
		if (getEffectiveAudioState().effectiveDeaf) return;
		if (StreamerMode.shouldDisableSounds) return;
		if (!Sound.getSoundEnabled()) return;
		const ctx = this.ensureContext();
		if (!ctx) return;
		this.applyOutputDevice(ctx);
		if (params.restartOnRepeat) {
			this.stopActiveSources(key);
		}
		const buffer = await this.fetchAndDecode(url, hash);
		if (!buffer) return;
		const outputVolumePct = VoiceSettings.getOutputVolume();
		// Chain: voice output volume × app sounds master × this member's soundboard
		// slider × the sound's own volume (which may exceed 1). The two soundboard
		// controls go through a perceptual curve so 50% sounds half as loud; the
		// upstream output/master volumes are applied as-is. Hard-capped so a stack
		// of boosts cannot blow out the output.
		const memberVolumePct =
			params.memberVolumeOverridePercent ?? Math.max(VoiceSettings.getSoundboardVolume(), params.minVolumePercent ?? 0);
		const soundboardGain = soundboardMultiplierToGain(memberVolumePct / 100);
		const soundGain = soundboardMultiplierToGain(soundVolume);
		const gainValue = Math.max(
			0,
			Math.min(MAX_GAIN, (outputVolumePct / 100) * this.getMasterVolumeMultiplier() * soundboardGain * soundGain),
		);
		try {
			const source = ctx.createBufferSource();
			source.buffer = buffer;
			const gain = ctx.createGain();
			gain.gain.value = gainValue;
			source.connect(gain).connect(ctx.destination);
			let sources = this.activeSources.get(key);
			if (!sources) {
				sources = new Set();
				this.activeSources.set(key, sources);
			}
			sources.add(source);
			source.onended = () => {
				const current = this.activeSources.get(key);
				if (!current) return;
				current.delete(source);
				if (current.size === 0) {
					this.activeSources.delete(key);
				}
			};
			source.start();
		} catch (error) {
			logger.warn('Failed to play soundboard sound', {hash, error});
		}
	}

	async fetchBuffer(url: string, hash: string): Promise<AudioBuffer | null> {
		return this.fetchAndDecode(url, hash);
	}
}

const instance = new SoundboardPlaybackEngine();

export default instance;
