// SPDX-License-Identifier: AGPL-3.0-or-later

import crypto from 'node:crypto';
import {Config} from '../../../Config';

/**
 * Navidrome logins are stored encrypted at rest. Subsonic authentication needs the real password (it sends
 * `md5(password + salt)`), so a one-way hash is not an option; the password is encrypted with AES-256-GCM under
 * a key derived from an instance secret, and decrypted only when a request to Navidrome is made. It is never
 * returned by the API.
 */

const KEY_DOMAIN = 'fluxer:music:navidrome-credentials:v1:';
const VERSION = 'v1';

function deriveKey(secret: string): Buffer {
	return crypto.createHash('sha256').update(`${KEY_DOMAIN}${secret}`).digest();
}

export function encryptNavidromePassword(
	plain: string,
	secret: string = Config.auth.connectionInitiationSecret,
): string {
	const iv = crypto.randomBytes(12);
	const cipher = crypto.createCipheriv('aes-256-gcm', deriveKey(secret), iv);
	const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
	const tag = cipher.getAuthTag();
	return [VERSION, iv.toString('base64url'), tag.toString('base64url'), encrypted.toString('base64url')].join('.');
}

export function decryptNavidromePassword(
	blob: string | null | undefined,
	secret: string = Config.auth.connectionInitiationSecret,
): string | null {
	if (!blob) return null;
	const [version, iv, tag, encrypted, ...rest] = blob.split('.');
	if (version !== VERSION || !iv || !tag || !encrypted || rest.length > 0) return null;
	try {
		const decipher = crypto.createDecipheriv('aes-256-gcm', deriveKey(secret), Buffer.from(iv, 'base64url'));
		decipher.setAuthTag(Buffer.from(tag, 'base64url'));
		return Buffer.concat([decipher.update(Buffer.from(encrypted, 'base64url')), decipher.final()]).toString('utf8');
	} catch {
		return null;
	}
}
