// SPDX-License-Identifier: AGPL-3.0-or-later

import {GuildAuditLogController} from '@app/api/guild/controllers/GuildAuditLogController';
import {GuildBaseController} from '@app/api/guild/controllers/GuildBaseController';
import {GuildChannelController} from '@app/api/guild/controllers/GuildChannelController';
import {GuildDiscoveryController} from '@app/api/guild/controllers/GuildDiscoveryController';
import {GuildEmojiController} from '@app/api/guild/controllers/GuildEmojiController';
import {GuildMemberController} from '@app/api/guild/controllers/GuildMemberController';
import {GuildMemberSearchController} from '@app/api/guild/controllers/GuildMemberSearchController';
import {GuildPollSettingsController} from '@app/api/guild/controllers/GuildPollSettingsController';
import {GuildRoleController} from '@app/api/guild/controllers/GuildRoleController';
import {GuildStickerController} from '@app/api/guild/controllers/GuildStickerController';
import {GuildVisitController} from '@app/api/guild/controllers/GuildVisitController';
import {GuildMusicController} from '@app/api/guild/music/GuildMusicController';
import {GuildMusicPlaybackController} from '@app/api/guild/music/GuildMusicPlaybackController';
import {GuildMusicSubsonicController} from '@app/api/guild/music/subsonic/GuildMusicSubsonicController';
import {GuildSoundboardController} from '@app/api/guild/soundboard/GuildSoundboardController';
import {GuildSoundboardPlayController} from '@app/api/guild/soundboard/GuildSoundboardPlayController';
import type {HonoApp} from '@app/api/types/HonoEnv';

export function GuildController(app: HonoApp) {
	GuildBaseController(app);
	GuildMemberController(app);
	GuildMemberSearchController(app);
	GuildRoleController(app);
	GuildChannelController(app);
	GuildEmojiController(app);
	GuildStickerController(app);
	GuildSoundboardController(app);
	GuildSoundboardPlayController(app);
	GuildMusicController(app);
	GuildMusicPlaybackController(app);
	GuildMusicSubsonicController(app);
	GuildPollSettingsController(app);
	GuildAuditLogController(app);
	GuildDiscoveryController(app);
	GuildVisitController(app);
}
