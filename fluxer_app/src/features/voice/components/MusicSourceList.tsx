// SPDX-License-Identifier: AGPL-3.0-or-later

import styles from '@app/features/voice/components/MusicMenu.module.css';
import MusicSession from '@app/features/voice/state/MusicSession';
import {msg} from '@lingui/core/macro';
import {useLingui} from '@lingui/react/macro';
import {CaretDownIcon, CaretRightIcon, CheckIcon, MinusIcon, PlusIcon, TrashIcon} from '@phosphor-icons/react';
import {clsx} from 'clsx';
import {observer} from 'mobx-react-lite';
import {useEffect, useState} from 'react';

const CONFIRM_DELETE_TIMEOUT_MS = 4000;

const SELECT_ALL_DESCRIPTOR = msg({
	message: 'Select all in {group}',
	comment: 'Accessible label of the tick box on a music source group header that ticks or clears every source in it.',
});
const DELETE_PLAYLIST_DESCRIPTOR = msg({
	message: 'Delete playlist',
	comment: 'Button that deletes a community music playlist. The songs stay in the library.',
});
const CONFIRM_DELETE_DESCRIPTOR = msg({
	message: 'Delete?',
	comment: 'Second-click confirmation shown on a playlist after its delete button was pressed once.',
});
const SELECTED_OF_DESCRIPTOR = msg({
	message: '{selected} of {total}',
	comment: 'Shows how many sources of a group are ticked, for example "2 of 5". Both are numbers.',
});

export interface SourceItem {
	key: string;
	title: string;
	meta: string;
	onDelete?: () => void;
}

export interface SourceGroup {
	id: string;
	title: string;
	items: Array<SourceItem>;
	emptyText?: string;
	action?: {label: string; onClick: () => void};
}

interface MusicSourceListProps {
	guildId: string;
	standalone: Array<SourceItem>;
	groups: Array<SourceGroup>;
	selectedKeys: Array<string>;
	busy: boolean;
}

export const MusicSourceList = observer(function MusicSourceList({
	guildId,
	standalone,
	groups,
	selectedKeys,
	busy,
}: MusicSourceListProps) {
	const {i18n} = useLingui();
	const [confirmDelete, setConfirmDelete] = useState<string | null>(null);

	// A delete needs a second press; if it does not come, forget the first one.
	useEffect(() => {
		if (confirmDelete == null) return;
		const timer = setTimeout(() => setConfirmDelete(null), CONFIRM_DELETE_TIMEOUT_MS);
		return () => clearTimeout(timer);
	}, [confirmDelete]);

	const renderItem = (item: SourceItem) => {
		const selected = selectedKeys.includes(item.key);
		return (
			<li
				key={item.key}
				className={clsx(styles.row, selected && styles.rowCurrent)}
				data-flx="voice.music-source-list.source-row"
			>
				<button
					type="button"
					className={styles.sourceMain}
					aria-pressed={selected}
					onClick={() => MusicSession.toggleSource(guildId, item.key)}
					data-flx="voice.music-source-list.source-toggle"
				>
					<span
						className={clsx(styles.checkbox, selected && styles.checkboxOn)}
						aria-hidden="true"
						data-flx="voice.music-source-list.source-checkbox"
					>
						{selected && <CheckIcon size={12} weight="bold" data-flx="voice.music-source-list.check-icon" />}
					</span>
					<span className={styles.sourceText} data-flx="voice.music-source-list.source-text">
						<span className={styles.rowTitle} data-flx="voice.music-source-list.source-title">
							{item.title}
						</span>
						<span className={styles.rowMeta} data-flx="voice.music-source-list.source-meta">
							{item.meta}
						</span>
					</span>
				</button>
				{item.onDelete &&
					(confirmDelete === item.key ? (
						<button
							type="button"
							className={styles.textButton}
							disabled={busy}
							onClick={() => {
								setConfirmDelete(null);
								item.onDelete?.();
							}}
							data-flx="voice.music-source-list.confirm-delete"
						>
							{i18n._(CONFIRM_DELETE_DESCRIPTOR)}
						</button>
					) : (
						<button
							type="button"
							className={styles.iconButton}
							disabled={busy}
							onClick={() => setConfirmDelete(item.key)}
							aria-label={i18n._(DELETE_PLAYLIST_DESCRIPTOR)}
							data-flx="voice.music-source-list.delete-playlist"
						>
							<TrashIcon size={16} data-flx="voice.music-source-list.trash-icon" />
						</button>
					))}
			</li>
		);
	};

	return (
		<ul className={styles.list} data-flx="voice.music-source-list.list">
			{standalone.map(renderItem)}
			{groups.map((group) => {
				const keys = group.items.map((item) => item.key);
				const selectedCount = keys.filter((key) => selectedKeys.includes(key)).length;
				const allSelected = keys.length > 0 && selectedCount === keys.length;
				const partial = selectedCount > 0 && !allSelected;
				const collapsed = MusicSession.isGroupCollapsed(guildId, group.id);
				return (
					<li key={group.id} className={styles.group} data-flx="voice.music-source-list.group">
						<div className={styles.groupHeader} data-flx="voice.music-source-list.group-header">
							<button
								type="button"
								className={styles.groupCheck}
								disabled={keys.length === 0}
								aria-pressed={allSelected ? true : partial ? 'mixed' : false}
								aria-label={i18n._(SELECT_ALL_DESCRIPTOR, {group: group.title})}
								onClick={() => MusicSession.setSources(guildId, keys, !allSelected)}
								data-flx="voice.music-source-list.group-select-all"
							>
								<span
									className={clsx(styles.checkbox, (allSelected || partial) && styles.checkboxOn)}
									aria-hidden="true"
									data-flx="voice.music-source-list.group-checkbox"
								>
									{allSelected && (
										<CheckIcon size={12} weight="bold" data-flx="voice.music-source-list.group-check-icon" />
									)}
									{partial && <MinusIcon size={12} weight="bold" data-flx="voice.music-source-list.group-minus-icon" />}
								</span>
							</button>
							<button
								type="button"
								className={styles.groupToggle}
								aria-expanded={!collapsed}
								onClick={() => MusicSession.toggleGroupCollapsed(guildId, group.id)}
								data-flx="voice.music-source-list.group-toggle"
							>
								{collapsed ? (
									<CaretRightIcon size={12} weight="bold" data-flx="voice.music-source-list.group-caret-right" />
								) : (
									<CaretDownIcon size={12} weight="bold" data-flx="voice.music-source-list.group-caret-down" />
								)}
								<span className={styles.groupTitle} data-flx="voice.music-source-list.group-title">
									{group.title}
								</span>
								{keys.length > 0 && (
									<span className={styles.rowMeta} data-flx="voice.music-source-list.group-count">
										{i18n._(SELECTED_OF_DESCRIPTOR, {selected: selectedCount, total: keys.length})}
									</span>
								)}
							</button>
							{group.action && (
								<button
									type="button"
									className={styles.textButton}
									disabled={busy}
									onClick={group.action.onClick}
									data-flx="voice.music-source-list.group-action"
								>
									<PlusIcon size={12} weight="bold" data-flx="voice.music-source-list.group-action-icon" />{' '}
									{group.action.label}
								</button>
							)}
						</div>
						{!collapsed && (
							<ul className={styles.groupList} data-flx="voice.music-source-list.group-list">
								{group.items.map(renderItem)}
								{group.items.length === 0 && group.emptyText && (
									<li className={styles.empty} data-flx="voice.music-source-list.group-empty">
										{group.emptyText}
									</li>
								)}
							</ul>
						)}
					</li>
				);
			})}
		</ul>
	);
});
