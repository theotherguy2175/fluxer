// SPDX-License-Identifier: AGPL-3.0-or-later

import * as GuildMusicCommands from '@app/features/expressions/commands/GuildMusicCommands';
import {readBlobAsBase64NoPrefix} from '@app/features/expressions/utils/ImageUploadFileUtils';
import {openFilePicker} from '@app/features/messaging/utils/FilePickerUtils';
import {formatFileSize} from '@app/features/messaging/utils/FileUtils';
import Permission from '@app/features/permissions/state/Permission';
import {Logger} from '@app/features/platform/utils/AppLogger';
import {Slider} from '@app/features/ui/components/Slider';
import styles from '@app/features/voice/components/MusicMenu.module.css';
import {NavidromeBrowser} from '@app/features/voice/components/NavidromeBrowser';
import MusicPlaybackEngine from '@app/features/voice/engine/MusicPlaybackEngine';
import MusicSession, {sourceRefFromKey} from '@app/features/voice/state/MusicSession';
import {Permissions} from '@fluxer/constants/src/ChannelConstants';
import {MUSIC_MAX_BYTES, MUSIC_TRACK_EXTENSIONS} from '@fluxer/constants/src/MusicConstants';
import type {
	GuildMusicLibraryResponse,
	GuildMusicTrackResponse,
	SubsonicPlaylist,
	SubsonicStatusResponse,
} from '@fluxer/schema/src/domains/guild/GuildMusicSchemas';
import {msg} from '@lingui/core/macro';
import {useLingui} from '@lingui/react/macro';
import {
	CaretLeftIcon,
	CaretRightIcon,
	CheckIcon,
	PauseIcon,
	PlayIcon,
	PlusIcon,
	RepeatIcon,
	RepeatOnceIcon,
	ShuffleIcon,
	SkipBackIcon,
	SkipForwardIcon,
	SpeakerHighIcon,
	SpeakerSlashIcon,
	StopIcon,
	TrashIcon,
} from '@phosphor-icons/react';
import {clsx} from 'clsx';
import {observer} from 'mobx-react-lite';
import {useCallback, useEffect, useRef, useState} from 'react';

const logger = new Logger('MusicMenu');

const MUSIC_FILE_PICKER_ACCEPT = ['audio/*', ...MUSIC_TRACK_EXTENSIONS.map((ext) => `.${ext}`)].join(',');
const PROGRESS_TICK_MS = 500;
const SEEK_COMMIT_DELAY_MS = 350;

const TITLE_DESCRIPTOR = msg({message: 'Music', comment: 'Heading of the voice music popover.'});
const NOTHING_PLAYING_DESCRIPTOR = msg({
	message: 'Nothing is playing',
	comment: 'Shown in the voice music popover when no track is playing.',
});
const MY_VOLUME_DESCRIPTOR = msg({
	message: 'Music volume (only for you)',
	comment: 'Accessible label of the local music volume slider.',
});
const SEEK_DESCRIPTOR = msg({
	message: 'Song position',
	comment: 'Accessible label of the slider that seeks within the current song for everyone in the call.',
});
const MUTE_DESCRIPTOR = msg({
	message: 'Mute music',
	comment: 'Button that mutes music playback for this listener only.',
});
const UNMUTE_DESCRIPTOR = msg({message: 'Unmute music', comment: 'Button that unmutes music playback.'});
const ENABLE_AUDIO_DESCRIPTOR = msg({
	message: 'Click to hear the music',
	comment: 'Shown when the browser blocked autoplay and the listener must click once to start music.',
});
const LIBRARY_DESCRIPTOR = msg({message: 'Library', comment: 'Section title listing the community music tracks.'});
const ADD_SONG_DESCRIPTOR = msg({message: 'Add song', comment: 'Button that uploads a song to the community library.'});
const SOURCES_DESCRIPTOR = msg({
	message: 'Sources',
	comment: 'Section title of the music menu listing what music to play from (library, playlists, Navidrome).',
});
const PLAY_SELECTED_DESCRIPTOR = msg({
	message: 'Play',
	comment: 'Button that plays the ticked music sources in order.',
});
const SHUFFLE_SELECTED_DESCRIPTOR = msg({
	message: 'Shuffle',
	comment: 'Button that plays the ticked music sources in random order.',
});
const BACK_DESCRIPTOR = msg({message: 'Back', comment: 'Button that returns to the main music menu.'});
const COMMUNITY_LIBRARY_DESCRIPTOR = msg({
	message: 'Community library',
	comment: 'Name of the music source made of the songs saved in this community.',
});
const NAVIDROME_MIX_DESCRIPTOR = msg({
	message: 'Navidrome mix',
	comment:
		'Name of the music source that plays a random mix from the whole Navidrome library. Navidrome is a product name.',
});
const SONG_COUNT_DESCRIPTOR = msg({
	message: '{count, plural, one {# song} other {# songs}}',
	comment: 'Number of songs in a music source. {count} is a number.',
});
const NAVIDROME_PLAYLIST_META_DESCRIPTOR = msg({
	message: 'Navidrome playlist · {count, plural, one {# song} other {# songs}}',
	comment: 'Description of a Navidrome playlist music source. {count} is a number.',
});
const RANDOM_MIX_META_DESCRIPTOR = msg({
	message: 'Random songs from the whole server',
	comment: 'Description of the music source that plays a random mix from the whole Navidrome library.',
});
const PICK_SOURCES_DESCRIPTOR = msg({
	message: 'Tick one or more sources, then press Play or Shuffle.',
	comment: 'Hint shown under the music sources when none is ticked.',
});
const SELECTED_COUNT_DESCRIPTOR = msg({
	message: '{count, plural, one {# source selected} other {# sources selected}}',
	comment: 'Hint under the music sources showing how many are ticked. {count} is a number.',
});
const COMMUNITY_PLAYLIST_META_DESCRIPTOR = msg({
	message: 'Playlist · {count, plural, one {# song} other {# songs}}',
	comment: 'Description of a community playlist music source. {count} is a number.',
});
const EMPTY_LIBRARY_DESCRIPTOR = msg({
	message: 'No songs yet. Add one to get started.',
	comment: 'Shown in the music popover when the community library is empty.',
});
const NAVIDROME_DESCRIPTOR = msg({
	message: 'Navidrome',
	comment: 'Button that opens the browser for the connected Navidrome music server. Navidrome is a product name.',
});
const DELETE_DESCRIPTOR = msg({message: 'Delete song', comment: 'Button that deletes a song from the library.'});
const PLAY_DESCRIPTOR = msg({message: 'Play', comment: 'Transport button that starts or resumes playback.'});
const PAUSE_DESCRIPTOR = msg({message: 'Pause', comment: 'Transport button that pauses playback.'});
const NEXT_DESCRIPTOR = msg({message: 'Next track', comment: 'Transport button that skips to the next track.'});
const PREVIOUS_DESCRIPTOR = msg({message: 'Previous track', comment: 'Transport button that goes back a track.'});
const STOP_DESCRIPTOR = msg({message: 'Stop', comment: 'Transport button that stops music for everyone.'});
const SHUFFLE_DESCRIPTOR = msg({message: 'Shuffle', comment: 'Toggle that shuffles the music queue.'});
const REPEAT_DESCRIPTOR = msg({message: 'Repeat', comment: 'Button that cycles the repeat mode.'});
const TOO_LARGE_DESCRIPTOR = msg({
	message: 'That file is too large. The limit is {maxSize}.',
	comment: 'Error when a song file exceeds the upload size limit.',
});
const GENERIC_ERROR_DESCRIPTOR = msg({
	message: 'Something went wrong. Please try again.',
	comment: 'Generic error shown in the music popover.',
});

function formatDuration(ms: number): string {
	const total = Math.max(0, Math.round(ms / 1000));
	const minutes = Math.floor(total / 60);
	const seconds = total % 60;
	return `${minutes}:${seconds.toString().padStart(2, '0')}`;
}

function stripExtension(name: string): string {
	return name.replace(/\.[^./\\]+$/, '').trim() || name;
}

interface MusicMenuProps {
	guildId: string;
	channelId: string;
	onClose: () => void;
}

export const MusicMenu = observer(function MusicMenu({guildId, channelId}: MusicMenuProps) {
	const {i18n} = useLingui();
	const state = MusicSession.state;
	const canControl = Permission.can(Permissions.USE_SOUNDBOARD, {channelId});
	const canAdd = Permission.can(Permissions.CREATE_EXPRESSIONS, {guildId});
	const canManage = canAdd || Permission.can(Permissions.MANAGE_EXPRESSIONS, {guildId});
	const [library, setLibrary] = useState<GuildMusicLibraryResponse | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const [positionMs, setPositionMs] = useState(0);
	const [scrubMs, setScrubMs] = useState<number | null>(null);
	const seekTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const [navidromeStatus, setNavidromeStatus] = useState<SubsonicStatusResponse | null>(null);
	const [view, setView] = useState<'main' | 'songs' | 'navidrome'>('main');
	const [navidromePlaylists, setNavidromePlaylists] = useState<Array<SubsonicPlaylist>>([]);
	const libraryVersion = MusicSession.libraryVersion(guildId);

	useEffect(() => {
		let cancelled = false;
		void GuildMusicCommands.navidromeStatus(guildId).then((result) => {
			if (!cancelled) setNavidromeStatus(result);
		});
		return () => {
			cancelled = true;
		};
	}, [guildId, libraryVersion]);

	const navidromeAddFlag =
		navidromeStatus?.add_permission === 'create_expressions'
			? Permissions.CREATE_EXPRESSIONS
			: navidromeStatus?.add_permission === 'manage_expressions'
				? Permissions.MANAGE_EXPRESSIONS
				: Permissions.MANAGE_GUILD;
	const canUseNavidrome = (navidromeStatus?.enabled ?? false) && Permission.can(navidromeAddFlag, {guildId});

	useEffect(() => {
		if (!canUseNavidrome) {
			setNavidromePlaylists([]);
			return;
		}
		let cancelled = false;
		GuildMusicCommands.navidromePlaylists(guildId)
			.then((result) => {
				if (!cancelled) setNavidromePlaylists(result.playlists);
			})
			.catch((reason) => logger.debug('Could not load Navidrome playlists', {reason}));
		return () => {
			cancelled = true;
		};
	}, [guildId, canUseNavidrome]);

	useEffect(() => {
		let cancelled = false;
		void libraryVersion;
		GuildMusicCommands.list(guildId)
			.then((result) => {
				if (!cancelled) setLibrary(result);
			})
			.catch((reason) => {
				logger.warn('Failed to load music library', {reason});
				if (!cancelled) setError(i18n._(GENERIC_ERROR_DESCRIPTOR));
			});
		return () => {
			cancelled = true;
		};
	}, [guildId, libraryVersion, i18n]);

	useEffect(() => {
		const tick = () => setPositionMs(MusicPlaybackEngine.getPositionMs());
		tick();
		const timer = setInterval(tick, PROGRESS_TICK_MS);
		return () => clearInterval(timer);
	}, []);

	const run = useCallback(
		async (action: () => Promise<unknown>) => {
			setBusy(true);
			setError(null);
			try {
				const result = await action();
				if (result && typeof result === 'object' && 'revision' in result && 'channel_id' in result) {
					MusicPlaybackEngine.applyState(result as Parameters<typeof MusicPlaybackEngine.applyState>[0]);
				}
			} catch (reason) {
				logger.warn('Music action failed', {reason});
				setError(i18n._(GENERIC_ERROR_DESCRIPTOR));
			} finally {
				setBusy(false);
			}
		},
		[i18n],
	);

	const handleAdd = useCallback(async () => {
		const [file] = await openFilePicker({accept: MUSIC_FILE_PICKER_ACCEPT});
		if (!file) return;
		if (file.size > MUSIC_MAX_BYTES) {
			setError(i18n._(TOO_LARGE_DESCRIPTOR, {maxSize: formatFileSize(i18n.locale, MUSIC_MAX_BYTES)}));
			return;
		}
		await run(async () => {
			const audio = await readBlobAsBase64NoPrefix(file);
			await GuildMusicCommands.uploadTrack(guildId, {name: stripExtension(file.name), audio});
			setLibrary(await GuildMusicCommands.list(guildId));
		});
	}, [guildId, i18n, run]);

	const handleDelete = useCallback(
		(track: GuildMusicTrackResponse) =>
			run(async () => {
				await GuildMusicCommands.removeTrack(guildId, track.id);
				setLibrary(await GuildMusicCommands.list(guildId));
			}),
		[guildId, run],
	);

	// Keyboard steps commit one value each; wait for a pause so holding an arrow sends a single seek.
	const commitSeek = useCallback(
		(value: number) => {
			setScrubMs(value);
			if (seekTimerRef.current) clearTimeout(seekTimerRef.current);
			seekTimerRef.current = setTimeout(() => {
				void run(() => GuildMusicCommands.seek(channelId, value)).finally(() => setScrubMs(null));
			}, SEEK_COMMIT_DELAY_MS);
		},
		[channelId, run],
	);

	useEffect(
		() => () => {
			if (seekTimerRef.current) clearTimeout(seekTimerRef.current);
		},
		[],
	);

	const tracks = library?.tracks ?? [];
	const playlists = library?.playlists ?? [];
	const current = state?.current_track ?? null;
	const isPlaying = state?.status === 'playing';
	const hasSession = state != null && state.status !== 'stopped' && current != null;
	const durationMs = current?.duration_ms ?? 0;
	const repeat = state?.repeat ?? 'off';

	const sourceItems: Array<{key: string; title: string; meta: string}> = [
		{
			key: 'library',
			title: i18n._(COMMUNITY_LIBRARY_DESCRIPTOR),
			meta: i18n._(SONG_COUNT_DESCRIPTOR, {count: tracks.length}),
		},
		...playlists.map((playlist) => ({
			key: `playlist:${playlist.id}`,
			title: playlist.name,
			meta: i18n._(COMMUNITY_PLAYLIST_META_DESCRIPTOR, {count: playlist.track_ids.length}),
		})),
		...(canUseNavidrome
			? [
					{key: 'navidrome_library', title: i18n._(NAVIDROME_MIX_DESCRIPTOR), meta: i18n._(RANDOM_MIX_META_DESCRIPTOR)},
					...navidromePlaylists.map((playlist) => ({
						key: `navidrome_playlist:${playlist.id}`,
						title: playlist.name,
						meta: i18n._(NAVIDROME_PLAYLIST_META_DESCRIPTOR, {count: playlist.song_count}),
					})),
				]
			: []),
	];
	const knownKeys = new Set(sourceItems.map((item) => item.key));
	const selectedKeys = MusicSession.selectedSources(guildId).filter((key) => knownKeys.has(key));

	const playSelected = (shuffle: boolean) => {
		const sources = selectedKeys.flatMap((key) => {
			const ref = sourceRefFromKey(key);
			return ref ? [ref] : [];
		});
		if (sources.length === 0) return;
		void run(() => GuildMusicCommands.play(channelId, {sources, shuffle}));
	};

	const cycleRepeat = () => {
		const nextMode = repeat === 'off' ? 'all' : repeat === 'all' ? 'one' : 'off';
		void run(() => GuildMusicCommands.updateModes(channelId, {repeat: nextMode}));
	};

	return (
		<div className={styles.panel} data-music-popover data-flx="voice.music-menu.panel">
			<div className={styles.header} data-flx="voice.music-menu.header">
				<span className={styles.title} data-flx="voice.music-menu.title">
					{i18n._(TITLE_DESCRIPTOR)}
				</span>
				<button
					type="button"
					className={styles.iconButton}
					onClick={() => MusicSession.toggleMuted()}
					aria-label={i18n._(MusicSession.muted ? UNMUTE_DESCRIPTOR : MUTE_DESCRIPTOR)}
					data-flx="voice.music-menu.icon-button.toggle-muted"
				>
					{MusicSession.muted ? (
						<SpeakerSlashIcon size={18} data-flx="voice.music-menu.speaker-slash-icon" />
					) : (
						<SpeakerHighIcon size={18} data-flx="voice.music-menu.speaker-high-icon" />
					)}
				</button>
			</div>

			<div className={styles.volumeRow} data-flx="voice.music-menu.volume-row">
				<Slider
					value={MusicSession.muted ? 0 : MusicSession.volumePercent}
					defaultValue={MusicSession.volumePercent}
					factoryDefaultValue={10}
					minValue={0}
					maxValue={100}
					step={1}
					ariaLabel={i18n._(MY_VOLUME_DESCRIPTOR)}
					onValueRender={(value) => `${Math.round(value)}%`}
					onValueChange={(value) => {
						MusicSession.setVolume(value);
						if (value > 0 && MusicSession.muted) MusicSession.setMuted(false);
					}}
					asValueChanges={(value) => MusicSession.setVolume(value)}
					data-flx="voice.music-menu.slider"
				/>
			</div>

			{MusicSession.needsInteraction && (
				<button
					type="button"
					className={styles.banner}
					onClick={() => MusicPlaybackEngine.resumeAfterGesture()}
					data-flx="voice.music-menu.banner.resume-after-gesture.button"
				>
					{i18n._(ENABLE_AUDIO_DESCRIPTOR)}
				</button>
			)}

			<div className={styles.nowPlaying} data-flx="voice.music-menu.now-playing">
				{hasSession && current ? (
					<>
						{current.cover_url && (
							<img
								src={current.cover_url}
								alt=""
								className={styles.nowPlayingCover}
								data-flx="voice.music-menu.now-playing-cover"
							/>
						)}
						<div className={styles.trackTitle} data-flx="voice.music-menu.track-title">
							{current.name}
						</div>
						{current.artist && (
							<div className={styles.trackMeta} data-flx="voice.music-menu.track-meta">
								{current.artist}
							</div>
						)}
						<Slider
							value={Math.min(scrubMs ?? positionMs, durationMs)}
							defaultValue={0}
							factoryDefaultValue={0}
							minValue={0}
							maxValue={Math.max(1000, durationMs)}
							step={1000}
							disabled={!canControl}
							ariaLabel={i18n._(SEEK_DESCRIPTOR)}
							onValueRender={(value) => formatDuration(value)}
							asValueChanges={(value) => setScrubMs(value)}
							onValueChange={(value) => commitSeek(value)}
							data-flx="voice.music-menu.seek-slider"
						/>
						<div className={styles.progressTimes} data-flx="voice.music-menu.progress-times">
							<span data-flx="voice.music-menu.span">{formatDuration(scrubMs ?? positionMs)}</span>
							<span data-flx="voice.music-menu.span--2">{formatDuration(durationMs)}</span>
						</div>
					</>
				) : (
					<div className={styles.trackMeta} data-flx="voice.music-menu.track-meta--2">
						{i18n._(NOTHING_PLAYING_DESCRIPTOR)}
					</div>
				)}
				{canControl && (
					<div className={styles.transport} data-flx="voice.music-menu.transport">
						<button
							type="button"
							className={clsx(styles.iconButton, state?.shuffle && styles.active)}
							disabled={busy || !hasSession}
							onClick={() => run(() => GuildMusicCommands.updateModes(channelId, {shuffle: !state?.shuffle}))}
							aria-label={i18n._(SHUFFLE_DESCRIPTOR)}
							aria-pressed={state?.shuffle ?? false}
							data-flx="voice.music-menu.icon-button.run"
						>
							<ShuffleIcon size={18} data-flx="voice.music-menu.shuffle-icon" />
						</button>
						<button
							type="button"
							className={styles.iconButton}
							disabled={busy || !hasSession}
							onClick={() => run(() => GuildMusicCommands.transport(channelId, 'previous'))}
							aria-label={i18n._(PREVIOUS_DESCRIPTOR)}
							data-flx="voice.music-menu.icon-button.run--2"
						>
							<SkipBackIcon size={20} weight="fill" data-flx="voice.music-menu.skip-back-icon" />
						</button>
						<button
							type="button"
							className={clsx(styles.iconButton, styles.primary)}
							disabled={busy || !hasSession}
							onClick={() => run(() => GuildMusicCommands.transport(channelId, isPlaying ? 'pause' : 'resume'))}
							aria-label={i18n._(isPlaying ? PAUSE_DESCRIPTOR : PLAY_DESCRIPTOR)}
							data-flx="voice.music-menu.icon-button.run--3"
						>
							{isPlaying ? (
								<PauseIcon size={22} weight="fill" data-flx="voice.music-menu.pause-icon" />
							) : (
								<PlayIcon size={22} weight="fill" data-flx="voice.music-menu.play-icon" />
							)}
						</button>
						<button
							type="button"
							className={styles.iconButton}
							disabled={busy || !hasSession}
							onClick={() => run(() => GuildMusicCommands.next(channelId))}
							aria-label={i18n._(NEXT_DESCRIPTOR)}
							data-flx="voice.music-menu.icon-button.run--4"
						>
							<SkipForwardIcon size={20} weight="fill" data-flx="voice.music-menu.skip-forward-icon" />
						</button>
						<button
							type="button"
							className={clsx(styles.iconButton, repeat !== 'off' && styles.active)}
							disabled={busy || !hasSession}
							onClick={cycleRepeat}
							aria-label={i18n._(REPEAT_DESCRIPTOR)}
							data-flx="voice.music-menu.icon-button.cycle-repeat"
						>
							{repeat === 'one' ? (
								<RepeatOnceIcon size={18} data-flx="voice.music-menu.repeat-once-icon" />
							) : (
								<RepeatIcon size={18} data-flx="voice.music-menu.repeat-icon" />
							)}
						</button>
						<button
							type="button"
							className={styles.iconButton}
							disabled={busy || !hasSession}
							onClick={() => run(() => GuildMusicCommands.transport(channelId, 'stop'))}
							aria-label={i18n._(STOP_DESCRIPTOR)}
							data-flx="voice.music-menu.icon-button.run--5"
						>
							<StopIcon size={18} weight="fill" data-flx="voice.music-menu.stop-icon" />
						</button>
					</div>
				)}
			</div>

			{error && (
				<div className={styles.error} data-flx="voice.music-menu.error">
					{error}
				</div>
			)}

			{view === 'navidrome' ? (
				<NavidromeBrowser
					guildId={guildId}
					onBack={() => setView('main')}
					onAdded={() => void GuildMusicCommands.list(guildId).then(setLibrary)}
					data-flx="voice.music-menu.navidrome-browser"
				/>
			) : view === 'songs' ? (
				<div className={styles.body} data-flx="voice.music-menu.songs-body">
					<div className={styles.sectionHeader} data-flx="voice.music-menu.songs-header">
						<button
							type="button"
							className={styles.iconButton}
							onClick={() => setView('main')}
							aria-label={i18n._(BACK_DESCRIPTOR)}
							data-flx="voice.music-menu.songs-back"
						>
							<CaretLeftIcon size={16} weight="bold" data-flx="voice.music-menu.caret-left-icon" />
						</button>
						<span className={styles.sectionTitle} data-flx="voice.music-menu.songs-title">
							{i18n._(LIBRARY_DESCRIPTOR)}
						</span>
						<span className={styles.sectionActions} data-flx="voice.music-menu.songs-actions">
							{canAdd && (
								<button
									type="button"
									className={styles.textButton}
									disabled={busy}
									onClick={handleAdd}
									data-flx="voice.music-menu.text-button.add"
								>
									<PlusIcon size={14} weight="bold" data-flx="voice.music-menu.plus-icon" />{' '}
									{i18n._(ADD_SONG_DESCRIPTOR)}
								</button>
							)}
						</span>
					</div>
					{tracks.length === 0 && library != null && (
						<div className={styles.empty} data-flx="voice.music-menu.empty">
							{i18n._(EMPTY_LIBRARY_DESCRIPTOR)}
						</div>
					)}
					<ul className={styles.list} data-flx="voice.music-menu.list">
						{tracks.map((track, index) => (
							<li
								key={track.id}
								className={clsx(styles.row, current?.id === track.id && styles.rowCurrent)}
								data-flx="voice.music-menu.row"
							>
								<button
									type="button"
									className={styles.rowMain}
									disabled={busy || !canControl}
									onClick={() =>
										run(() =>
											GuildMusicCommands.play(channelId, {trackIds: tracks.map((t) => t.id), startIndex: index}),
										)
									}
									data-flx="voice.music-menu.row-main.run.button"
								>
									<span className={styles.rowTitle} data-flx="voice.music-menu.row-title">
										{track.name}
									</span>
									<span className={styles.rowMeta} data-flx="voice.music-menu.row-meta">
										{track.artist ? `${track.artist} · ` : ''}
										{formatDuration(track.duration_ms)}
									</span>
								</button>
								{canManage && (
									<button
										type="button"
										className={styles.iconButton}
										disabled={busy}
										onClick={() => handleDelete(track)}
										aria-label={i18n._(DELETE_DESCRIPTOR)}
										data-flx="voice.music-menu.icon-button.delete"
									>
										<TrashIcon size={16} data-flx="voice.music-menu.trash-icon" />
									</button>
								)}
							</li>
						))}
					</ul>
				</div>
			) : (
				<div className={styles.body} data-flx="voice.music-menu.body">
					<div className={styles.sectionHeader} data-flx="voice.music-menu.section-header">
						<span className={styles.sectionTitle} data-flx="voice.music-menu.section-title">
							{i18n._(SOURCES_DESCRIPTOR)}
						</span>
						<span className={styles.sectionActions} data-flx="voice.music-menu.section-actions">
							<button
								type="button"
								className={styles.textButton}
								onClick={() => setView('songs')}
								data-flx="voice.music-menu.text-button.songs"
							>
								{i18n._(LIBRARY_DESCRIPTOR)}
								<CaretRightIcon size={12} weight="bold" data-flx="voice.music-menu.caret-right-icon" />
							</button>
							{canUseNavidrome && (
								<button
									type="button"
									className={styles.textButton}
									onClick={() => setView('navidrome')}
									data-flx="voice.music-menu.text-button.navidrome"
								>
									{i18n._(NAVIDROME_DESCRIPTOR)}
									<CaretRightIcon size={12} weight="bold" data-flx="voice.music-menu.caret-right-icon--2" />
								</button>
							)}
						</span>
					</div>
					<ul className={styles.list} data-flx="voice.music-menu.sources-list">
						{sourceItems.map((item) => {
							const selected = selectedKeys.includes(item.key);
							return (
								<li
									key={item.key}
									className={clsx(styles.row, selected && styles.rowCurrent)}
									data-flx="voice.music-menu.source-row"
								>
									<button
										type="button"
										className={styles.sourceMain}
										aria-pressed={selected}
										onClick={() => MusicSession.toggleSource(guildId, item.key)}
										data-flx="voice.music-menu.source-toggle"
									>
										<span
											className={clsx(styles.checkbox, selected && styles.checkboxOn)}
											aria-hidden="true"
											data-flx="voice.music-menu.source-checkbox"
										>
											{selected && <CheckIcon size={12} weight="bold" data-flx="voice.music-menu.check-icon" />}
										</span>
										<span className={styles.sourceText} data-flx="voice.music-menu.source-text">
											<span className={styles.rowTitle} data-flx="voice.music-menu.source-title">
												{item.title}
											</span>
											<span className={styles.rowMeta} data-flx="voice.music-menu.source-meta">
												{item.meta}
											</span>
										</span>
									</button>
								</li>
							);
						})}
					</ul>
					<div className={styles.playRow} data-flx="voice.music-menu.play-row">
						<button
							type="button"
							className={styles.playButton}
							disabled={busy || !canControl || selectedKeys.length === 0}
							onClick={() => playSelected(false)}
							data-flx="voice.music-menu.play-selected"
						>
							<PlayIcon size={16} weight="fill" data-flx="voice.music-menu.play-selected-icon" />
							{i18n._(PLAY_SELECTED_DESCRIPTOR)}
						</button>
						<button
							type="button"
							className={clsx(styles.playButton, styles.playButtonSecondary)}
							disabled={busy || !canControl || selectedKeys.length === 0}
							onClick={() => playSelected(true)}
							data-flx="voice.music-menu.shuffle-selected"
						>
							<ShuffleIcon size={16} weight="bold" data-flx="voice.music-menu.shuffle-selected-icon" />
							{i18n._(SHUFFLE_SELECTED_DESCRIPTOR)}
						</button>
					</div>
					<div className={styles.hint} data-flx="voice.music-menu.sources-hint">
						{selectedKeys.length === 0
							? i18n._(PICK_SOURCES_DESCRIPTOR)
							: i18n._(SELECTED_COUNT_DESCRIPTOR, {count: selectedKeys.length})}
					</div>
				</div>
			)}
		</div>
	);
});
