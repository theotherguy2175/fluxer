// SPDX-License-Identifier: AGPL-3.0-or-later

import crypto from 'node:crypto';

export type MusicStreamKind = 'stream' | 'cover';

interface TokenPayload {
	k: MusicStreamKind;
	id: string;
	g: string;
	exp: number;
}

export interface MusicStreamClaims {
	id: string;
	guildId: string;
}

const DEFAULT_TTL_MS = 6 * 60 * 60 * 1000;
// Keeps these signatures from ever being valid for anything else that is signed with the same secret.
const SIGNING_DOMAIN = 'fluxer:music-stream:v1:';

function sign(secret: string, body: string): string {
	return crypto.createHmac('sha256', secret).update(`${SIGNING_DOMAIN}${body}`).digest('base64url');
}

/**
 * Short-lived, signed capability for one Navidrome song or cover in one community. An `<audio>`
 * element cannot send an Authorization header, so the signed URL itself is the credential. It names a
 * single item and the guild it was issued for (the proxy re-checks that guild still has Navidrome on),
 * it expires, and it never contains the Navidrome URL or login.
 */
export function createMusicStreamToken(
	secret: string,
	kind: MusicStreamKind,
	id: string,
	guildId: string,
	now: number = Date.now(),
	ttlMs: number = DEFAULT_TTL_MS,
): string {
	const payload: TokenPayload = {k: kind, id, g: guildId, exp: now + ttlMs};
	const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
	return `${body}.${sign(secret, body)}`;
}

export function verifyMusicStreamToken(
	secret: string,
	token: string,
	expectedKind: MusicStreamKind,
	now: number = Date.now(),
): MusicStreamClaims | null {
	const [body, signature, ...rest] = token.split('.');
	if (!body || !signature || rest.length > 0) return null;
	const given = Buffer.from(signature);
	const wanted = Buffer.from(sign(secret, body));
	if (given.length !== wanted.length || !crypto.timingSafeEqual(given, wanted)) return null;
	try {
		const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as TokenPayload;
		if (payload.k !== expectedKind || typeof payload.id !== 'string' || typeof payload.exp !== 'number') return null;
		if (typeof payload.g !== 'string' || !/^\d+$/.test(payload.g)) return null;
		if (payload.exp <= now) return null;
		return {id: payload.id, guildId: payload.g};
	} catch {
		return null;
	}
}
