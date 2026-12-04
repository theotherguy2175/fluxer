// SPDX-License-Identifier: AGPL-3.0-or-later

import {GenericErrorModal} from '@app/features/app/components/alerts/GenericErrorModal';
import * as GuildMusicCommands from '@app/features/expressions/commands/GuildMusicCommands';
// Shares the soundboard tab's stylesheet on purpose: same card, hints and save row, so the settings tabs read as siblings.
import styles from '@app/features/guild/components/modals/guild_tabs/GuildSoundboardTab.module.css';
import Permission from '@app/features/permissions/state/Permission';
import {Logger} from '@app/features/platform/utils/AppLogger';
import {failureValidationErrors} from '@app/features/platform/utils/ResponseInspection';
import {Button} from '@app/features/ui/button/Button';
import * as ModalCommands from '@app/features/ui/commands/ModalCommands';
import {modal} from '@app/features/ui/commands/ModalCommands';
import {Combobox, type ComboboxOption} from '@app/features/ui/components/form/FormCombobox';
import {Switch} from '@app/features/ui/components/form/FormSwitch';
import {Spinner} from '@app/features/ui/components/Spinner';
import {Permissions} from '@fluxer/constants/src/ChannelConstants';
import type {MusicNavidromeAddPermission} from '@fluxer/constants/src/MusicConstants';
import type {GuildMusicSettingsResponse} from '@fluxer/schema/src/domains/guild/GuildMusicSchemas';
import {msg} from '@lingui/core/macro';
import {Trans, useLingui} from '@lingui/react/macro';
import {WarningCircleIcon} from '@phosphor-icons/react';
import {observer} from 'mobx-react-lite';
import type React from 'react';
import {useCallback, useEffect, useMemo, useState} from 'react';

const logger = new Logger('GuildMusicTab');

const NOT_AVAILABLE_DESCRIPTOR = msg({
	message:
		'No Navidrome server is connected for this community. An instance admin needs to connect one and allow this community to use it.',
	comment:
		'Notice at the top of the community music settings tab when no Navidrome server is available to this community.',
});
const FAILED_TO_SAVE_DESCRIPTOR = msg({
	message: 'Could not save music settings',
	comment: 'Title of the error dialog shown when saving community music settings fails.',
});
const ADD_MANAGE_GUILD_DESCRIPTOR = msg({
	message: 'Only people who can manage the community',
	comment: 'Option for who may add songs from Navidrome: members with the Manage Community permission.',
});
const ADD_MANAGE_EXPRESSIONS_DESCRIPTOR = msg({
	message: 'People who can manage expressions',
	comment: 'Option for who may add songs from Navidrome: members with the Manage Expressions permission.',
});
const ADD_CREATE_EXPRESSIONS_DESCRIPTOR = msg({
	message: 'People who can create expressions',
	comment: 'Option for who may add songs from Navidrome: members with the Create Expressions permission.',
});
const WHO_CAN_ADD_DESCRIPTOR = msg({
	message: 'Who can use Navidrome',
	comment:
		'Label of the setting that picks who may browse, add and play songs from the Navidrome server in this community.',
});

interface Draft {
	enabled: boolean;
	addPermission: MusicNavidromeAddPermission;
}

function draftFrom(settings: GuildMusicSettingsResponse): Draft {
	return {enabled: settings.navidrome_enabled, addPermission: settings.navidrome_add_permission};
}

const GuildMusicTab: React.FC<{guildId: string}> = observer(function GuildMusicTab({guildId}) {
	const {i18n} = useLingui();
	const canManageGuild = Permission.can(Permissions.MANAGE_GUILD, {guildId});
	const [settings, setSettings] = useState<GuildMusicSettingsResponse | null>(null);
	const [draft, setDraft] = useState<Draft | null>(null);
	const [status, setStatus] = useState<'pending' | 'success' | 'error'>('pending');
	const [saving, setSaving] = useState(false);

	const load = useCallback(async () => {
		setStatus('pending');
		try {
			const response = await GuildMusicCommands.getSettings(guildId);
			setSettings(response);
			setDraft(draftFrom(response));
			setStatus('success');
		} catch (error) {
			logger.error(`Failed to load music settings for guild ${guildId}`, error);
			setStatus('error');
		}
	}, [guildId]);

	useEffect(() => {
		void load();
	}, [load]);

	const addOptions = useMemo<ReadonlyArray<ComboboxOption<MusicNavidromeAddPermission>>>(
		() => [
			{value: 'manage_guild', label: i18n._(ADD_MANAGE_GUILD_DESCRIPTOR)},
			{value: 'manage_expressions', label: i18n._(ADD_MANAGE_EXPRESSIONS_DESCRIPTOR)},
			{value: 'create_expressions', label: i18n._(ADD_CREATE_EXPRESSIONS_DESCRIPTOR)},
		],
		[i18n],
	);

	const dirty = settings !== null && draft !== null && JSON.stringify(draft) !== JSON.stringify(draftFrom(settings));

	const handleSave = useCallback(async () => {
		if (!draft || saving) return;
		setSaving(true);
		try {
			const response = await GuildMusicCommands.updateSettings(guildId, {
				navidrome_enabled: draft.enabled,
				navidrome_add_permission: draft.addPermission,
			});
			setSettings(response);
			setDraft(draftFrom(response));
		} catch (error) {
			logger.error(`Failed to save music settings for guild ${guildId}`, error);
			const details = failureValidationErrors(error)
				?.map((entry) => entry.message)
				.join(' ');
			ModalCommands.push(
				modal(() => (
					<GenericErrorModal
						title={i18n._(FAILED_TO_SAVE_DESCRIPTOR)}
						message={details && details.length > 0 ? details : error instanceof Error ? error.message : ''}
						data-flx="guild.guild-tabs.guild-music-tab.save-error-modal"
					/>
				)),
			);
		} finally {
			setSaving(false);
		}
	}, [draft, saving, guildId, i18n]);

	if (status === 'pending' || !draft || !settings) {
		return (
			<div className={styles.container} data-flx="guild.guild-tabs.guild-music-tab.container">
				{status === 'error' ? (
					<div className={styles.notice} data-flx="guild.guild-tabs.guild-music-tab.error-notice">
						<p className={styles.noticeText} data-flx="guild.guild-tabs.guild-music-tab.notice-text">
							<Trans>Music settings could not be loaded.</Trans>
						</p>
						<Button type="button" small onClick={() => void load()} data-flx="guild.guild-tabs.guild-music-tab.retry">
							<Trans>Retry</Trans>
						</Button>
					</div>
				) : (
					<div className={styles.spinnerContainer} data-flx="guild.guild-tabs.guild-music-tab.spinner-container">
						<Spinner data-flx="guild.guild-tabs.guild-music-tab.spinner" />
					</div>
				)}
			</div>
		);
	}

	const unavailable = !settings.instance_navidrome_available;
	const readOnly = !canManageGuild || unavailable;

	return (
		<div className={styles.container} data-flx="guild.guild-tabs.guild-music-tab.container">
			{unavailable && (
				<div className={styles.notice} data-flx="guild.guild-tabs.guild-music-tab.unavailable-notice">
					<p className={styles.noticeText} data-flx="guild.guild-tabs.guild-music-tab.unavailable-notice-text">
						<WarningCircleIcon size={32} weight="fill" data-flx="guild.guild-tabs.guild-music-tab.warning-icon" />
						{i18n._(NOT_AVAILABLE_DESCRIPTOR)}
					</p>
				</div>
			)}
			<div className={styles.limitsSection} data-flx="guild.guild-tabs.guild-music-tab.section">
				<div className={styles.limitsHeader} data-flx="guild.guild-tabs.guild-music-tab.header">
					<h3 className={styles.limitsTitle} data-flx="guild.guild-tabs.guild-music-tab.title">
						<Trans>Navidrome</Trans>
					</h3>
					<p className={styles.limitsHint} data-flx="guild.guild-tabs.guild-music-tab.hint">
						<Trans>
							Connect this community to the instance's Navidrome music server so members can add songs from it to the
							music library. Songs stay on the music server and are streamed from there. Requires Manage Community.
						</Trans>
					</p>
				</div>
				<Switch
					value={draft.enabled}
					onChange={(value) => setDraft((current) => (current ? {...current, enabled: value} : current))}
					disabled={readOnly}
					label={<Trans>Enable Navidrome in this community</Trans>}
					description={
						<Trans>
							Adds Navidrome to the music menu in voice channels: browse and add songs, and play its playlists or a
							random mix.
						</Trans>
					}
					data-flx="guild.guild-tabs.guild-music-tab.enabled-switch"
				/>
				<Combobox<MusicNavidromeAddPermission>
					label={i18n._(WHO_CAN_ADD_DESCRIPTOR)}
					options={addOptions}
					value={draft.addPermission}
					onChange={(value) => setDraft((current) => (current ? {...current, addPermission: value} : current))}
					disabled={readOnly}
					data-flx="guild.guild-tabs.guild-music-tab.add-permission"
				/>
				{canManageGuild && (
					<div className={styles.limitsActions} data-flx="guild.guild-tabs.guild-music-tab.actions">
						<Button
							type="button"
							small
							disabled={!dirty || unavailable}
							submitting={saving}
							onClick={() => void handleSave()}
							data-flx="guild.guild-tabs.guild-music-tab.save-button"
						>
							<Trans>Save changes</Trans>
						</Button>
					</div>
				)}
			</div>
		</div>
	);
});

export default GuildMusicTab;
