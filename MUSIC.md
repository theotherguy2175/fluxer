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
