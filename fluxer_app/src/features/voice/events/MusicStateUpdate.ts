// SPDX-License-Identifier: AGPL-3.0-or-later

import type {GatewayHandlerContext} from '@app/features/gateway/events/EventRouter';
import MusicPlaybackEngine from '@app/features/voice/engine/MusicPlaybackEngine';
import type {MusicStateResponse} from '@fluxer/schema/src/domains/guild/GuildMusicSchemas';

MusicPlaybackEngine.initialize();

export function handleMusicStateUpdate(data: MusicStateResponse, _context: GatewayHandlerContext): void {
	MusicPlaybackEngine.applyState(data);
}
