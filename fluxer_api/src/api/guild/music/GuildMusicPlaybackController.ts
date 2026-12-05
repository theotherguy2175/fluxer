// SPDX-License-Identifier: AGPL-3.0-or-later

import {ChannelIdParam} from '@fluxer/schema/src/domains/common/CommonParamSchemas';
import {
	MusicNextRequest,
	MusicPlayRequest,
	MusicSeekRequest,
	MusicStateResponse,
	MusicUpdateRequest,
} from '@fluxer/schema/src/domains/guild/GuildMusicSchemas';
import {createChannelID, createMusicPlaylistID, createMusicTrackID} from '../../BrandedTypes';
import {LoginRequired} from '../../middleware/AuthMiddleware';
import {RateLimitMiddleware} from '../../middleware/RateLimitMiddleware';
import {OpenAPI} from '../../middleware/ResponseTypeMiddleware';
import {RateLimitConfigs} from '../../RateLimitConfig';
import type {HonoApp} from '../../types/HonoEnv';
import {Validator} from '../../Validator';

function openApi(operationId: string, summary: string, description: string, requestSchema?: typeof MusicPlayRequest) {
	return OpenAPI({
		operationId,
		summary,
		description,
		...(requestSchema ? {requestSchema} : {}),
		responseSchema: MusicStateResponse,
		statusCode: 200,
		security: ['botToken', 'bearerToken', 'sessionToken'],
		tags: ['Voice'],
	});
}

export function GuildMusicPlaybackController(app: HonoApp) {
	app.get(
		'/voice/channels/:channel_id/music',
		RateLimitMiddleware(RateLimitConfigs.VOICE_MUSIC_STATE),
		LoginRequired,
		Validator('param', ChannelIdParam),
		openApi(
			'get_voice_channel_music',
			'Get the music playback state of a voice channel',
			'Returns the current queue and playback position, with the server clock so clients can synchronise. The caller must be in the voice channel.',
		),
		async (ctx) => {
			const userId = ctx.get('user').id;
			const channelId = createChannelID(ctx.req.valid('param').channel_id);
			return ctx.json(await ctx.get('guildMusicSessionService').getState(userId, channelId), 200);
		},
	);
	app.post(
		'/voice/channels/:channel_id/music/play',
		RateLimitMiddleware(RateLimitConfigs.VOICE_MUSIC_COMMAND),
		LoginRequired,
		Validator('param', ChannelIdParam),
		Validator('json', MusicPlayRequest),
		openApi(
			'play_voice_channel_music',
			'Start playing music in a voice channel',
			'Replaces the queue with a playlist or an explicit list of tracks and starts playback from the beginning. Dispatches MUSIC_STATE_UPDATE to everyone in the channel.',
			MusicPlayRequest,
		),
		async (ctx) => {
			const userId = ctx.get('user').id;
			const channelId = createChannelID(ctx.req.valid('param').channel_id);
			const body = ctx.req.valid('json');
			const state = await ctx.get('guildMusicSessionService').play({
				userId,
				channelId,
				playlistId: body.playlist_id != null ? createMusicPlaylistID(body.playlist_id) : undefined,
				trackIds: body.track_ids?.map((id) => createMusicTrackID(id)),
				sources: body.sources,
				startIndex: body.start_index,
				shuffle: body.shuffle,
				repeat: body.repeat,
			});
			return ctx.json(state, 200);
		},
	);
	app.post(
		'/voice/channels/:channel_id/music/pause',
		RateLimitMiddleware(RateLimitConfigs.VOICE_MUSIC_COMMAND),
		LoginRequired,
		Validator('param', ChannelIdParam),
		openApi(
			'pause_voice_channel_music',
			'Pause music in a voice channel',
			"Applies the pause command to the channel's music session and dispatches MUSIC_STATE_UPDATE.",
		),
		async (ctx) => {
			const userId = ctx.get('user').id;
			const channelId = createChannelID(ctx.req.valid('param').channel_id);
			const state = await ctx.get('guildMusicSessionService').pause(userId, channelId);
			return ctx.json(state, 200);
		},
	);
	app.post(
		'/voice/channels/:channel_id/music/resume',
		RateLimitMiddleware(RateLimitConfigs.VOICE_MUSIC_COMMAND),
		LoginRequired,
		Validator('param', ChannelIdParam),
		openApi(
			'resume_voice_channel_music',
			'Resume music in a voice channel',
			"Applies the resume command to the channel's music session and dispatches MUSIC_STATE_UPDATE.",
		),
		async (ctx) => {
			const userId = ctx.get('user').id;
			const channelId = createChannelID(ctx.req.valid('param').channel_id);
			const state = await ctx.get('guildMusicSessionService').resume(userId, channelId);
			return ctx.json(state, 200);
		},
	);
	app.post(
		'/voice/channels/:channel_id/music/stop',
		RateLimitMiddleware(RateLimitConfigs.VOICE_MUSIC_COMMAND),
		LoginRequired,
		Validator('param', ChannelIdParam),
		openApi(
			'stop_voice_channel_music',
			'Stop music in a voice channel',
			"Applies the stop command to the channel's music session and dispatches MUSIC_STATE_UPDATE.",
		),
		async (ctx) => {
			const userId = ctx.get('user').id;
			const channelId = createChannelID(ctx.req.valid('param').channel_id);
			const state = await ctx.get('guildMusicSessionService').stop(userId, channelId);
			return ctx.json(state, 200);
		},
	);
	app.post(
		'/voice/channels/:channel_id/music/previous',
		RateLimitMiddleware(RateLimitConfigs.VOICE_MUSIC_COMMAND),
		LoginRequired,
		Validator('param', ChannelIdParam),
		openApi(
			'previous_voice_channel_music',
			'Previous music in a voice channel',
			"Applies the previous command to the channel's music session and dispatches MUSIC_STATE_UPDATE.",
		),
		async (ctx) => {
			const userId = ctx.get('user').id;
			const channelId = createChannelID(ctx.req.valid('param').channel_id);
			const state = await ctx.get('guildMusicSessionService').previous(userId, channelId);
			return ctx.json(state, 200);
		},
	);
	app.post(
		'/voice/channels/:channel_id/music/next',
		RateLimitMiddleware(RateLimitConfigs.VOICE_MUSIC_COMMAND),
		LoginRequired,
		Validator('param', ChannelIdParam),
		Validator('json', MusicNextRequest),
		openApi(
			'next_voice_channel_music',
			'Skip to the next music track',
			'Skips to the next track. When expected_track_id is provided the request is a track-ended report: it only advances if that track is still current and has actually finished, so many clients can report the same end without skipping several tracks.',
		),
		async (ctx) => {
			const userId = ctx.get('user').id;
			const channelId = createChannelID(ctx.req.valid('param').channel_id);
			const {expected_track_id} = ctx.req.valid('json');
			const state = await ctx
				.get('guildMusicSessionService')
				.next(userId, channelId, expected_track_id != null ? createMusicTrackID(expected_track_id) : undefined);
			return ctx.json(state, 200);
		},
	);
	app.post(
		'/voice/channels/:channel_id/music/seek',
		RateLimitMiddleware(RateLimitConfigs.VOICE_MUSIC_COMMAND),
		LoginRequired,
		Validator('param', ChannelIdParam),
		Validator('json', MusicSeekRequest),
		openApi('seek_voice_channel_music', 'Seek within the current music track', 'Moves playback to the given position.'),
		async (ctx) => {
			const userId = ctx.get('user').id;
			const channelId = createChannelID(ctx.req.valid('param').channel_id);
			const state = await ctx
				.get('guildMusicSessionService')
				.seek(userId, channelId, ctx.req.valid('json').position_ms);
			return ctx.json(state, 200);
		},
	);
	app.patch(
		'/voice/channels/:channel_id/music',
		RateLimitMiddleware(RateLimitConfigs.VOICE_MUSIC_COMMAND),
		LoginRequired,
		Validator('param', ChannelIdParam),
		Validator('json', MusicUpdateRequest),
		openApi(
			'update_voice_channel_music',
			'Change repeat or shuffle',
			'Updates the repeat mode and/or shuffle of the session.',
		),
		async (ctx) => {
			const userId = ctx.get('user').id;
			const channelId = createChannelID(ctx.req.valid('param').channel_id);
			const state = await ctx.get('guildMusicSessionService').update(userId, channelId, ctx.req.valid('json'));
			return ctx.json(state, 200);
		},
	);
}
