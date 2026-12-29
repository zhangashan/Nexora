import PropTypes from 'prop-types';
import React, {useCallback, useEffect, useRef, useState} from 'react';
import classNames from 'classnames';
import Modal from '../../components/modal/modal.jsx';
import {bus, hasUndoHandler, redo, renameProject, undo, useProject, useT, getProjectState} from '../core';
import {listRecentProjects, newProject, openProject, saveProject} from '../core/project-io';
import BrandLogo from '../brand/BrandLogo.jsx';
import BuildButtons from '../build/BuildButtons.jsx';
import DeviceStatus from '../console/DeviceStatus.jsx';
import CodeModeButton from '../code-mode/CodeModeButton.jsx';
import AccountArea from '../account/AccountArea.jsx';
import styles from './shell.css';

const lock = {busy: false};
const setBusy = v => {
    lock.busy = v;
};

const isTyping = el => el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));

const TopBar = ({vm}) => {
    const t = useT();
    const name = useProject(s => s.project.meta.name);
    const dirty = useProject(s => s.dirty);
    const canUndo = useProject(s => s.canUndo);
    const canRedo = useProject(s => s.canRedo);
    const [, setView] = useState(0);
    const [draft, setDraft] = useState(name);
    const [menuOpen, setMenuOpen] = useState(false);
    const [recent, setRecent] = useState([]);
    const [notice, setNotice] = useState(null);
    const [confirm, setConfirm] = useState(null);
    const menuRef = useRef(null);

    useEffect(() => setDraft(name), [name]);
    useEffect(() => bus.on('nav.changed', () => setView(n => n + 1)), []);
    useEffect(() => {
        if (!notice) return () => {};
        const id = setTimeout(() => setNotice(null), notice.error ? 6000 : 3500);
        return () => clearTimeout(id);
    }, [notice]);
    useEffect(() => {
        if (!menuOpen) return () => {};
        const close = e => {
            if (menuRef.current && !menuRef.current.contains(e.target)) setMenuOpen(false);
        };
        document.addEventListener('mousedown', close);
        return () => document.removeEventListener('mousedown', close);
    }, [menuOpen]);

    const run = useCallback(async (kind, arg) => {
        setMenuOpen(false);
        if (lock.busy) return;
        setBusy(true);
        try {
            let res;
            if (kind === 'new') res = await newProject();
            else if (kind === 'open') res = await openProject(arg);
            else res = await saveProject(kind === 'saveAs');
            if (res) {
                let text = kind === 'new' ? t('nexora.shell.created') :
                    `${t(kind === 'open' ? 'nexora.shell.opened' : 'nexora.shell.saved')} ${res.fileName}`;
                if (res.missingExtensions && res.missingExtensions.length) {
                    text += `（${t('nexora.shell.missingExt')}）`;
                }
                setNotice({text, kind});
            }
        } catch (e) {
            setNotice({text: `${t('nexora.shell.failed')}：${e.message}`, error: true, kind});
        } finally {
            setBusy(false);
        }
    }, [t]);

    const guarded = useCallback((kind, arg) => {
        setMenuOpen(false);
        if (getProjectState().dirty) setConfirm({kind, arg});
        else run(kind, arg);
    }, [run]);

    useEffect(() => {
        const onKey = e => {
            if (!(e.ctrlKey || e.metaKey)) return;
            const key = e.key.toLowerCase();
            if (key === 's') {
                e.preventDefault();
                if (isTyping(e.target)) e.target.blur();
                run(e.shiftKey ? 'saveAs' : 'save');
            } else if (key === 'o') {
                e.preventDefault();
                guarded('open');
            } else if (!isTyping(e.target) && !hasUndoHandler()) {
                // 注册了处理器的视图（积木、代码）自行处理快捷键
                if (key === 'z' && !e.shiftKey) {
                    e.preventDefault();
                    undo();
                } else if (key === 'y' || (key === 'z' && e.shiftKey)) {
                    e.preventDefault();
                    redo();
                }
            }
        };
        const onUnload = e => {
            if (getProjectState().dirty) {
                e.preventDefault();
                e.returnValue = '';
            }
        };
        window.addEventListener('keydown', onKey);
        window.addEventListener('beforeunload', onUnload);
        return () => {
            window.removeEventListener('keydown', onKey);
            window.removeEventListener('beforeunload', onUnload);
        };
    }, [run, guarded]);

    const handleMenu = useCallback(() => {
        setMenuOpen(o => !o);
        listRecentProjects().then(setRecent, () => setRecent([]));
    }, []);
    const handleNew = useCallback(() => guarded('new'), [guarded]);
    const handleOpen = useCallback(() => guarded('open'), [guarded]);
    const handleRecent = useCallback(e => guarded('open', e.currentTarget.getAttribute('data-id')), [guarded]);
    const handleSave = useCallback(() => run('save'), [run]);
    const handleSaveAs = useCallback(() => run('saveAs'), [run]);
    const handleConfirm = useCallback(() => {
        setConfirm(null);
        run(confirm.kind, confirm.arg);
    }, [run, confirm]);
    const handleCancel = useCallback(() => setConfirm(null), []);
    const handleChange = useCallback(e => setDraft(e.target.value), []);
    const handleBlur = useCallback(() => {
        renameProject(draft);
        setDraft(getProjectState().project.meta.name);
    }, [draft]);
    const handleKey = useCallback(e => {
        if (e.key === 'Enter') e.target.blur();
    }, []);
    const routed = hasUndoHandler();

    return (
        <div
            className={styles.topBar}
            data-testid="shell-topbar"
        >
            <div className={styles.group}>
                <BrandLogo />
                <div
                    className={styles.menuWrap}
                    ref={menuRef}
                >
                    <button
                        className={classNames(styles.button, {[styles.active]: menuOpen})}
                        data-testid="shell-file-menu"
                        onClick={handleMenu}
                    >
                        {`${t('nexora.shell.file')} ▾`}
                    </button>
                    {menuOpen ? (
                        <div className={styles.menu}>
                            <button
                                className={styles.menuItem}
                                data-testid="shell-new"
                                onClick={handleNew}
                            >{t('nexora.shell.new')}</button>
                            <button
                                className={styles.menuItem}
                                onClick={handleOpen}
                            >{t('nexora.shell.open')}</button>
                            <button
                                className={styles.menuItem}
                                data-testid="shell-save-as"
                                onClick={handleSaveAs}
                            >{t('nexora.shell.saveAs')}</button>
                            {recent.length ? <div className={styles.menuLabel}>{t('nexora.shell.recent')}</div> : null}
                            {recent.map(r => (
                                <button
                                    className={styles.menuItem}
                                    data-id={r.recentId}
                                    key={r.recentId}
                                    onClick={handleRecent}
                                >{r.displayName}</button>
                            ))}
                        </div>
                    ) : null}
                </div>
                <input
                    aria-label={t('nexora.shell.projectName')}
                    className={styles.title}
                    data-testid="shell-project-name"
                    maxLength={80}
                    value={draft}
                    onBlur={handleBlur}
                    onChange={handleChange}
                    onKeyDown={handleKey}
                />
                {dirty ? (
                    <span
                        className={styles.dirty}
                        data-testid="shell-dirty"
                    >{'●'}</span>
                ) : null}
                <button
                    className={styles.button}
                    data-testid="shell-open"
                    onClick={handleOpen}
                >{t('nexora.shell.open')}</button>
                <button
                    className={styles.button}
                    data-testid="shell-save"
                    onClick={handleSave}
                >{t('nexora.shell.save')}</button>
                <span className={styles.divider} />
                <button
                    className={styles.button}
                    data-testid="shell-undo"
                    disabled={!routed && !canUndo}
                    onClick={undo}
                >{`↶ ${t('nexora.shell.undo')}`}</button>
                <button
                    className={styles.button}
                    data-testid="shell-redo"
                    disabled={!routed && !canRedo}
                    onClick={redo}
                >{`↷ ${t('nexora.shell.redo')}`}</button>
                <span className={styles.divider} />
                <div
                    className={styles.mount}
                    data-testid="shell-build-slot"
                ><BuildButtons vm={vm} /></div>
                <div
                    className={styles.mount}
                    data-testid="shell-device-slot"
                ><DeviceStatus vm={vm} /></div>
            </div>
            <div className={styles.group}>
                <div
                    className={styles.mount}
                    data-testid="shell-code-slot"
                ><CodeModeButton vm={vm} /></div>
                <AccountArea vm={vm} />
            </div>
            {notice ? (
                <div
                    className={classNames(styles.notice, {[styles.noticeError]: notice.error})}
                    data-kind={notice.error ? 'error' : notice.kind}
                    data-testid="shell-notice"
                    role="status"
                >{notice.text}</div>
            ) : null}
            {confirm ? (
                <Modal
                    className={styles.modal}
                    contentLabel={t('nexora.shell.discardTitle')}
                    onRequestClose={handleCancel}
                >
                    <div className={styles.dialog}>
                        <p>{t('nexora.shell.discardBody')}</p>
                        <div className={styles.actions}>
                            <button
                                className={styles.secondary}
                                onClick={handleCancel}
                            >{t('nexora.shell.cancel')}</button>
                            <button
                                className={styles.primary}
                                data-testid="shell-confirm-discard"
                                onClick={handleConfirm}
                            >{t('nexora.shell.discard')}</button>
                        </div>
                    </div>
                </Modal>
            ) : null}
        </div>
    );
};

TopBar.propTypes = {vm: PropTypes.shape({})};
export default TopBar;
