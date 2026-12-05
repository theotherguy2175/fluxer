// SPDX-License-Identifier: AGPL-3.0-or-later

import * as GuildMusicCommands from '@app/features/expressions/commands/GuildMusicCommands';
import {Logger} from '@app/features/platform/utils/AppLogger';
import styles from '@app/features/voice/components/NavidromeBrowser.module.css';
import type {
	SubsonicAlbum,
	SubsonicAlbumDetailResponse,
	SubsonicSong,
} from '@fluxer/schema/src/domains/guild/GuildMusicSchemas';
import {msg} from '@lingui/core/macro';
import {useLingui} from '@lingui/react/macro';
import {CaretLeftIcon, PlusIcon} from '@phosphor-icons/react';
import {observer} from 'mobx-react-lite';
import {useCallback, useEffect, useRef, useState} from 'react';

const logger = new Logger('NavidromeBrowser');

const ALBUM_PAGE_SIZE = 30;
const SEARCH_DEBOUNCE_MS = 350;

const BACK_DESCRIPTOR = msg({message: 'Back to library', comment: 'Button that leaves the Navidrome browser.'});
const SEARCH_PLACEHOLDER_DESCRIPTOR = msg({
	message: 'Search Navidrome',
	comment: 'Placeholder of the search box that searches the connected Navidrome music server.',
});
const ADD_ALL_DESCRIPTOR = msg({
	message: 'Add album',
	comment: 'Button that adds every song of an album to the library.',
});
const ADD_SONG_DESCRIPTOR = msg({message: 'Add song', comment: 'Button that adds one Navidrome song to the library.'});
const LOAD_MORE_DESCRIPTOR = msg({message: 'Load more', comment: 'Button that loads more albums.'});
const NO_RESULTS_DESCRIPTOR = msg({message: 'Nothing found', comment: 'Shown when a Navidrome search has no results.'});
const ADDED_DESCRIPTOR = msg({
	message: 'Added {count} to the library',
	comment: 'Confirmation after adding Navidrome songs. {count} is a number.',
});
const SKIPPED_DESCRIPTOR = msg({
	message: '{count} skipped (already added, too long, or an unsupported format)',
	comment: 'Shown after adding Navidrome songs when some were not added. {count} is a number.',
});
const ERROR_DESCRIPTOR = msg({
	message: 'Could not reach the music server.',
	comment: 'Error shown when the Navidrome music server cannot be reached.',
});

type AlbumDetail = SubsonicAlbumDetailResponse;

function formatDuration(ms: number): string {
	const total = Math.max(0, Math.round(ms / 1000));
	return `${Math.floor(total / 60)}:${(total % 60).toString().padStart(2, '0')}`;
}

interface NavidromeBrowserProps {
	guildId: string;
	onBack: () => void;
	onAdded: () => void;
}

export const NavidromeBrowser = observer(function NavidromeBrowser({guildId, onBack, onAdded}: NavidromeBrowserProps) {
	const {i18n} = useLingui();
	const [query, setQuery] = useState('');
	const [albums, setAlbums] = useState<Array<SubsonicAlbum>>([]);
	const [songs, setSongs] = useState<Array<SubsonicSong>>([]);
	const [detail, setDetail] = useState<AlbumDetail | null>(null);
	const [hasMore, setHasMore] = useState(false);
	const [busy, setBusy] = useState(false);
	const [notice, setNotice] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const offsetRef = useRef(0);

	const loadAlbums = useCallback(
		async (reset: boolean) => {
			setError(null);
			try {
				const offset = reset ? 0 : offsetRef.current;
				const {albums: page} = await GuildMusicCommands.navidromeAlbums(guildId, offset);
				offsetRef.current = offset + page.length;
				setAlbums((previous) => (reset ? page : [...previous, ...page]));
				setHasMore(page.length >= ALBUM_PAGE_SIZE);
			} catch (reason) {
				logger.warn('Failed to load Navidrome albums', {reason});
				setError(i18n._(ERROR_DESCRIPTOR));
			}
		},
		[guildId, i18n],
	);

	useEffect(() => {
		const trimmed = query.trim();
		if (trimmed.length === 0) {
			setSongs([]);
			void loadAlbums(true);
			return;
		}
		let cancelled = false;
		const timer = setTimeout(() => {
			GuildMusicCommands.navidromeSearch(guildId, trimmed)
				.then((result) => {
					if (cancelled) return;
					setAlbums(result.albums);
					setSongs(result.songs);
					setHasMore(false);
				})
				.catch((reason) => {
					logger.warn('Navidrome search failed', {reason});
					if (!cancelled) setError(i18n._(ERROR_DESCRIPTOR));
				});
		}, SEARCH_DEBOUNCE_MS);
		return () => {
			cancelled = true;
			clearTimeout(timer);
		};
	}, [query, guildId, loadAlbums, i18n]);

	const openAlbum = useCallback(
		async (albumId: string) => {
			setError(null);
			try {
				setDetail(await GuildMusicCommands.navidromeAlbum(guildId, albumId));
			} catch (reason) {
				logger.warn('Failed to open Navidrome album', {reason});
				setError(i18n._(ERROR_DESCRIPTOR));
			}
		},
		[guildId, i18n],
	);

	const add = useCallback(
		async (songIds: ReadonlyArray<string>) => {
			if (songIds.length === 0) return;
			setBusy(true);
			setError(null);
			setNotice(null);
			try {
				const result = await GuildMusicCommands.navidromeAddTracks(guildId, songIds);
				const parts = [i18n._(ADDED_DESCRIPTOR, {count: result.tracks.length})];
				if (result.skipped.length > 0) parts.push(i18n._(SKIPPED_DESCRIPTOR, {count: result.skipped.length}));
				setNotice(parts.join('. '));
				onAdded();
			} catch (reason) {
				logger.warn('Failed to add Navidrome songs', {reason});
				setError(i18n._(ERROR_DESCRIPTOR));
			} finally {
				setBusy(false);
			}
		},
		[guildId, i18n, onAdded],
	);

	const songRow = (song: SubsonicSong) => (
		<li key={song.id} className={styles.row} data-flx="voice.navidrome-browser.song-row">
			{song.cover_url ? (
				<img
					src={song.cover_url}
					alt=""
					className={styles.cover}
					loading="lazy"
					data-flx="voice.navidrome-browser.cover"
				/>
			) : (
				<div className={styles.cover} data-flx="voice.navidrome-browser.cover-placeholder" />
			)}
			<span className={styles.rowText} data-flx="voice.navidrome-browser.row-text">
				<span className={styles.rowTitle} data-flx="voice.navidrome-browser.row-title">
					{song.title}
				</span>
				<span className={styles.rowMeta} data-flx="voice.navidrome-browser.row-meta">
					{`${song.artist ? `${song.artist} · ` : ''}${formatDuration(song.duration_ms)}`}
				</span>
			</span>
			<button
				type="button"
				className={styles.addButton}
				disabled={busy}
				onClick={() => add([song.id])}
				aria-label={i18n._(ADD_SONG_DESCRIPTOR)}
				data-flx="voice.navidrome-browser.add-song"
			>
				<PlusIcon size={16} weight="bold" data-flx="voice.navidrome-browser.plus-icon" />
			</button>
		</li>
	);

	return (
		<div className={styles.root} data-flx="voice.navidrome-browser.root">
			<div className={styles.toolbar} data-flx="voice.navidrome-browser.toolbar">
				<button
					type="button"
					className={styles.addButton}
					onClick={detail ? () => setDetail(null) : onBack}
					aria-label={i18n._(BACK_DESCRIPTOR)}
					data-flx="voice.navidrome-browser.back"
				>
					<CaretLeftIcon size={16} weight="bold" data-flx="voice.navidrome-browser.caret-left-icon" />
				</button>
				{detail ? (
					<>
						<span className={styles.toolbarTitle} data-flx="voice.navidrome-browser.toolbar-title">
							{detail.album.name}
						</span>
						<button
							type="button"
							className={styles.textButton}
							disabled={busy}
							onClick={() => add(detail.songs.map((song) => song.id))}
							data-flx="voice.navidrome-browser.add-album"
						>
							{i18n._(ADD_ALL_DESCRIPTOR)}
						</button>
					</>
				) : (
					<input
						type="search"
						className={styles.search}
						value={query}
						onChange={(event) => setQuery(event.target.value)}
						placeholder={i18n._(SEARCH_PLACEHOLDER_DESCRIPTOR)}
						data-flx="voice.navidrome-browser.search"
					/>
				)}
			</div>
			{notice && (
				<div className={styles.notice} data-flx="voice.navidrome-browser.notice">
					{notice}
				</div>
			)}
			{error && (
				<div className={styles.error} data-flx="voice.navidrome-browser.error">
					{error}
				</div>
			)}
			<div className={styles.scroll} data-flx="voice.navidrome-browser.scroll">
				{detail ? (
					<ul className={styles.list} data-flx="voice.navidrome-browser.list--detail">
						{detail.songs.map(songRow)}
					</ul>
				) : (
					<>
						<ul className={styles.list} data-flx="voice.navidrome-browser.list">
							{albums.map((album) => (
								<li key={album.id} className={styles.row} data-flx="voice.navidrome-browser.album-row">
									<button
										type="button"
										className={styles.albumButton}
										onClick={() => openAlbum(album.id)}
										data-flx="voice.navidrome-browser.album-open"
									>
										{album.cover_url ? (
											<img
												src={album.cover_url}
												alt=""
												className={styles.cover}
												loading="lazy"
												data-flx="voice.navidrome-browser.album-cover"
											/>
										) : (
											<div className={styles.cover} data-flx="voice.navidrome-browser.album-cover-placeholder" />
										)}
										<span className={styles.rowText} data-flx="voice.navidrome-browser.album-text">
											<span className={styles.rowTitle} data-flx="voice.navidrome-browser.album-title">
												{album.name}
											</span>
											<span className={styles.rowMeta} data-flx="voice.navidrome-browser.album-meta">
												{[album.artist, album.year].filter(Boolean).join(' · ')}
											</span>
										</span>
									</button>
								</li>
							))}
						</ul>
						{songs.length > 0 && (
							<ul className={styles.list} data-flx="voice.navidrome-browser.list--songs">
								{songs.map(songRow)}
							</ul>
						)}
						{albums.length === 0 && songs.length === 0 && query.trim().length > 0 && (
							<div className={styles.empty} data-flx="voice.navidrome-browser.empty">
								{i18n._(NO_RESULTS_DESCRIPTOR)}
							</div>
						)}
						{hasMore && (
							<button
								type="button"
								className={styles.textButton}
								onClick={() => loadAlbums(false)}
								data-flx="voice.navidrome-browser.load-more"
							>
								{i18n._(LOAD_MORE_DESCRIPTOR)}
							</button>
						)}
					</>
				)}
			</div>
		</div>
	);
});
