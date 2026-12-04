// SPDX-License-Identifier: AGPL-3.0-or-later

import {isMusicSubsonicSource} from '@fluxer/constants/src/MusicConstants';
import {FeatureTemporarilyDisabledError} from '@fluxer/errors/src/domains/core/FeatureTemporarilyDisabledError';
import type {GuildID} from '../../../BrandedTypes';
import {Config} from '../../../Config';
import type {GuildMusicTrack} from '../../../models/GuildMusicTrack';
import {createMusicStreamToken} from './MusicStreamToken';
import {loadSubsonicConfig, SubsonicClient} from './SubsonicClient';

let cachedClient: SubsonicClient | null | undefined;

/** The instance's Navidrome connection, or null when FLUXER_NAVIDROME_* is not configured. */
export function getSubsonicClient(): SubsonicClient | null {
	if (cachedClient !== undefined) return cachedClient;
	const config = loadSubsonicConfig();
	cachedClient = config ? new SubsonicClient(config) : null;
	return cachedClient;
}

/** Forgets the cached client so the next lookup re-reads the environment. For tests. */
export function resetSubsonicClientCache(): void {
	cachedClient = undefined;
}

/** Whether Navidrome can be used from this guild (configured and the guild is allowed). */
export function isSubsonicAvailableFor(guildId: GuildID): boolean {
	return getSubsonicClient()?.isGuildAllowed(guildId.toString()) ?? false;
}

export function requireSubsonicClient(guildId: GuildID): SubsonicClient {
	const client = getSubsonicClient();
	if (!client || !client.isGuildAllowed(guildId.toString())) {
		throw new FeatureTemporarilyDisabledError();
	}
	return client;
}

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
