# Guild music — design

Background music for voice channels: a guild uploads songs, builds playlists, and a member starts
playback in the voice channel they're in. Everyone in the call hears the same track at the same
position, at a volume **each listener controls locally** (default 10%, per-user mute), fully
independent of the soundboard and of voice chat.

This mirrors the soundboard on purpose (see `CLAUDE.md`): a guild-scoped library, client-side
playback driven by a gateway event, no server-side audio mixing and no LiveKit changes.

## Goals / non-goals

Goals
- Upload tracks, organise them into playlists, play/pause/skip/seek/repeat/shuffle per voice channel.
- Per-listener volume + mute that never touches voice or soundboard volume.
- Late joiners land at the correct position.
- Own permission, own admin feature toggle and limits, own guild settings tab.
- Source-agnostic tracks so a Navidrome/Subsonic provider can be added without a redesign.

Non-goals (v1)
- Server-side mixing or a "music bot" LiveKit participant (possible later; see Alternatives).
- Spotify (no re-streaming rights; every listener would need Premium) and YouTube extraction (ToS).
- Perfect sample-accurate sync. Target is under ~300 ms drift, which is fine at background volume.

## Architecture

```
member --POST /channels/:id/music/play--> API --(session state in KV)--> MUSIC_STATE_UPDATE
                                              \--dispatchPresence per voice-state user--> each client
client: HTMLAudioElement -> MediaElementSource -> GainNode(local volume/mute) -> output device
```

Playback is **client-side and clock-synchronised**, not streamed from the server:

1. The session (per voice channel) lives in KV as one small JSON document with a TTL.
2. Every state change (play, pause, resume, skip, seek, stop, repeat/shuffle) writes the session and
   fans out `MUSIC_STATE_UPDATE` to every user in the channel's voice state, exactly like
   `SOUNDBOARD_SOUND_PLAY` does.
3. The event carries the whole state plus `server_time_ms`. A client computes
   `position = position_ms + (now_server - server_time_ms)` while playing, where
   `now_server = Date.now() + clockOffset` and `clockOffset` is learned from the `server_time_ms` of
   the last REST response (halved round-trip). If `|audio.currentTime - position| > 0.3 s` it seeks;
   otherwise it leaves playback alone (no audible glitches).
4. Late joiners and reconnects `GET /channels/:id/music` once the voice connection is up.
5. Track end: the *server* is the clock. The session stores `track_started_at`; when a client's
   audio element ends it asks `POST .../music/next {expected_track_id}` and the server only advances
   if that track is still current, so N clients racing do not skip N tracks.

## Data model

`guild_music_tracks` (PK `guild_id, track_id`)
`track_id, name, artist, album, duration_ms, size_bytes, content_type, extension, hash,
creator_id, created_at, source ('upload'), source_ref (null for uploads)`

`guild_music_playlists` (PK `guild_id, playlist_id`)
`playlist_id, name, track_ids (ordered list), creator_id, created_at`

`guild_music_settings` (PK `guild_id`): `max_tracks, max_track_duration_ms, max_track_size_bytes,
allow_member_playback` (the instance limits are the ceiling, same rule as soundboard).

Session (KV, `music:session:{channel_id}`, TTL 12 h, refreshed on activity):
`{channel_id, guild_id, queue: [track_id], index, status: 'playing'|'paused'|'stopped',
position_ms, started_at_ms, server_time_ms, repeat: 'off'|'all'|'one', shuffle, started_by, revision}`.
`revision` increases on every change so clients drop out-of-order events.

Audio files go to the same object storage as soundboard sounds, served by the media proxy
(range requests already work, which seeking needs).

## API

Library (guild scoped, same shape as soundboard)
- `GET    /guilds/:guild_id/music-tracks` - tracks, playlists, effective limits
- `POST   /guilds/:guild_id/music-tracks` - upload (base64 JSON in v1)
- `PATCH  /guilds/:guild_id/music-tracks/:track_id`, `DELETE ...`
- `POST/PATCH/DELETE /guilds/:guild_id/music-playlists[/:playlist_id]`
- `PATCH  /guilds/:guild_id/music-settings` (Manage Guild)

Playback (channel scoped; caller must be in the voice channel and hold `CONTROL_MUSIC`)
- `GET  /channels/:channel_id/music` - current state + `server_time_ms`
- `POST /channels/:channel_id/music/play` `{playlist_id | track_ids, shuffle?, repeat?}`
- `POST /channels/:channel_id/music/{pause,resume,stop,previous}`
- `POST /channels/:channel_id/music/next` `{expected_track_id?}`
- `POST /channels/:channel_id/music/seek` `{position_ms}`
- `PATCH /channels/:channel_id/music` `{repeat?, shuffle?}`

Gateway: `MUSIC_STATE_UPDATE` (state), `MUSIC_TRACKS_UPDATE` (library changed, like `SOUNDBOARD_SOUNDS_UPDATE`).

## Permissions, limits, admin

- New `CONTROL_MUSIC` permission, on by default (so friends can queue music) and removable per role/channel.
  Uploading/deleting tracks uses the existing expressions permissions, same as the soundboard.
- Instance limit config (admin panel renders these automatically): `feature_guild_music` toggle,
  `max_music_tracks_per_guild`, `max_music_track_duration_ms`, `max_music_track_size_bytes`,
  evaluated with `evaluationContext: 'guild'` (the same trap the soundboard hit).
- Rate limit on playback commands per user per channel.
- Audit log entries for track create/update/delete, matching the soundboard wiring.

## Client

- `MusicPlaybackEngine`: one `HTMLAudioElement` (streaming, **not** `decodeAudioData` - a 4-minute
  song decodes to ~90 MB) routed through a `GainNode`. Output device follows the voice output device
  setting. Volume and mute are stored locally (`music:volume`, `music:muted`), default 10%.
- `MusicSession` store (MobX like the other voice stores) fed by `MUSIC_STATE_UPDATE` and the initial GET.
- UI: a Music button next to the soundboard button in voice controls opening a popover with
  now-playing, transport controls, a local volume slider and mute, and the queue; a "Music" tab in
  community settings for the library, playlists and limits.
- Autoplay policy is not a problem: listeners are already in a voice call and have interacted.

## Providers (later)

`source`/`source_ref` on a track let a Subsonic provider (Navidrome) plug in: the guild stores a
server URL and a service account (encrypted, instance-side), the API proxies `stream`/`getCoverArt`
with range support, and the picker searches `search3`. Clients never see the server or credentials.
Jellyfin is a second provider; direct URLs / internet radio are trivially a third.

## Alternatives considered

- **Music-bot participant in LiveKit.** Perfect sync and music mute = existing per-user mute, but it
  needs a new always-on worker (ffmpeg + LiveKit server SDK), special-casing in the call UI, and it
  is the server-side audio work the soundboard design deliberately avoided. Revisit only if
  client-side sync proves too loose or YouTube-style sources become a goal.
- **Reusing soundboard sounds for music.** Sounds are short, decoded fully into memory, and have a
  duration cap by design; music needs streaming, long files and shared playback state.

## Risks

- Drift on bad networks (mitigated by resync on every event + periodic correction).
- Large uploads as base64 JSON are heavy; v1 caps size, a presigned/multipart upload is the v2 fix.
- Another large feature touching the gateway and API raises upstream-merge cost; keep the module
  self-contained and the shared-file edits tiny (documented below).
- Fork-only: Fluxer's `LLM_USAGE_POLICY.md` forbids AI-authored upstream PRs (same as soundboard).

## Shared files touched (for rebasing)

`Tables.ts`, `database/types/GuildTypes.ts`, `BrandedTypes.ts`, `constants/Gateway.ts`,
`guild/controllers/index.ts`, `middleware/ServiceSingletons.ts`, `middleware/ServiceMiddleware.ts`,
`RateLimitConfig`, `packages/constants` (permissions, limits, music constants),
`packages/schema` (music schemas), `packages/errors` (codes), `fluxer_gateway/src/utils/event_atoms.erl`.

## Status (2026-12-04, branch `feature/music`, local, not pushed)

Built and verified end to end:

- **Backend** (`fluxer_api/src/api/guild/music/`): library upload/list/update/delete, playlists, and the
  per-channel playback session (KV, per-channel lock, revisioned, lazily fast-forwarded), with
  `MUSIC_STATE_UPDATE` / `MUSIC_LIBRARY_UPDATE` fan-out through the gateway. Instance toggle
  `feature_guild_music` and limits `max_music_tracks_per_guild` / `max_music_track_duration_ms`.
- **Media proxy**: new `music-tracks/` path (mp3, ogg, m4a, wav, flac) with range requests.
- **Client**: `MusicPlaybackEngine` (one streaming `<audio>`, local volume default 10% + mute, drift
  correction, preload of the next track, autoplay-blocked prompt), `MusicSession` store, gateway handlers,
  Music button + popover in the voice bar (now playing, transport, repeat/shuffle, library, upload).
- **Tests**: 20 session-service tests (position math, pause/resume, seek clamp, repeat modes, ended-report
  dedupe, late joiner fast-forward, permissions, rate limit), 10 engine tests, 2 media-proxy path tests.
- **Live checks**: scripted gateway client joined a real LiveKit room and received six ordered
  `MUSIC_STATE_UPDATE` events; a headless browser joined voice, played a track at 10% volume, paused and
  resumed at the right position, uploaded through the file picker, and stopped.

Known gaps and deliberate shortcuts (all small, none blocking):

- **Permission**: playback control reuses `USE_SOUNDBOARD`; the `CONTROL_MUSIC` bit from the design is not
  added yet (it needs the permission label/editor/i18n ripple the soundboard permission had).
- **Errors**: validation errors reuse the soundboard codes, so messages say "sound" where they mean "track".
- **Not built yet**: guild music settings + a Music tab in community settings, audit-log entries, a playlist
  editor UI (the API exists), a seek bar, per-guild limits below the instance ceiling.
- **Not regenerated**: OpenAPI json/docs, and the 33 i18n catalogs (new strings fall back to English).
- **Clock sync** uses the learned offset from each event and ignores one-way latency (tens of ms); a
  measured round trip from the REST calls would tighten it.
- **UX nits**: the headphones icon can be mistaken for deafen; `repeat` carries over between `play` calls.
- **Dev-env**: local LiveKit has no webhook, so a voice state is only confirmed if the test script posts a
  signed `participant_joined`. The e2e and browser scripts live outside the repo in WSL `~/lk-test`.


## Navidrome source (2026-12-04)

Songs can be added to a guild library straight from a Navidrome (Subsonic API) server. Tracks are stored
**by reference** (`source='subsonic'`, `source_ref=<song id>`); nothing is copied into object storage.

- **Config** (environment of the API process, no master-config change): `FLUXER_NAVIDROME_URL`,
  `FLUXER_NAVIDROME_USER`, `FLUXER_NAVIDROME_PASSWORD`, and `FLUXER_NAVIDROME_GUILDS` (comma-separated guild
  IDs, or `*`). The allowlist defaults to empty, so a configured server is visible to no guild until listed.
  Use a dedicated non-admin Navidrome account.
- **Auth to Navidrome**: salted-token scheme (`t = md5(password + salt)`), the password never appears in a URL.
- **Browse/add API** (`fluxer_api/src/api/guild/music/subsonic/`): `GET /guilds/:id/music/navidrome` (status),
  `.../search?q=`, `.../albums?offset=&size=`, `.../albums/:id`, `.../playlists[/:id]`, and
  `POST /guilds/:id/music-tracks/navidrome {song_ids}`. Membership is checked; adding needs Create Expressions.
- **Playback**: the track `url` is `<api>/music/stream/<token>`. The token is an HMAC (media-proxy secret) over
  `{kind, id, exp}` with a 6 h TTL, so an `<audio>` element needs no auth header and never learns the Navidrome
  address or login. The route proxies `stream` with `Range` forwarded (seeking and late-join positioning work).
  Cover art uses `/music/cover/<token>` the same way and shows in the popover and library.
- **Client**: a Navidrome button in the Music popover (only when the guild is enabled and the user can add) opens
  `NavidromeBrowser`: search, alphabetical album list with covers, album view, add song / add album.
- **Verified**: 10 unit tests (token, config, client auth/mapping/Range), a real run against the cluster Navidrome
  (search, album, add 3, ranged stream returns 206, bad token returns 404), and a headless-browser run (browse
  covers, search, add an album, play a Navidrome track at 10% volume, cover rendered, stop).
- **Known limits**: only mp3/ogg/m4a/wav/flac songs can be added (others are reported as skipped); Subsonic
  playlists can be browsed through the API but have no UI yet; the guild allowlist is an env var until the
  per-guild settings tab exists; one shared service account means every enabled guild sees the whole library.

## Sources, settings, seek and volume (2026-12-04, later)

- **Sources and Play**: the Music popover now has a *Sources* list with tick boxes (Community library, community
  playlists, and, when Navidrome is on, a Navidrome random mix and each Navidrome playlist) and one *Play / Shuffle*
  block that acts on everything ticked. The ticked set is remembered per community in `localStorage`. *Library*
  opens the song list (add, delete, click to play from a song); *Navidrome* opens the browser for hand-picking songs.
- **Server side**: `POST /voice/channels/:id/music/play` accepts `sources: [{type, id?}]` with
  `type` in `library | playlist | navidrome_library | navidrome_playlist`. `GuildMusicService.resolveSources`
  turns them into one ordered, de-duplicated queue (capped at 500). The Navidrome mix is a random sample of 100
  songs (`getRandomSongs`), never the whole library.
- **Queue-only rows**: Navidrome songs that are only played (not hand-added) get a hidden track row with
  `source='subsonic_stream'`, so the existing session machinery can queue them by id. They never appear in the
  library, never count toward the library limit, and are reused if the song is later added by hand (it is promoted
  to `source='subsonic'`). There is at most one row per Navidrome song per community.
- **Community settings**: `guild_music_settings` (`navidrome_enabled`, `navidrome_add_permission`) behind
  `GET/PATCH /guilds/:id/music-settings` (Manage Community). The settings live in a *Music* tab under *Integrations*.
  The env allowlist `FLUXER_NAVIDROME_GUILDS` now means "may enable"; the community's own switch decides
  whether it is on (default off). `navidrome_add_permission` (`manage_guild` default, `manage_expressions`,
  `create_expressions`) gates browsing, adding **and** playing from Navidrome.
- **Seek**: the progress bar is now a slider. Dragging previews live and commits one seek on release; keyboard steps
  are debounced (350 ms) so holding an arrow sends a single request.
- **Volume**: the slider maps through `gain = (percent / 100) ^ 1.5`, so 100% is 0 dB, 50% about -9 dB, 10% -30 dB,
  1% exactly -60 dB and 0% silent (the old linear mapping put 1% at only -40 dB, which sounded barely different).
- **Verified**: 9 + 7 + 10 server tests and 12 client tests added; real-browser runs for the seek slider (keyboard and
  click), the volume curve (measured `audio.volume` -30 dB at 10%, -60 dB at 1%), the settings tab (toggle saves),
  and the sources menu (Navidrome mix shuffle, library play, both together).

## Control Music permission (2026-12-04, later)

- New permission bit **`CONTROL_MUSIC` (55)**, in `packages/constants/src/ChannelConstants.ts`. It gates starting,
  pausing, skipping, seeking and stopping the shared music in a voice channel; it replaces the borrowed
  `USE_SOUNDBOARD` check in `GuildMusicSessionService` and the client's `canControl`. It is **on by default**
  (`DEFAULT_PERMISSIONS`) and not an elevated permission, and it can be set per role and per voice channel.
- It appears in the role and channel permission editors right after *Use soundboard*.
- **Existing communities** need a one-time backfill, like `USE_SOUNDBOARD` and `SEND_POLLS` before it:
  `psql "<api postgres>" -f fluxer_api/scripts/backfill-control-music-permission.sql`, then restart the API and
  gateway. The script is idempotent (verified on the local dev database: 1 row updated, then 0).
- Re-check `ChannelConstants.ts` after each upstream merge: bit 55 is free upstream so far (`CLAUDE.md` tracks ours).
- What the permission does **not** cover: uploading songs (Create Expressions), deleting others' songs (Manage
  Expressions), and Navidrome (set per community under Integrations, *Music*).

## Code review of this branch (2026-12-04) and what changed

An independent review (`/code-review high`) of the eight feature commits raised ten findings. Each was checked against
the code; nine were real and are fixed, with tests. One more bug surfaced while writing the tests.

Fixed:
- **Session lock**: it had a 3 s TTL and was deleted unconditionally, so a slow command could release someone else's
  lock. It is now 10 s, owned by a random token, and only released by its owner. Source resolution and track-id
  validation (Navidrome calls, row writes, a read per track) now happen *before* the lock; the broadcast goes to all
  listeners in parallel instead of one after another.
- **Repeat one stalled after one repeat**: the client remembered "end already reported" per track id and never
  cleared it when the same track restarted. It now clears it for any new revision that is not near the track's end.
  A failed report, or a server that does not yet think the track is over, is retried up to four times.
- **Queue stalls when nobody can control**: a track-ended report (`POST .../next` with `expected_track_id`) only needs
  the caller to be in the channel; skipping, pausing and the rest still need `CONTROL_MUSIC`.
- **Signed stream URLs**: the token now names the guild it was issued for, uses its own signing domain (not a bare
  HMAC of the media-proxy secret), and the proxy refuses it the moment that guild no longer has Navidrome on. Verified
  live: 206 while on, 404 after the community switches it off, 206 again after switching it back on.
- **Queue-only Navidrome rows**: they are deleted after 7 days, can no longer be put in a community playlist, and
  explicit `track_ids` can no longer reach them (only ids the server resolved from sources can), so they cannot be
  used to bypass the add permission.
- **Duplicate-upload rollback** no longer deletes the shared object that another track still uses.
- **Proxy**: a range past the end returns 416 instead of 404, unused upstream bodies are cancelled, a Subsonic error
  sent with HTTP 200 is never relayed as audio, and an unreachable or invalid Navidrome is a 502 (`SubsonicError` is
  now a `BadGatewayError`).
- **`next_track`** is empty at the end of a queue with repeat off (it used to point at track one), and the client
  frees preload downloads and no longer re-creates the preload every time the signed URL rotates.
- **Reconcile after a long idle**: a repeat-one or repeat-all session that nobody heard for hours used to replay one
  track at a time with a database read each, and could still report a position past the end. It is now modular
  arithmetic with one duration lookup per track.
- A misplaced soundboard comment above the music rate limits.

Known and not fixed:
- A session is not cleared when the last listener leaves, so for up to 12 h the next person to join an empty channel
  can hear music start mid-song. The clean fix is a hook on voice-state leave; a heuristic on "caller is alone" would
  stop a solo listener's music after a reconnect.
- If a file's real length is more than 2.5 s shorter than its stored duration (bad tags), the server will not accept
  the end-of-track report; the client retries but the queue can still stall until someone skips.

## Per-community Navidrome connection and playlists (2026-12-04, later still)

The single instance-wide Navidrome (`FLUXER_NAVIDROME_*`) is gone. Each community connects its own server.

- **Settings** (Community Settings > Integrations > Music): server address, username, password, *Test connection*,
  *Save*, *Disconnect*, the enable switch and "who can use Navidrome". The password is write-only: it is never sent
  back (`navidrome_password_set` says whether one is stored) and is encrypted at rest (AES-256-GCM, key derived from
  `auth.connection_initiation_secret`, see `subsonic/NavidromeCredentials.ts`).
- **Address rules** (`subsonic/NavidromeNetwork.ts`): the address is untrusted input. It must be http(s) with no
  embedded login, and must resolve to a **public** address, enforced both when saved and again at connect time
  (the repo's `PublicInternetRequestUrlPolicy`, so a hostname that later resolves internally is refused), and
  redirects are never followed. A self-hoster whose Navidrome sits on a private address lists its exact hostname in
  **`FLUXER_MUSIC_PRIVATE_HOSTS`** (comma separated) on the API; only those hosts may resolve privately.
- **Protecting the stored password**: changing the server address without sending the password again clears it and
  switches Navidrome off, and *Test connection* only uses the stored password for the very server it was saved for,
  so a Manage Community member cannot aim the saved login at a different host.
- **API**: `GET/PATCH /guilds/:id/music-settings` (`navidrome_url`, `navidrome_username`, `navidrome_password`,
  `navidrome_enabled`, `navidrome_add_permission`; clearing the address disconnects and forgets the login) and
  `POST /guilds/:id/music-settings/navidrome/test` (rate limited to 5 a minute; returns `ok` plus the server version,
  or `invalid_url`, `blocked`, `unreachable`, `auth_failed`, `no_password`).
- **Deploying**: set `FLUXER_MUSIC_PRIVATE_HOSTS` on the API deployment if the community's Navidrome is on a private
  address, then connect it from the settings tab; nothing else is configured in the environment any more.
- **Playlists as a submenu**: the Sources list is grouped. *Community library* is a plain row; *Playlists* and
  *Navidrome* are collapsible groups with a tri-state tick box (tick or clear the whole group) and an "n of m"
  count. Collapse state is remembered per community. *New playlist* (needs Create Expressions) opens a picker: name
  it, tick songs from the library in the order you want, save, and the new playlist is ticked for you. Deleting a
  playlist asks for a second press. Play and Shuffle now sit in a footer so they stay visible however long the
  list gets.
- **Verified**: 76 + new server tests (encryption round trip and tamper, address rules, no-redirect fetch, the
  write-only password, address-change clears the password, test endpoint cases), real-browser runs of the form
  against the live Navidrome (blocked, invalid, wrong password, good connection, save and enable) and of the
  playlist flow (create, tick, play, collapse, delete), plus the revocation check (206, then 404 when switched off).
- **Not done**: renaming a playlist or editing its songs after saving (delete and recreate for now), an instance
  admin switch to forbid communities from connecting servers at all, per-community audit-log entries.

### Update: no more "Navidrome mix"

The made-up "Navidrome mix" row is gone. The whole Navidrome library is now just *Navidrome*: a plain row (random
songs from the whole library) when the server has no playlists, and, once it has playlists, a *Navidrome* submenu
holding the playlists plus an *All songs* row for the whole library. The source key (`navidrome_library`) is
unchanged, so saved ticks carry over.

### Update: abandoned sessions and saved catch-ups

- A track that ended more than 3 minutes ago without any client reporting it means nobody was listening, so the
  session is stopped instead of fast-forwarded. This replaces the "next person to join an empty channel hears music
  mid-song" gap. Verified by unit tests only; the 3-minute live check did not complete.
- When the server catches a stale session up (a track ended, the queue ran out) it now saves and broadcasts the change
  once. Before, the catch-up was only computed in memory, so the stored session kept its old start time and other
  listeners were not told. Verified live: a two-song queue advanced and finished by itself with a listener present.

### Update: final review fixes

- Changing or clearing a community's Navidrome server now removes its Navidrome songs and strips them from playlists
  (their ids belong to the old server). Changing only the username or permission keeps them.
- Plain http is only accepted for hosts listed in FLUXER_MUSIC_PRIVATE_HOSTS; public servers need https (Subsonic puts a
  replayable login token in every request URL).
- Cover and audio proxy: only raster image types are served, with nosniff and a sandbox CSP. Navidrome JSON answers are
  capped at 4 MB. A wrong login while adding songs now surfaces instead of looking like "not found".
- The client cache key covers the whole connection, so two simultaneous saves cannot leave an API instance on the old server.
- CONTROL_MUSIC is protected from older clients the same way VIEW_CHANNEL_MEMBERS is (X-Fluxer-Features: control_music_permission).
- Playlist ids containing a colon work; the Navidrome playlist list refreshes and clears on error.
- The abandoned-session grace is now 5 minutes.
- Not fixed: adding many Navidrome songs fetches them one at a time; settings saves are not locked against each other;
  browse is rate limited per community, not per user.
