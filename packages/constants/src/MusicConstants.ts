// SPDX-License-Identifier: AGPL-3.0-or-later

export const MUSIC_TRACK_PATH_PREFIX = 'music-tracks';
export const MUSIC_SOURCE_UPLOAD = 'upload';
export const MUSIC_SOURCE_SUBSONIC = 'subsonic';
// A Navidrome song that was materialised only so it could be queued ("play this Navidrome playlist").
// It never shows in the community library and does not count against the library limit.
export const MUSIC_SOURCE_SUBSONIC_STREAM = 'subsonic_stream';

export function isMusicSubsonicSource(source: string): boolean {
	return source === MUSIC_SOURCE_SUBSONIC || source === MUSIC_SOURCE_SUBSONIC_STREAM;
}

// What a play request can draw its queue from.
export const MUSIC_SOURCE_TYPES = ['library', 'playlist', 'navidrome_library', 'navidrome_playlist'] as const;
export type MusicSourceType = (typeof MUSIC_SOURCE_TYPES)[number];
// "Play the whole Navidrome library" queues a random sample, not every song.
export const MUSIC_NAVIDROME_RANDOM_SAMPLE = 100;
// 30 MB: about 12 minutes of 320 kbps MP3, or ~3 minutes of 16-bit stereo WAV.
// Uploads travel base64 in JSON like soundboard clips and avatars.
export const MUSIC_MAX_BYTES = 30 * 1024 * 1024;
export const MUSIC_MIN_DURATION_MS = 1000;
export const MUSIC_DEFAULT_MAX_DURATION_MS = 20 * 60 * 1000;
export const MUSIC_DEFAULT_MAX_TRACKS = 200;
export const MUSIC_MAX_PLAYLISTS = 50;
export const MUSIC_MAX_PLAYLIST_TRACKS = 500;
export const MUSIC_MAX_QUEUE_LENGTH = 500;
export const MUSIC_NAME_MAX_LENGTH = 100;
export const MUSIC_ARTIST_MAX_LENGTH = 100;
export const MUSIC_PLAYLIST_NAME_MAX_LENGTH = 64;

export const MUSIC_SESSION_TTL_SECONDS = 12 * 60 * 60;
export const MUSIC_DEFAULT_VOLUME_PERCENT = 10;
export const MUSIC_DEFAULT_MAX_COMMANDS_PER_SECOND = 5;

export type MusicTrackExtension = 'mp3' | 'ogg' | 'm4a' | 'wav' | 'flac';

export const MUSIC_TRACK_EXTENSIONS: ReadonlyArray<MusicTrackExtension> = Object.freeze([
	'mp3',
	'ogg',
	'm4a',
	'wav',
	'flac',
]);

export const MUSIC_TRACK_EXT_TO_MIME: Readonly<Record<MusicTrackExtension, string>> = Object.freeze({
	mp3: 'audio/mpeg',
	ogg: 'audio/ogg',
	m4a: 'audio/mp4',
	wav: 'audio/wav',
	flac: 'audio/flac',
});

const MUSIC_TRACK_MIME_TO_EXT: Readonly<Record<string, MusicTrackExtension>> = Object.freeze({
	'audio/mpeg': 'mp3',
	'audio/mp3': 'mp3',
	'audio/ogg': 'ogg',
	'audio/opus': 'ogg',
	'audio/mp4': 'm4a',
	'audio/x-m4a': 'm4a',
	'audio/aac': 'm4a',
	'audio/wav': 'wav',
	'audio/wave': 'wav',
	'audio/x-wav': 'wav',
	'audio/flac': 'flac',
	'audio/x-flac': 'flac',
});

function isMusicTrackExtension(value: string): value is MusicTrackExtension {
	return MUSIC_TRACK_EXTENSIONS.includes(value as MusicTrackExtension);
}

export function musicTrackExtensionFromMime(contentType: string | null | undefined): MusicTrackExtension | null {
	if (!contentType) return null;
	const normalized = contentType.toLowerCase().split(';', 1)[0]?.trim() ?? '';
	return MUSIC_TRACK_MIME_TO_EXT[normalized] ?? null;
}

export function musicTrackExtensionFromFormat(format: string | null | undefined): MusicTrackExtension | null {
	if (!format) return null;
	const parts = format
		.toLowerCase()
		.split(',')
		.map((part) => part.trim())
		.filter((part) => part.length > 0);
	for (const normalized of parts.length > 0 ? parts : [format.toLowerCase().trim()]) {
		if (isMusicTrackExtension(normalized)) return normalized;
		if (normalized === 'mpeg' || normalized === 'mp2' || normalized === 'mp1') return 'mp3';
		if (normalized === 'oga' || normalized === 'opus') return 'ogg';
		if (
			normalized === 'mp4' ||
			normalized === 'aac' ||
			normalized === 'mov' ||
			normalized === '3gp' ||
			normalized === '3g2'
		) {
			return 'm4a';
		}
		if (normalized === 'wave' || normalized === 'pcm_s16le' || normalized === 'pcm') return 'wav';
	}
	return null;
}

export type MusicPlaybackStatus = 'playing' | 'paused' | 'stopped';
export type MusicRepeatMode = 'off' | 'all' | 'one';

export const MUSIC_REPEAT_MODES: ReadonlyArray<MusicRepeatMode> = Object.freeze(['off', 'all', 'one']);

// Who may add songs from the connected Navidrome server into a community's library.
export const MUSIC_NAVIDROME_ADD_PERMISSIONS = ['manage_guild', 'manage_expressions', 'create_expressions'] as const;
export type MusicNavidromeAddPermission = (typeof MUSIC_NAVIDROME_ADD_PERMISSIONS)[number];
export const MUSIC_NAVIDROME_DEFAULT_ADD_PERMISSION: MusicNavidromeAddPermission = 'manage_guild';

export function normalizeNavidromeAddPermission(value: string | null | undefined): MusicNavidromeAddPermission {
	return (MUSIC_NAVIDROME_ADD_PERMISSIONS as ReadonlyArray<string>).includes(value ?? '')
		? (value as MusicNavidromeAddPermission)
		: MUSIC_NAVIDROME_DEFAULT_ADD_PERMISSION;
}
