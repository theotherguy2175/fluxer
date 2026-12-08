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
import {Input} from '@app/features/ui/components/form/FormInput';
import {Switch} from '@app/features/ui/components/form/FormSwitch';
import {Spinner} from '@app/features/ui/components/Spinner';
import {Permissions} from '@fluxer/constants/src/ChannelConstants';
import type {MusicNavidromeAddPermission} from '@fluxer/constants/src/MusicConstants';
import type {
	GuildMusicSettingsResponse,
	NavidromeTestResponse,
} from '@fluxer/schema/src/domains/guild/GuildMusicSchemas';
import {msg} from '@lingui/core/macro';
import {Trans, useLingui} from '@lingui/react/macro';
import {CheckCircleIcon, WarningCircleIcon} from '@phosphor-icons/react';
import {observer} from 'mobx-react-lite';
import type React from 'react';
import {useCallback, useEffect, useMemo, useState} from 'react';

const logger = new Logger('GuildMusicTab');

const FAILED_TO_SAVE_DESCRIPTOR = msg({
	message: 'Could not save music settings',
	comment: 'Title of the error dialog shown when saving community music settings fails.',
});
const ADD_MANAGE_GUILD_DESCRIPTOR = msg({
	message: 'Only people who can manage the community',
	comment: 'Option for who may use Navidrome: members with the Manage Community permission.',
});
const ADD_MANAGE_EXPRESSIONS_DESCRIPTOR = msg({
	message: 'People who can manage expressions',
	comment: 'Option for who may use Navidrome: members with the Manage Expressions permission.',
});
const ADD_CREATE_EXPRESSIONS_DESCRIPTOR = msg({
	message: 'People who can create expressions',
	comment: 'Option for who may use Navidrome: members with the Create Expressions permission.',
});
const WHO_CAN_ADD_DESCRIPTOR = msg({
	message: 'Who can use Navidrome',
	comment:
		'Label of the setting that picks who may browse, add and play songs from the Navidrome server in this community.',
});
const SERVER_ADDRESS_DESCRIPTOR = msg({
	message: 'Server address',
	comment: 'Label of the field where the address of the community Navidrome music server is entered.',
});
const SERVER_ADDRESS_PLACEHOLDER_DESCRIPTOR = msg({
	message: 'https://music.example.com',
	comment: 'Example address shown inside the Navidrome server address field.',
});
const USERNAME_DESCRIPTOR = msg({
	message: 'Username',
	comment: 'Label of the Navidrome username field in the community music settings.',
});
const PASSWORD_DESCRIPTOR = msg({
	message: 'Password',
	comment: 'Label of the Navidrome password field in the community music settings.',
});
const PASSWORD_SAVED_PLACEHOLDER_DESCRIPTOR = msg({
	message: 'Saved. Type a new one to replace it.',
	comment: 'Placeholder of the Navidrome password field when a password is already stored.',
});
const PASSWORD_REQUIRED_DESCRIPTOR = msg({
	message: 'Enter the password again when you change the server address.',
	comment: 'Validation message under the Navidrome password field after the server address was changed.',
});
const TEST_CONNECTION_DESCRIPTOR = msg({
	message: 'Test connection',
	comment: 'Button that checks the Navidrome address and login without saving them.',
});
const DISCONNECT_DESCRIPTOR = msg({
	message: 'Disconnect',
	comment: 'Button that removes the connected Navidrome server and forgets its login.',
});
const CONNECTED_TO_DESCRIPTOR = msg({
	message: 'Connected to {server}.',
	comment: 'Shown after a successful Navidrome connection test. {server} is the server software and version.',
});
const TEST_ERROR_INVALID_URL_DESCRIPTOR = msg({
	message: 'That is not a valid address. Use something like https://music.example.com.',
	comment: 'Shown when the Navidrome address entered is not a valid http or https address.',
});
const TEST_ERROR_BLOCKED_DESCRIPTOR = msg({
	message:
		'That address is not allowed. The server must be reachable on the public internet, unless the instance admin has allowed this host.',
	comment:
		'Shown when the Navidrome address points somewhere the instance does not allow, such as a private network address.',
});
const TEST_ERROR_UNREACHABLE_DESCRIPTOR = msg({
	message: 'Could not reach that server. Check the address and that Navidrome is running.',
	comment: 'Shown when a Navidrome connection test could not reach the server.',
});
const TEST_ERROR_AUTH_DESCRIPTOR = msg({
	message: 'The server answered, but the username or password was refused.',
	comment: 'Shown when Navidrome rejected the username or password in a connection test.',
});
const TEST_ERROR_NO_PASSWORD_DESCRIPTOR = msg({
	message: 'Enter the password to test this connection.',
	comment: 'Shown when a Navidrome connection test was started without a password.',
});

interface Draft {
	defaultShuffle: boolean;
	enabled: boolean;
	addPermission: MusicNavidromeAddPermission;
	url: string;
	username: string;
	password: string;
}

function draftFrom(settings: GuildMusicSettingsResponse): Draft {
	return {
		defaultShuffle: settings.default_shuffle,
		enabled: settings.navidrome_enabled,
		addPermission: settings.navidrome_add_permission,
		url: settings.navidrome_url ?? '',
		username: settings.navidrome_username ?? '',
		password: '',
	};
}

const GuildMusicTab: React.FC<{guildId: string}> = observer(function GuildMusicTab({guildId}) {
	const {i18n} = useLingui();
	const canManageGuild = Permission.can(Permissions.MANAGE_GUILD, {guildId});
	const [settings, setSettings] = useState<GuildMusicSettingsResponse | null>(null);
	const [draft, setDraft] = useState<Draft | null>(null);
	const [status, setStatus] = useState<'pending' | 'success' | 'error'>('pending');
	const [saving, setSaving] = useState(false);
	const [testing, setTesting] = useState(false);
	const [testResult, setTestResult] = useState<NavidromeTestResponse | null>(null);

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

	const showError = useCallback(
		(error: unknown) => {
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
		},
		[i18n],
	);

	const update = (patch: Partial<Draft>) => {
		setTestResult(null);
		setDraft((current) => (current ? {...current, ...patch} : current));
	};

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

	const connected = settings.navidrome_url != null && settings.navidrome_password_set;
	const urlChanged = draft.url.trim() !== (settings.navidrome_url ?? '');
	const passwordNeeded =
		urlChanged && draft.url.trim() !== '' && draft.password === '' && settings.navidrome_password_set;
	const usernameChanged = draft.username.trim() !== (settings.navidrome_username ?? '');
	const dirty =
		urlChanged ||
		usernameChanged ||
		draft.password !== '' ||
		draft.enabled !== settings.navidrome_enabled ||
		draft.defaultShuffle !== settings.default_shuffle ||
		draft.addPermission !== settings.navidrome_add_permission;
	const readOnly = !canManageGuild;
	const canTest = draft.url.trim() !== '' && draft.username.trim() !== '' && !readOnly;
	const willBeConnected =
		draft.url.trim() !== '' && draft.username.trim() !== '' && (draft.password !== '' || (connected && !urlChanged));

	const handleSave = async () => {
		if (saving || passwordNeeded) return;
		setSaving(true);
		try {
			const patch: Parameters<typeof GuildMusicCommands.updateSettings>[1] = {
				navidrome_enabled: willBeConnected ? draft.enabled : false,
				navidrome_add_permission: draft.addPermission,
				default_shuffle: draft.defaultShuffle,
			};
			if (urlChanged) patch.navidrome_url = draft.url.trim() === '' ? null : draft.url.trim();
			if (usernameChanged) patch.navidrome_username = draft.username.trim() || null;
			if (draft.password !== '') patch.navidrome_password = draft.password;
			const response = await GuildMusicCommands.updateSettings(guildId, patch);
			setSettings(response);
			setDraft(draftFrom(response));
			setTestResult(null);
		} catch (error) {
			logger.error(`Failed to save music settings for guild ${guildId}`, error);
			showError(error);
		} finally {
			setSaving(false);
		}
	};

	const handleTest = async () => {
		if (testing || !canTest) return;
		setTesting(true);
		try {
			setTestResult(
				await GuildMusicCommands.testNavidrome(guildId, {
					url: draft.url.trim(),
					username: draft.username.trim(),
					password: draft.password === '' ? null : draft.password,
				}),
			);
		} catch (error) {
			logger.error(`Failed to test Navidrome connection for guild ${guildId}`, error);
			setTestResult({ok: false, server: null, error: 'unreachable'});
		} finally {
			setTesting(false);
		}
	};

	const handleDisconnect = async () => {
		if (saving) return;
		setSaving(true);
		try {
			const response = await GuildMusicCommands.updateSettings(guildId, {navidrome_url: null});
			setSettings(response);
			setDraft(draftFrom(response));
			setTestResult(null);
		} catch (error) {
			logger.error(`Failed to disconnect Navidrome for guild ${guildId}`, error);
			showError(error);
		} finally {
			setSaving(false);
		}
	};

	const testMessage = (result: NavidromeTestResponse): string => {
		if (result.ok) return i18n._(CONNECTED_TO_DESCRIPTOR, {server: result.server ?? 'Navidrome'});
		switch (result.error) {
			case 'invalid_url':
				return i18n._(TEST_ERROR_INVALID_URL_DESCRIPTOR);
			case 'blocked':
				return i18n._(TEST_ERROR_BLOCKED_DESCRIPTOR);
			case 'auth_failed':
				return i18n._(TEST_ERROR_AUTH_DESCRIPTOR);
			case 'no_password':
				return i18n._(TEST_ERROR_NO_PASSWORD_DESCRIPTOR);
			default:
				return i18n._(TEST_ERROR_UNREACHABLE_DESCRIPTOR);
		}
	};

	return (
		<div className={styles.container} data-flx="guild.guild-tabs.guild-music-tab.container">
			<div className={styles.limitsSection} data-flx="guild.guild-tabs.guild-music-tab.section">
				<div className={styles.limitsHeader} data-flx="guild.guild-tabs.guild-music-tab.header">
					<h3 className={styles.limitsTitle} data-flx="guild.guild-tabs.guild-music-tab.title">
						<Trans>Navidrome</Trans>
					</h3>
					<p className={styles.limitsHint} data-flx="guild.guild-tabs.guild-music-tab.hint">
						<Trans>
							Connect this community to a Navidrome music server so members can add its songs to the music library and
							play its playlists in voice channels. Songs stay on your server and are streamed from there. Use a
							dedicated read-only Navidrome account. Requires Manage Community.
						</Trans>
					</p>
				</div>
				<Input
					type="url"
					label={i18n._(SERVER_ADDRESS_DESCRIPTOR)}
					placeholder={i18n._(SERVER_ADDRESS_PLACEHOLDER_DESCRIPTOR)}
					value={draft.url}
					disabled={readOnly}
					autoComplete="off"
					onChange={(event) => update({url: event.currentTarget.value})}
					data-flx="guild.guild-tabs.guild-music-tab.url-input"
				/>
				<div className={styles.limitsGrid} data-flx="guild.guild-tabs.guild-music-tab.credentials-grid">
					<Input
						type="text"
						label={i18n._(USERNAME_DESCRIPTOR)}
						value={draft.username}
						disabled={readOnly}
						autoComplete="off"
						onChange={(event) => update({username: event.currentTarget.value})}
						data-flx="guild.guild-tabs.guild-music-tab.username-input"
					/>
					<Input
						type="password"
						label={i18n._(PASSWORD_DESCRIPTOR)}
						placeholder={settings.navidrome_password_set ? i18n._(PASSWORD_SAVED_PLACEHOLDER_DESCRIPTOR) : undefined}
						value={draft.password}
						disabled={readOnly}
						autoComplete="new-password"
						error={passwordNeeded ? i18n._(PASSWORD_REQUIRED_DESCRIPTOR) : undefined}
						onChange={(event) => update({password: event.currentTarget.value})}
						data-flx="guild.guild-tabs.guild-music-tab.password-input"
					/>
				</div>
				{testResult && (
					<p
						className={testResult.ok ? styles.limitsHint : styles.noticeText}
						role="status"
						data-flx="guild.guild-tabs.guild-music-tab.test-result"
					>
						{testResult.ok ? (
							<CheckCircleIcon size={18} weight="fill" data-flx="guild.guild-tabs.guild-music-tab.test-ok-icon" />
						) : (
							<WarningCircleIcon size={18} weight="fill" data-flx="guild.guild-tabs.guild-music-tab.test-error-icon" />
						)}{' '}
						<span>{testMessage(testResult)}</span>
					</p>
				)}
				<Switch
					value={draft.enabled && willBeConnected}
					onChange={(value) => update({enabled: value})}
					disabled={readOnly || !willBeConnected}
					label={<Trans>Enable Navidrome in this community</Trans>}
					description={
						<Trans>
							Adds Navidrome to the music menu in voice channels: browse and add songs, and play its playlists or a
							random mix.
						</Trans>
					}
					data-flx="guild.guild-tabs.guild-music-tab.enabled-switch"
				/>
				<Switch
					value={draft.defaultShuffle}
					onChange={(value) => update({defaultShuffle: value})}
					disabled={readOnly}
					label={<Trans>Shuffle by default</Trans>}
					description={
						<Trans>
							Pressing Play in the music menu starts the queue shuffled. The Shuffle button always shuffles.
						</Trans>
					}
					data-flx="guild.guild-tabs.guild-music-tab.default-shuffle-switch"
				/>
				<Combobox<MusicNavidromeAddPermission>
					label={i18n._(WHO_CAN_ADD_DESCRIPTOR)}
					options={addOptions}
					value={draft.addPermission}
					onChange={(value) => update({addPermission: value})}
					disabled={readOnly}
					data-flx="guild.guild-tabs.guild-music-tab.add-permission"
				/>
				{canManageGuild && (
					<div className={styles.limitsActions} data-flx="guild.guild-tabs.guild-music-tab.actions">
						{connected && (
							<Button
								type="button"
								small
								variant="secondary"
								disabled={saving}
								onClick={() => void handleDisconnect()}
								data-flx="guild.guild-tabs.guild-music-tab.disconnect-button"
							>
								{i18n._(DISCONNECT_DESCRIPTOR)}
							</Button>
						)}
						<Button
							type="button"
							small
							variant="secondary"
							disabled={!canTest}
							submitting={testing}
							onClick={() => void handleTest()}
							data-flx="guild.guild-tabs.guild-music-tab.test-button"
						>
							{i18n._(TEST_CONNECTION_DESCRIPTOR)}
						</Button>
						<Button
							type="button"
							small
							disabled={!dirty || passwordNeeded}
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
