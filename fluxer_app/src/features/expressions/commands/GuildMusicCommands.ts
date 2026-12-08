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
	GuildMusicSettingsResponse,
	GuildMusicSettingsUpdateRequest,
	GuildMusicSourcePreferencesRequest,
	GuildMusicSourcePreferencesResponse,
	GuildMusicTrackResponse,
	MusicStateResponse,
	NavidromeTestResponse,
	SubsonicAddTracksResponse,
	SubsonicAlbumDetailResponse,
	SubsonicAlbumListResponse,
	SubsonicPlaylistListResponse,
	SubsonicSearchResponse,
	SubsonicStatusResponse,
	UserMusicPreferencesRequest,
	UserMusicPreferencesResponse,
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

export async function navidromeStatus(guildId: string): Promise<SubsonicStatusResponse> {
	try {
		const response = await http.get<SubsonicStatusResponse>(Endpoints.GUILD_MUSIC_NAVIDROME(guildId));
		return response.body;
	} catch (error) {
		logger.debug(`Could not check Navidrome availability for guild ${guildId}:`, error);
		return {enabled: false, add_permission: 'manage_guild'};
	}
}

export async function getSourcePreferences(guildId: string): Promise<Array<string> | null> {
	try {
		const response = await http.get<GuildMusicSourcePreferencesResponse>(Endpoints.GUILD_MUSIC_SOURCES(guildId));
		return response.body.source_keys;
	} catch (error) {
		logger.debug(`Could not load saved music sources for guild ${guildId}:`, error);
		return null;
	}
}

export async function saveSourcePreferences(guildId: string, sourceKeys: ReadonlyArray<string>): Promise<void> {
	try {
		const body: GuildMusicSourcePreferencesRequest = {source_keys: [...sourceKeys]};
		await http.put(Endpoints.GUILD_MUSIC_SOURCES(guildId), {body});
	} catch (error) {
		logger.debug(`Could not save music sources for guild ${guildId}:`, error);
	}
}

export async function getMusicPreferences(): Promise<UserMusicPreferencesResponse | null> {
	try {
		const response = await http.get<UserMusicPreferencesResponse>(Endpoints.USER_MUSIC_PREFERENCES);
		return response.body;
	} catch (error) {
		logger.debug('Could not load saved music volume:', error);
		return null;
	}
}

export async function saveMusicPreferences(body: UserMusicPreferencesRequest): Promise<void> {
	try {
		await http.put(Endpoints.USER_MUSIC_PREFERENCES, {body});
	} catch (error) {
		logger.debug('Could not save music volume:', error);
	}
}

export async function getSettings(guildId: string): Promise<GuildMusicSettingsResponse> {
	const response = await http.get<GuildMusicSettingsResponse>(Endpoints.GUILD_MUSIC_SETTINGS(guildId));
	return response.body;
}

export async function testNavidrome(
	guildId: string,
	body: {url: string; username: string; password?: string | null},
): Promise<NavidromeTestResponse> {
	const response = await http.post<NavidromeTestResponse>(`${Endpoints.GUILD_MUSIC_SETTINGS(guildId)}/navidrome/test`, {
		body,
	});
	return response.body;
}

export async function updateSettings(
	guildId: string,
	patch: GuildMusicSettingsUpdateRequest,
): Promise<GuildMusicSettingsResponse> {
	const response = await http.patch<GuildMusicSettingsResponse>(Endpoints.GUILD_MUSIC_SETTINGS(guildId), {body: patch});
	return response.body;
}

export async function navidromePlaylists(guildId: string): Promise<SubsonicPlaylistListResponse> {
	const response = await http.get<SubsonicPlaylistListResponse>(
		`${Endpoints.GUILD_MUSIC_NAVIDROME(guildId)}/playlists`,
	);
	return response.body;
}

export async function navidromeSearch(guildId: string, query: string): Promise<SubsonicSearchResponse> {
	const response = await http.get<SubsonicSearchResponse>(`${Endpoints.GUILD_MUSIC_NAVIDROME(guildId)}/search`, {
		query: {q: query},
	});
	return response.body;
}

export async function navidromeAlbums(guildId: string, offset: number): Promise<SubsonicAlbumListResponse> {
	const response = await http.get<SubsonicAlbumListResponse>(`${Endpoints.GUILD_MUSIC_NAVIDROME(guildId)}/albums`, {
		query: {offset, size: 30},
	});
	return response.body;
}

export async function navidromeAlbum(guildId: string, albumId: string): Promise<SubsonicAlbumDetailResponse> {
	const response = await http.get<SubsonicAlbumDetailResponse>(
		`${Endpoints.GUILD_MUSIC_NAVIDROME(guildId)}/albums/${encodeURIComponent(albumId)}`,
	);
	return response.body;
}

export async function navidromeAddTracks(
	guildId: string,
	songIds: ReadonlyArray<string>,
): Promise<SubsonicAddTracksResponse> {
	try {
		const response = await http.post<SubsonicAddTracksResponse>(Endpoints.GUILD_MUSIC_NAVIDROME_TRACKS(guildId), {
			body: {song_ids: songIds},
		});
		return response.body;
	} catch (error) {
		logger.error(`Failed to add Navidrome songs for guild ${guildId}:`, error);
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
	sources?: ReadonlyArray<{type: string; id?: string}>;
	startIndex?: number;
	shuffle?: boolean;
	repeat?: 'off' | 'all' | 'one';
}

export async function play(channelId: string, options: PlayOptions): Promise<MusicStateResponse> {
	const response = await http.post<MusicStateResponse>(`${Endpoints.VOICE_CHANNEL_MUSIC(channelId)}/play`, {
		body: {
			playlist_id: options.playlistId,
			track_ids: options.trackIds,
			sources: options.sources,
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
