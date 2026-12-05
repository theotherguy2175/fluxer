// SPDX-License-Identifier: AGPL-3.0-or-later

import type {GatewayHandlerContext} from '@app/features/gateway/events/EventRouter';
import MusicSession from '@app/features/voice/state/MusicSession';

interface MusicLibraryUpdatePayload {
	guild_id: string;
}

export function handleMusicLibraryUpdate(data: MusicLibraryUpdatePayload, _context: GatewayHandlerContext): void {
	MusicSession.bumpLibrary(data.guild_id);
}
