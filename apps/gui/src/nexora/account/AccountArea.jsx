import PropTypes from 'prop-types';
import React, {useCallback, useEffect, useRef, useState} from 'react';
import classNames from 'classnames';
import Modal from '../../components/modal/modal.jsx';
import {closeModal, openModal, useModal, useT} from '../core';
import shellStyles from '../shell/shell.css';
import styles from './account.css';
import {AVATAR_COLORS, AVATAR_ICONS, getLocalAccount, initialsOf} from './local-account';

const MAX_AVATAR_FILE = 200 * 1024;

const useSession = account => {
    const [session, setSession] = useState(() => account.getSession());
    useEffect(() => {
        setSession(account.getSession());
        return account.subscribe(setSession);
    }, [account]);
    return session;
};

const ignoreClose = () => {};
const ignore = () => {};

const Avatar = ({session, size, testId}) => {
    const px = size || 28;
    const style = {width: px, height: px, fontSize: Math.round(px * 0.46), backgroundColor: session.avatarColor};
    return (
        <span
            className={styles.avatar}
            data-testid={testId}
            style={style}
        >
            {session.avatarDataUrl ? (
                <img
                    alt=""
                    className={styles.avatarImg}
                    src={session.avatarDataUrl}
                />
            ) : (session.avatarIcon || initialsOf(session.displayName))}
        </span>
    );
};

const Field = ({label, children}) => (
    <label className={styles.field}>
        <span className={styles.label}>{label}</span>
        {children}
    </label>
);

const ErrorText = ({error}) => (error ? (
    <div
        className={styles.error}
        data-testid="account-error"
        role="alert"
    >{error}</div>
) : null);

const OkText = ({text}) => (text ? (
    <div
        className={styles.ok}
        data-testid="account-success"
    >{text}</div>
) : null);

// 登录 / 注册弹窗
const LoginDialog = ({account, t}) => {
    const [mode, setMode] = useState(() => (account.hasAccounts() ? 'login' : 'register'));
    const [username, setUsername] = useState('');
    const [password, setPassword] = useState('');
    const [confirm, setConfirm] = useState('');
    const [displayName, setDisplayName] = useState('');
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    const changeHandlers = {
        handleUsername: e => setUsername(e.target.value),
        handleDisplayName: e => setDisplayName(e.target.value),
        handlePassword: e => setPassword(e.target.value),
        handleConfirm: e => setConfirm(e.target.value)
    };
    const close = useCallback(() => closeModal('login'), []);
    const switchMode = useCallback(e => {
        setMode(e.currentTarget.getAttribute('data-mode'));
        setError('');
    }, []);
    const submit = useCallback(async e => {
        e.preventDefault();
        setError('');
        if (mode === 'register' && password !== confirm) {
            setError(t('nexora.account.passwordMismatch'));
            return;
        }
        setBusy(true);
        try {
            if (mode === 'register') await account.register({username, password, displayName});
            else await account.login({username, password});
            close();
        } catch (err) {
            setError(err.message);
        } finally {
            setBusy(false);
        }
    }, [account, mode, username, password, confirm, displayName, close, t]);
    return (
        <Modal
            className={shellStyles.modal}
            contentLabel={t('nexora.account.accountArea')}
            onRequestClose={close}
        >
            <form
                className={styles.dialog}
                data-testid="account-login-dialog"
                onSubmit={submit}
            >
                <div className={styles.tabs}>
                    <button
                        className={classNames(styles.tab, {[styles.tabOn]: mode === 'login'})}
                        data-mode="login"
                        data-testid="account-tab-login"
                        type="button"
                        onClick={switchMode}
                    >{t('nexora.account.login')}</button>
                    <button
                        className={classNames(styles.tab, {[styles.tabOn]: mode === 'register'})}
                        data-mode="register"
                        data-testid="account-tab-register"
                        type="button"
                        onClick={switchMode}
                    >{t('nexora.account.register')}</button>
                </div>
                <p className={styles.hint}>{t('nexora.account.localHint')}</p>
                <Field label={t('nexora.account.username')}>
                    <input
                        autoComplete="username"
                        className={styles.input}
                        data-testid="account-username"
                        maxLength={32}
                        value={username}
                        onChange={changeHandlers.handleUsername}
                    />
                </Field>
                {mode === 'register' ? (
                    <Field label={t('nexora.account.displayNameOptional')}>
                        <input
                            className={styles.input}
                            data-testid="account-display-name"
                            maxLength={32}
                            value={displayName}
                            onChange={changeHandlers.handleDisplayName}
                        />
                    </Field>
                ) : null}
                <Field label={t('nexora.account.password')}>
                    <input
                        autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
                        className={styles.input}
                        data-testid="account-password"
                        type="password"
                        value={password}
                        onChange={changeHandlers.handlePassword}
                    />
                </Field>
                {mode === 'register' ? (
                    <Field label={t('nexora.account.confirmPassword')}>
                        <input
                            autoComplete="new-password"
                            className={styles.input}
                            data-testid="account-password-confirm"
                            type="password"
                            value={confirm}
                            onChange={changeHandlers.handleConfirm}
                        />
                    </Field>
                ) : null}
                <ErrorText error={error} />
                <div className={styles.actions}>
                    <button
                        className={styles.secondary}
                        data-testid="account-cancel"
                        type="button"
                        onClick={close}
                    >{t('nexora.account.cancel')}</button>
                    <button
                        className={styles.primary}
                        data-testid="account-submit"
                        disabled={busy}
                        type="submit"
                    >{mode === 'register' ? t('nexora.account.registerAndLogin') : t('nexora.account.login')}</button>
                </div>
            </form>
        </Modal>
    );
};

// 会话锁定后的解锁弹窗
const UnlockDialog = ({account, session, t, onLogout}) => {
    const [password, setPassword] = useState('');
    const [error, setError] = useState('');
    const changeHandlers = {
        handlePassword: e => setPassword(e.target.value)
    };
    const submit = useCallback(async e => {
        e.preventDefault();
        setError('');
        try {
            await account.unlock(password);
        } catch (err) {
            setError(err.message);
        }
    }, [account, password]);
    return (
        <Modal
            className={shellStyles.modal}
            contentLabel={t('nexora.account.locked')}
            onRequestClose={ignoreClose}
        >
            <form
                className={styles.dialog}
                data-testid="account-unlock-dialog"
                onSubmit={submit}
            >
                <div className={styles.profileHead}>
                    <Avatar
                        session={session}
                        size={48}
                    />
                    <div>
                        <div className={styles.name}>{session.displayName}</div>
                        <div className={styles.sub}>{t('nexora.account.lockedHint')}</div>
                    </div>
                </div>
                <Field label={t('nexora.account.password')}>
                    <input
                        autoComplete="current-password"
                        autoFocus
                        className={styles.input}
                        data-testid="account-unlock-password"
                        type="password"
                        value={password}
                        onChange={changeHandlers.handlePassword}
                    />
                </Field>
                <ErrorText error={error} />
                <div className={styles.actions}>
                    <button
                        className={styles.secondary}
                        data-testid="account-unlock-logout"
                        type="button"
                        onClick={onLogout}
                    >{t('nexora.account.logout')}</button>
                    <button
                        className={styles.primary}
                        data-testid="account-unlock-submit"
                        type="submit"
                    >{t('nexora.account.unlock')}</button>
                </div>
            </form>
        </Modal>
    );
};

const ProfilePanel = ({account, session, t}) => {
    const [displayName, setDisplayName] = useState(session.displayName);
    const [email, setEmail] = useState(session.email || '');
    const [note, setNote] = useState(session.note || '');
    const [color, setColor] = useState(session.avatarColor);
    const [icon, setIcon] = useState(session.avatarIcon || '');
    const [image, setImage] = useState(session.avatarDataUrl || null);
    const [error, setError] = useState('');
    const [ok, setOk] = useState('');
    const changeHandlers = {
        handleDisplayName: e => setDisplayName(e.target.value),
        handleEmail: e => setEmail(e.target.value),
        handleNote: e => setNote(e.target.value)
    };
    const fileRef = useRef(null);
    const pickFile = useCallback(() => {
        if (fileRef.current) fileRef.current.click();
    }, []);
    const removeImage = useCallback(() => setImage(null), []);
    const pickColor = useCallback(e => setColor(e.currentTarget.getAttribute('data-color')), []);
    const pickIcon = useCallback(e => setIcon(e.currentTarget.getAttribute('data-icon')), []);
    const onFile = useCallback(e => {
        const file = e.target.files && e.target.files[0];
        e.target.value = '';
        if (!file) return;
        setError('');
        if (!/^image\/(png|jpeg|gif|webp)$/.test(file.type)) {
            setError(t('nexora.account.avatarTypeError'));
            return;
        }
        if (file.size > MAX_AVATAR_FILE) {
            setError(t('nexora.account.avatarSizeError'));
            return;
        }
        const reader = new FileReader();
        reader.onload = () => setImage(String(reader.result));
        reader.readAsDataURL(file);
    }, [t]);
    const save = useCallback(async e => {
        e.preventDefault();
        setError('');
        setOk('');
        try {
            await account.updateProfile({
                displayName, email, note, avatarColor: color, avatarIcon: icon, avatarDataUrl: image
            });
            setOk(t('nexora.account.profileSaved'));
        } catch (err) {
            setError(err.message);
        }
    }, [account, displayName, email, note, color, icon, image, t]);
    const preview = {displayName, avatarColor: color, avatarIcon: icon, avatarDataUrl: image};
    return (
        <form
            data-testid="account-profile-panel"
            onSubmit={save}
        >
            <div className={styles.profileHead}>
                <Avatar
                    session={preview}
                    size={56}
                    testId="account-profile-avatar"
                />
                <div>
                    <div className={styles.name}>{session.username}</div>
                    <div className={styles.row}>
                        <button
                            className={styles.secondary}
                            data-testid="account-avatar-upload"
                            type="button"
                            onClick={pickFile}
                        >{t('nexora.account.uploadAvatar')}</button>
                        {image ? (
                            <button
                                className={styles.secondary}
                                data-testid="account-avatar-remove"
                                type="button"
                                onClick={removeImage}
                            >{t('nexora.account.removeAvatar')}</button>
                        ) : null}
                        <input
                            accept="image/png,image/jpeg,image/gif,image/webp"
                            data-testid="account-avatar-file"
                            ref={fileRef}
                            style={{display: 'none'}}
                            type="file"
                            onChange={onFile}
                        />
                    </div>
                </div>
            </div>
            <div className={styles.label}>{t('nexora.account.avatarColor')}</div>
            <div className={styles.swatches}>
                {AVATAR_COLORS.map(c => (
                    <button
                        aria-label={c}
                        className={classNames(styles.swatch, {[styles.swatchOn]: c === color})}
                        data-color={c}
                        data-testid={`account-color-${c.slice(1)}`}
                        key={c}
                        style={{backgroundColor: c}}
                        type="button"
                        onClick={pickColor}
                    />
                ))}
            </div>
            <div className={styles.label}>{t('nexora.account.avatarIcon')}</div>
            <div className={styles.swatches}>
                {AVATAR_ICONS.map(i => (
                    <button
                        className={classNames(styles.iconChoice, {[styles.swatchOn]: i === icon})}
                        data-icon={i}
                        data-testid={`account-icon-${i || 'initials'}`}
                        key={i || 'initials'}
                        type="button"
                        onClick={pickIcon}
                    >{i || initialsOf(displayName)}</button>
                ))}
            </div>
            <Field label={t('nexora.account.displayName')}>
                <input
                    className={styles.input}
                    data-testid="account-profile-display-name"
                    maxLength={32}
                    value={displayName}
                    onChange={changeHandlers.handleDisplayName}
                />
            </Field>
            <Field label={t('nexora.account.email')}>
                <input
                    className={styles.input}
                    data-testid="account-profile-email"
                    value={email}
                    onChange={changeHandlers.handleEmail}
                />
            </Field>
            <Field label={t('nexora.account.note')}>
                <textarea
                    className={styles.input}
                    data-testid="account-profile-note"
                    maxLength={200}
                    rows={2}
                    value={note}
                    onChange={changeHandlers.handleNote}
                />
            </Field>
            <ErrorText error={error} />
            <OkText text={ok} />
            <div className={styles.actions}>
                <button
                    className={styles.primary}
                    data-testid="account-profile-save"
                    type="submit"
                >{t('nexora.account.save')}</button>
            </div>
        </form>
    );
};

const SecurityPanel = ({account, t, onLock, onLogout}) => {
    const [oldPassword, setOldPassword] = useState('');
    const [newPassword, setNewPassword] = useState('');
    const [confirm, setConfirm] = useState('');
    const [error, setError] = useState('');
    const [ok, setOk] = useState('');
    const changeHandlers = {
        handleOldPassword: e => setOldPassword(e.target.value),
        handleNewPassword: e => setNewPassword(e.target.value),
        handleConfirm: e => setConfirm(e.target.value)
    };
    const submit = useCallback(async e => {
        e.preventDefault();
        setError('');
        setOk('');
        if (newPassword !== confirm) {
            setError(t('nexora.account.passwordMismatch'));
            return;
        }
        try {
            await account.changePassword({oldPassword, newPassword});
            setOldPassword('');
            setNewPassword('');
            setConfirm('');
            setOk(t('nexora.account.passwordChanged'));
        } catch (err) {
            setError(err.message);
        }
    }, [account, oldPassword, newPassword, confirm, t]);
    return (
        <div data-testid="account-security-panel">
            <form onSubmit={submit}>
                <div className={styles.sectionTitle}>{t('nexora.account.changePassword')}</div>
                <Field label={t('nexora.account.oldPassword')}>
                    <input
                        autoComplete="current-password"
                        className={styles.input}
                        data-testid="account-old-password"
                        type="password"
                        value={oldPassword}
                        onChange={changeHandlers.handleOldPassword}
                    />
                </Field>
                <Field label={t('nexora.account.newPassword')}>
                    <input
                        autoComplete="new-password"
                        className={styles.input}
                        data-testid="account-new-password"
                        type="password"
                        value={newPassword}
                        onChange={changeHandlers.handleNewPassword}
                    />
                </Field>
                <Field label={t('nexora.account.confirmPassword')}>
                    <input
                        autoComplete="new-password"
                        className={styles.input}
                        data-testid="account-new-password-confirm"
                        type="password"
                        value={confirm}
                        onChange={changeHandlers.handleConfirm}
                    />
                </Field>
                <ErrorText error={error} />
                <OkText text={ok} />
                <div className={styles.actions}>
                    <button
                        className={styles.primary}
                        data-testid="account-change-password"
                        type="submit"
                    >{t('nexora.account.changePassword')}</button>
                </div>
            </form>
            <div className={styles.sectionTitle}>{t('nexora.account.session')}</div>
            <p className={styles.hint}>{t('nexora.account.securityHint')}</p>
            <div className={styles.row}>
                <button
                    className={styles.secondary}
                    data-testid="account-lock"
                    type="button"
                    onClick={onLock}
                >{t('nexora.account.lock')}</button>
                <button
                    className={styles.secondary}
                    data-testid="account-security-logout"
                    type="button"
                    onClick={onLogout}
                >{t('nexora.account.logout')}</button>
            </div>
        </div>
    );
};

const AccountDialog = ({account, session, t, initialTab}) => {
    const [tab, setTab] = useState(initialTab || 'profile');
    const close = useCallback(() => closeModal('account'), []);
    const selectTab = useCallback(e => setTab(e.currentTarget.getAttribute('data-tab')), []);
    const logout = useCallback(async () => {
        await account.logout();
        close();
    }, [account, close]);
    const lock = useCallback(async () => {
        await account.lock();
        close();
    }, [account, close]);
    return (
        <Modal
            className={shellStyles.modal}
            contentLabel={t('nexora.account.accountSettings')}
            onRequestClose={close}
        >
            <div
                className={styles.dialog}
                data-testid="account-dialog"
            >
                <div className={styles.tabs}>
                    <button
                        className={classNames(styles.tab, {[styles.tabOn]: tab === 'profile'})}
                        data-tab="profile"
                        data-testid="account-tab-profile"
                        type="button"
                        onClick={selectTab}
                    >{t('nexora.account.profile')}</button>
                    <button
                        className={classNames(styles.tab, {[styles.tabOn]: tab === 'security'})}
                        data-tab="security"
                        data-testid="account-tab-security"
                        type="button"
                        onClick={selectTab}
                    >{t('nexora.account.security')}</button>
                </div>
                {tab === 'profile' ? (
                    <ProfilePanel
                        account={account}
                        session={session}
                        t={t}
                    />
                ) : (
                    <SecurityPanel
                        account={account}
                        t={t}
                        onLock={lock}
                        onLogout={logout}
                    />
                )}
            </div>
        </Modal>
    );
};

// 顶栏右上角用户区：未登录显示「登录」，登录后显示头像与显示名称
const AccountArea = () => {
    const t = useT();
    const account = getLocalAccount();
    const session = useSession(account);
    const login = useModal('login');
    const accountModal = useModal('account');
    const [open, setOpen] = useState(false);
    const ref = useRef(null);
    useEffect(() => {
        if (!open) return () => {};
        const close = e => {
            if (ref.current && !ref.current.contains(e.target)) setOpen(false);
        };
        document.addEventListener('mousedown', close);
        return () => document.removeEventListener('mousedown', close);
    }, [open]);
    const handleToggle = useCallback(() => setOpen(o => !o), []);
    const handleLogin = useCallback(() => {
        setOpen(false);
        openModal('login');
    }, []);
    const openAccount = useCallback(tab => {
        setOpen(false);
        openModal('account', {tab});
    }, []);
    const handleProfile = useCallback(() => openAccount('profile'), [openAccount]);
    const handleSecurity = useCallback(() => openAccount('security'), [openAccount]);
    const handleSettings = useCallback(() => {
        setOpen(false);
        openModal('settings');
    }, []);
    const handleLock = useCallback(() => {
        setOpen(false);
        account.lock().catch(ignore);
    }, [account]);
    const handleLogout = useCallback(() => {
        setOpen(false);
        account.logout().catch(ignore);
    }, [account]);
    const loggedIn = Boolean(session);
    const locked = loggedIn && session.locked;
    return (
        <div
            className={shellStyles.menuWrap}
            ref={ref}
        >
            <button
                className={classNames(shellStyles.button, styles.trigger, {[shellStyles.active]: open})}
                data-testid="account-account-area"
                title={loggedIn ? session.displayName : t('nexora.account.accountArea')}
                onClick={handleToggle}
            >
                {loggedIn ? (
                    <React.Fragment>
                        <Avatar
                            session={session}
                            size={24}
                            testId="account-avatar"
                        />
                        <span
                            className={styles.triggerName}
                            data-testid="account-display-name-label"
                        >{locked ? t('nexora.account.locked') : session.displayName}</span>
                    </React.Fragment>
                ) : t('nexora.account.accountArea')}
                {' ▾'}
            </button>
            {open && !locked ? (
                <div className={classNames(shellStyles.menu, shellStyles.menuRight)}>
                    {loggedIn ? (
                        <React.Fragment>
                            <div
                                className={styles.menuHead}
                                data-testid="account-menu-user"
                            >
                                <Avatar
                                    session={session}
                                    size={32}
                                />
                                <div>
                                    <div>{session.displayName}</div>
                                    <div className={styles.menuSub}>{`@${session.username}`}</div>
                                </div>
                            </div>
                            <button
                                className={shellStyles.menuItem}
                                data-testid="account-profile"
                                onClick={handleProfile}
                            >{t('nexora.account.profile')}</button>
                            <button
                                className={shellStyles.menuItem}
                                data-testid="account-security"
                                onClick={handleSecurity}
                            >{t('nexora.account.security')}</button>
                            <button
                                className={shellStyles.menuItem}
                                data-testid="account-menu-lock"
                                onClick={handleLock}
                            >{t('nexora.account.lock')}</button>
                        </React.Fragment>
                    ) : (
                        <button
                            className={shellStyles.menuItem}
                            data-testid="account-login"
                            onClick={handleLogin}
                        >{t('nexora.account.accountArea')}</button>
                    )}
                    <button
                        className={shellStyles.menuItem}
                        data-testid="account-settings"
                        onClick={handleSettings}
                    >{t('nexora.settings.settingsModal')}</button>
                    {loggedIn ? (
                        <button
                            className={shellStyles.menuItem}
                            data-testid="account-logout"
                            onClick={handleLogout}
                        >{t('nexora.account.logout')}</button>
                    ) : null}
                </div>
            ) : null}
            {login.open && !loggedIn ? (
                <LoginDialog
                    account={account}
                    t={t}
                />
            ) : null}
            {accountModal.open && loggedIn && !locked ? (
                <AccountDialog
                    account={account}
                    initialTab={accountModal.params && accountModal.params.tab}
                    session={session}
                    t={t}
                />
            ) : null}
            {locked ? (
                <UnlockDialog
                    account={account}
                    session={session}
                    t={t}
                    onLogout={handleLogout}
                />
            ) : null}
        </div>
    );
};


Avatar.propTypes = {
    session: PropTypes.shape({
        avatarColor: PropTypes.string,
        avatarDataUrl: PropTypes.string,
        avatarIcon: PropTypes.string,
        displayName: PropTypes.string
    }),
    size: PropTypes.number,
    testId: PropTypes.string
};
Field.propTypes = {
    label: PropTypes.node,
    children: PropTypes.node
};
ErrorText.propTypes = {
    error: PropTypes.string
};
OkText.propTypes = {
    text: PropTypes.string
};
const accountShape = PropTypes.shape({
    changePassword: PropTypes.func,
    hasAccounts: PropTypes.func,
    lock: PropTypes.func,
    login: PropTypes.func,
    logout: PropTypes.func,
    register: PropTypes.func,
    unlock: PropTypes.func,
    updateProfile: PropTypes.func
});
const sessionShape = PropTypes.shape({
    avatarColor: PropTypes.string,
    avatarDataUrl: PropTypes.string,
    avatarIcon: PropTypes.string,
    displayName: PropTypes.string,
    email: PropTypes.string,
    note: PropTypes.string,
    username: PropTypes.string
});
LoginDialog.propTypes = {
    account: accountShape,
    t: PropTypes.func
};
UnlockDialog.propTypes = {
    account: accountShape,
    session: sessionShape,
    t: PropTypes.func,
    onLogout: PropTypes.func
};
ProfilePanel.propTypes = {
    account: accountShape,
    session: sessionShape,
    t: PropTypes.func
};
SecurityPanel.propTypes = {
    account: accountShape,
    t: PropTypes.func,
    onLock: PropTypes.func,
    onLogout: PropTypes.func
};
AccountDialog.propTypes = {
    account: accountShape,
    session: sessionShape,
    t: PropTypes.func,
    initialTab: PropTypes.string
};

export default AccountArea;
