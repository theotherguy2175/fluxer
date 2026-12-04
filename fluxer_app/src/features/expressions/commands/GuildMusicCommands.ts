// SPDX-License-Identifier: AGPL-3.0-or-later

import {Endpoints} from '@app/features/app/constants/Endpoints';
import RuntimeConfig from '@app/features/app/state/RuntimeConfig';
import Guilds from '@app/features/guild/state/Guilds';
import {http} from '@app/features/platform/transport/RestTransport';
import {Logger} from '@app/features/platform/utils/AppLogger';
import {resolveLimit} from '@fluxer/limits/src/LimitResolver';
import type {
	GuildMusicLibraryResponse,
	GuildMusicPlaylistResponse,
	GuildMusicTrackResponse,
	MusicStateResponse,
} from '@fluxer/schema/src/domains/guild/GuildMusicSchemas';

const logger = new Logger('GuildMusic');

export function isMusicEnabled(guildId: string): boolean {
	const guild = Guilds.getGuild(guildId);
	const resolved = resolveLimit(
		RuntimeConfig.limits,
		{traits: new Set(), guildFeatures: new Set(guild?.features ?? [])},
		'feature_guild_music',
		{evaluationContext: 'guild'},
	);
	return !Number.isFinite(resolved) || resolved !== 0;
}

export async function list(guildId: string): Promise<GuildMusicLibraryResponse> {
	try {
		const response = await http.get<GuildMusicLibraryResponse>(Endpoints.GUILD_MUSIC(guildId));
		return response.body;
	} catch (error) {
		logger.error(`Failed to list music for guild ${guildId}:`, error);
		throw error;
	}
}

export async function uploadTrack(
	guildId: string,
	data: {name: string; artist?: string | null; audio: string},
): Promise<GuildMusicTrackResponse> {
	try {
		const response = await http.post<GuildMusicTrackResponse>(Endpoints.GUILD_MUSIC_TRACKS(guildId), {
			body: {name: data.name, artist: data.artist ?? null, audio: data.audio},
		});
		return response.body;
	} catch (error) {
		logger.error(`Failed to upload music track for guild ${guildId}:`, error);
		throw error;
	}
}

export async function removeTrack(guildId: string, trackId: string): Promise<void> {
	try {
		await http.delete(Endpoints.GUILD_MUSIC_TRACK(guildId, trackId));
	} catch (error) {
		logger.error(`Failed to delete music track ${trackId} for guild ${guildId}:`, error);
		throw error;
	}
}

export async function createPlaylist(
	guildId: string,
	data: {name: string; trackIds: ReadonlyArray<string>},
): Promise<GuildMusicPlaylistResponse> {
	try {
		const response = await http.post<GuildMusicPlaylistResponse>(Endpoints.GUILD_MUSIC_PLAYLISTS(guildId), {
			body: {name: data.name, track_ids: data.trackIds},
		});
		return response.body;
	} catch (error) {
		logger.error(`Failed to create music playlist for guild ${guildId}:`, error);
		throw error;
	}
}

export async function removePlaylist(guildId: string, playlistId: string): Promise<void> {
	try {
		await http.delete(Endpoints.GUILD_MUSIC_PLAYLIST(guildId, playlistId));
	} catch (error) {
		logger.error(`Failed to delete music playlist ${playlistId} for guild ${guildId}:`, error);
		throw error;
	}
}

export async function getState(channelId: string): Promise<MusicStateResponse> {
	const response = await http.get<MusicStateResponse>(Endpoints.VOICE_CHANNEL_MUSIC(channelId));
	return response.body;
}

export interface PlayOptions {
	playlistId?: string;
	trackIds?: ReadonlyArray<string>;
	startIndex?: number;
	shuffle?: boolean;
	repeat?: 'off' | 'all' | 'one';
}

export async function play(channelId: string, options: PlayOptions): Promise<MusicStateResponse> {
	const response = await http.post<MusicStateResponse>(`${Endpoints.VOICE_CHANNEL_MUSIC(channelId)}/play`, {
		body: {
			playlist_id: options.playlistId,
			track_ids: options.trackIds,
			start_index: options.startIndex,
			shuffle: options.shuffle,
			repeat: options.repeat,
		},
	});
	return response.body;
}

export type MusicTransportAction = 'pause' | 'resume' | 'stop' | 'previous';

export async function transport(channelId: string, action: MusicTransportAction): Promise<MusicStateResponse> {
	const response = await http.post<MusicStateResponse>(`${Endpoints.VOICE_CHANNEL_MUSIC(channelId)}/${action}`, {});
	return response.body;
}

export async function next(channelId: string, expectedTrackId?: string): Promise<MusicStateResponse> {
	const response = await http.post<MusicStateResponse>(`${Endpoints.VOICE_CHANNEL_MUSIC(channelId)}/next`, {
		body: expectedTrackId ? {expected_track_id: expectedTrackId} : {},
	});
	return response.body;
}

export async function seek(channelId: string, positionMs: number): Promise<MusicStateResponse> {
	const response = await http.post<MusicStateResponse>(`${Endpoints.VOICE_CHANNEL_MUSIC(channelId)}/seek`, {
		body: {position_ms: Math.max(0, Math.round(positionMs))},
	});
	return response.body;
}

export async function updateModes(
	channelId: string,
	patch: {repeat?: 'off' | 'all' | 'one'; shuffle?: boolean},
): Promise<MusicStateResponse> {
	const response = await http.patch<MusicStateResponse>(Endpoints.VOICE_CHANNEL_MUSIC(channelId), {body: patch});
	return response.body;
}
