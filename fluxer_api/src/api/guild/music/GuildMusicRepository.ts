// SPDX-License-Identifier: AGPL-3.0-or-later

import type {GuildID, MusicPlaylistID, MusicTrackID, UserID} from '../../BrandedTypes';
import {createMusicTrackID} from '../../BrandedTypes';
import {deleteOneOrMany, fetchMany, fetchOne, upsertOne} from '../../database/CassandraQueryExecution';
import type {
	GuildMusicPlaylistRow,
	GuildMusicSettingsRow,
	GuildMusicTrackRow,
	UserGuildMusicSourcesRow,
	UserMusicPreferencesRow,
} from '../../database/types/GuildTypes';
import {GuildMusicTrack} from '../../models/GuildMusicTrack';
import {
	GuildMusicPlaylists,
	GuildMusicSettings,
	GuildMusicTracks,
	UserGuildMusicSources,
	UserMusicPreferences,
} from '../../Tables';

const LIST_TRACKS_CQL = GuildMusicTracks.selectCql({
	where: GuildMusicTracks.where.eq('guild_id'),
});
const FETCH_TRACK_CQL = GuildMusicTracks.selectCql({
	where: [GuildMusicTracks.where.eq('guild_id'), GuildMusicTracks.where.eq('track_id')],
	limit: 1,
});
const LIST_PLAYLISTS_CQL = GuildMusicPlaylists.selectCql({
	where: GuildMusicPlaylists.where.eq('guild_id'),
});
const FETCH_PLAYLIST_CQL = GuildMusicPlaylists.selectCql({
	where: [GuildMusicPlaylists.where.eq('guild_id'), GuildMusicPlaylists.where.eq('playlist_id')],
	limit: 1,
});

const FETCH_SETTINGS_CQL = GuildMusicSettings.selectCql({
	where: GuildMusicSettings.where.eq('guild_id'),
	limit: 1,
});

const FETCH_USER_SOURCES_CQL = UserGuildMusicSources.selectCql({
	where: [UserGuildMusicSources.where.eq('user_id'), UserGuildMusicSources.where.eq('guild_id')],
	limit: 1,
});

const FETCH_USER_PREFERENCES_CQL = UserMusicPreferences.selectCql({
	where: UserMusicPreferences.where.eq('user_id'),
	limit: 1,
});

export interface GuildMusicPlaylist {
	guildId: GuildID;
	playlistId: MusicPlaylistID;
	name: string;
	trackIds: Array<MusicTrackID>;
	creatorId: UserID;
	createdAt: Date;
	version: number;
}

function parseTrackIds(raw: string): Array<MusicTrackID> {
	try {
		const parsed: unknown = JSON.parse(raw);
		if (!Array.isArray(parsed)) return [];
		const ids: Array<MusicTrackID> = [];
		for (const entry of parsed) {
			if (typeof entry !== 'string' || !/^\d+$/.test(entry)) continue;
			ids.push(createMusicTrackID(BigInt(entry)));
		}
		return ids;
	} catch {
		return [];
	}
}

function playlistFromRow(row: GuildMusicPlaylistRow): GuildMusicPlaylist {
	return {
		guildId: row.guild_id,
		playlistId: row.playlist_id,
		name: row.name,
		trackIds: parseTrackIds(row.track_ids),
		creatorId: row.creator_id,
		createdAt: row.created_at,
		version: row.version,
	};
}

export function playlistToRow(playlist: GuildMusicPlaylist): GuildMusicPlaylistRow {
	return {
		guild_id: playlist.guildId,
		playlist_id: playlist.playlistId,
		name: playlist.name,
		track_ids: JSON.stringify(playlist.trackIds.map((id) => id.toString())),
		creator_id: playlist.creatorId,
		created_at: playlist.createdAt,
		version: playlist.version,
	};
}

export class GuildMusicRepository {
	async listTracks(guildId: GuildID): Promise<Array<GuildMusicTrack>> {
		const rows = await fetchMany<GuildMusicTrackRow>(LIST_TRACKS_CQL, {guild_id: guildId});
		return rows.map((row) => new GuildMusicTrack(row));
	}

	async getTrack(guildId: GuildID, trackId: MusicTrackID): Promise<GuildMusicTrack | null> {
		const row = await fetchOne<GuildMusicTrackRow>(FETCH_TRACK_CQL, {guild_id: guildId, track_id: trackId});
		return row ? new GuildMusicTrack(row) : null;
	}

	async upsertTrack(track: GuildMusicTrack): Promise<GuildMusicTrack> {
		await upsertOne(GuildMusicTracks.upsertAll(track.toRow()));
		return track;
	}

	async deleteTrack(guildId: GuildID, trackId: MusicTrackID): Promise<void> {
		await deleteOneOrMany(GuildMusicTracks.deleteByPk({guild_id: guildId, track_id: trackId}));
	}

	async listPlaylists(guildId: GuildID): Promise<Array<GuildMusicPlaylist>> {
		const rows = await fetchMany<GuildMusicPlaylistRow>(LIST_PLAYLISTS_CQL, {guild_id: guildId});
		return rows.map(playlistFromRow);
	}

	async getPlaylist(guildId: GuildID, playlistId: MusicPlaylistID): Promise<GuildMusicPlaylist | null> {
		const row = await fetchOne<GuildMusicPlaylistRow>(FETCH_PLAYLIST_CQL, {
			guild_id: guildId,
			playlist_id: playlistId,
		});
		return row ? playlistFromRow(row) : null;
	}

	async upsertPlaylist(playlist: GuildMusicPlaylist): Promise<GuildMusicPlaylist> {
		await upsertOne(GuildMusicPlaylists.upsertAll(playlistToRow(playlist)));
		return playlist;
	}

	async deletePlaylist(guildId: GuildID, playlistId: MusicPlaylistID): Promise<void> {
		await deleteOneOrMany(GuildMusicPlaylists.deleteByPk({guild_id: guildId, playlist_id: playlistId}));
	}

	async getSettings(guildId: GuildID): Promise<GuildMusicSettingsRow | null> {
		return fetchOne<GuildMusicSettingsRow>(FETCH_SETTINGS_CQL, {guild_id: guildId});
	}

	async getUserSources(userId: UserID, guildId: GuildID): Promise<Array<string> | null> {
		const row = await fetchOne<UserGuildMusicSourcesRow>(FETCH_USER_SOURCES_CQL, {user_id: userId, guild_id: guildId});
		if (!row) return null;
		try {
			const parsed: unknown = JSON.parse(row.source_keys);
			return Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === 'string') : [];
		} catch {
			return [];
		}
	}

	async getUserPreferences(userId: UserID): Promise<UserMusicPreferencesRow | null> {
		return fetchOne<UserMusicPreferencesRow>(FETCH_USER_PREFERENCES_CQL, {user_id: userId});
	}

	async setUserPreferences(row: UserMusicPreferencesRow): Promise<void> {
		await upsertOne(UserMusicPreferences.upsertAll(row));
	}

	async setUserSources(userId: UserID, guildId: GuildID, keys: ReadonlyArray<string>): Promise<void> {
		await upsertOne(
			UserGuildMusicSources.upsertAll({
				user_id: userId,
				guild_id: guildId,
				source_keys: JSON.stringify(keys),
				version: 1,
			}),
		);
	}

	async upsertSettings(settings: GuildMusicSettingsRow): Promise<GuildMusicSettingsRow> {
		await upsertOne(GuildMusicSettings.upsertAll(settings));
		return settings;
	}
}
