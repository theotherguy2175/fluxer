// SPDX-License-Identifier: AGPL-3.0-or-later

import type {GuildID, MusicTrackID, UserID} from '../BrandedTypes';
import type {GuildMusicTrackRow} from '../database/types/GuildTypes';

export class GuildMusicTrack {
	readonly guildId: GuildID;
	readonly trackId: MusicTrackID;
	readonly name: string;
	readonly artist: string | null;
	readonly creatorId: UserID;
	readonly hash: string;
	readonly extension: string;
	readonly contentType: string;
	readonly durationMs: number;
	readonly sizeBytes: number;
	readonly source: string;
	readonly sourceRef: string | null;
	readonly createdAt: Date;
	readonly version: number;

	constructor(row: GuildMusicTrackRow) {
		this.guildId = row.guild_id;
		this.trackId = row.track_id;
		this.name = row.name;
		this.artist = row.artist ?? null;
		this.creatorId = row.creator_id;
		this.hash = row.hash;
		this.extension = row.extension;
		this.contentType = row.content_type;
		this.durationMs = row.duration_ms;
		this.sizeBytes = row.size_bytes;
		this.source = row.source;
		this.sourceRef = row.source_ref ?? null;
		this.createdAt = row.created_at;
		this.version = row.version;
	}

	toRow(): GuildMusicTrackRow {
		return {
			guild_id: this.guildId,
			track_id: this.trackId,
			name: this.name,
			artist: this.artist,
			creator_id: this.creatorId,
			hash: this.hash,
			extension: this.extension,
			content_type: this.contentType,
			duration_ms: this.durationMs,
			size_bytes: this.sizeBytes,
			source: this.source,
			source_ref: this.sourceRef,
			created_at: this.createdAt,
			version: this.version,
		};
	}
}
