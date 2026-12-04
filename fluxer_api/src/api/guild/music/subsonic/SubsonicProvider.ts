// SPDX-License-Identifier: AGPL-3.0-or-later

import {isMusicSubsonicSource} from '@fluxer/constants/src/MusicConstants';
import {Config} from '../../../Config';
import type {GuildMusicTrack} from '../../../models/GuildMusicTrack';
import {createMusicStreamToken} from './MusicStreamToken';

export function subsonicCoverUrl(coverArtId: string | null, guildId: {toString(): string}): string | null {
	if (!coverArtId) return null;
	const token = createMusicStreamToken(Config.mediaProxy.secretKey, 'cover', coverArtId, guildId.toString());
	return `${Config.endpoints.apiPublic}/music/cover/${token}`;
}

/** Cover art for a stored track; only Navidrome tracks have any (a song id works as a cover id). */
export function musicTrackCoverUrl(track: GuildMusicTrack): string | null {
	if (!isMusicSubsonicSource(track.source)) return null;
	return subsonicCoverUrl(track.sourceRef ?? track.hash, track.guildId);
}
