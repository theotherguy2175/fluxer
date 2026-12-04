// SPDX-License-Identifier: AGPL-3.0-or-later

import {createPublicInternetRequestUrlPolicy} from '@pkgs/http_client/src/PublicInternetRequestUrlPolicy';

/**
 * Where a community's Navidrome server may be.
 *
 * Community owners type the server address themselves, so it is untrusted input. By default the address must
 * resolve to a public internet address (the same policy used for unfurls and SSO discovery), and that is enforced
 * again when each connection is opened, so a hostname that later resolves somewhere internal is still refused.
 * A self-hoster whose Navidrome lives on a private address names it in FLUXER_MUSIC_PRIVATE_HOSTS (a comma
 * separated list of hostnames); only those exact hostnames may resolve to private addresses.
 */

const strictPolicy = createPublicInternetRequestUrlPolicy();
const privateHostPolicy = createPublicInternetRequestUrlPolicy({allowPrivateAddresses: true});

function privateHosts(env: NodeJS.ProcessEnv = process.env): Set<string> {
	return new Set(
		(env['FLUXER_MUSIC_PRIVATE_HOSTS'] ?? '')
			.split(',')
			.map((host) => host.trim().toLowerCase())
			.filter((host) => host.length > 0),
	);
}

function policyFor(url: URL) {
	return privateHosts().has(url.hostname.toLowerCase()) ? privateHostPolicy : strictPolicy;
}

/** The address a community may enter: http(s), a hostname, no embedded login, no query or fragment. */
export function normalizeNavidromeUrl(raw: string): string | null {
	let url: URL;
	try {
		url = new URL(raw.trim());
	} catch {
		return null;
	}
	if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password) return null;
	if (url.search || url.hash) return null;
	const path = url.pathname.replace(/\/+$/, '');
	return `${url.origin}${path}`;
}

export type NavidromeUrlCheck = 'ok' | 'invalid' | 'blocked';

export async function checkNavidromeUrl(raw: string): Promise<NavidromeUrlCheck> {
	const normalized = normalizeNavidromeUrl(raw);
	if (!normalized) return 'invalid';
	const url = new URL(normalized);
	try {
		await policyFor(url).validate(url, {phase: 'initial', redirectCount: 0});
	} catch {
		return 'blocked';
	}
	// Subsonic sends a replayable login token in every request URL, so plain http is only for hosts the
	// instance admin has listed as private.
	if (url.protocol === 'http:' && !privateHosts().has(url.hostname.toLowerCase())) return 'invalid';
	return 'ok';
}

/**
 * fetch that refuses addresses the policy forbids and never follows a redirect (a redirect could point
 * somewhere the policy would have refused).
 */
export const guardedFetch: typeof fetch = async (input, init) => {
	const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
	const policy = policyFor(url);
	await policy.validate(url, {phase: 'initial', redirectCount: 0});
	return fetch(url, {...init, redirect: 'manual', ...(policy.dispatcher ? {dispatcher: policy.dispatcher} : {})});
};
