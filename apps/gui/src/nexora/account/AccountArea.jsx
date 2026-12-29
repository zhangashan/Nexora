import React, {useCallback, useEffect, useRef, useState} from 'react';
import classNames from 'classnames';
import Modal from '../../components/modal/modal.jsx';
import {closeModal, openModal, useModal, useT} from '../core';
import styles from '../shell/shell.css';

const handleClose = () => closeModal('login');

// P1 占位：登录入口与设置入口
const AccountArea = () => {
    const t = useT();
    const login = useModal('login');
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
    const handleSettings = useCallback(() => {
        setOpen(false);
        openModal('settings');
    }, []);
    return (
        <div
            className={styles.menuWrap}
            ref={ref}
        >
            <button
                className={classNames(styles.button, {[styles.active]: open})}
                data-testid="account-account-area"
                onClick={handleToggle}
            >{`${t('nexora.account.accountArea')} ▾`}</button>
            {open ? (
                <div className={classNames(styles.menu, styles.menuRight)}>
                    <button
                        className={styles.menuItem}
                        data-testid="account-login"
                        onClick={handleLogin}
                    >{t('nexora.account.accountArea')}</button>
                    <button
                        className={styles.menuItem}
                        data-testid="account-settings"
                        onClick={handleSettings}
                    >{t('nexora.settings.settingsModal')}</button>
                </div>
            ) : null}
            {login.open ? (
                <Modal
                    className={styles.modal}
                    contentLabel={t('nexora.account.accountArea')}
                    onRequestClose={handleClose}
                >
                    <div
                        className={styles.dialog}
                        data-testid="account-login-dialog"
                    ><p>{t('nexora.account.loginHint')}</p></div>
                </Modal>
            ) : null}
        </div>
    );
};

export default AccountArea;
