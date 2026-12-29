import PropTypes from 'prop-types';
import React, {useCallback, useEffect, useState} from 'react';
import {connect} from 'react-redux';
import classNames from 'classnames';
import Modal from '../../components/modal/modal.jsx';
import {selectLocale} from '../../reducers/locales';
import {closeModal, useModal, useT} from '../core';
import AiSettings from '../ai/AiSettings.jsx';
import ToolchainSettings from '../build/ToolchainSettings.jsx';
import PluginsPanel from '../plugins/PluginsPanel.jsx';
import styles from './settings.css';

const SECTIONS = ['general', 'toolchain', 'ai', 'plugins', 'about'];
const handleClose = () => closeModal('settings');

const SettingsModal = ({vm, locale, onSelectLocale}) => {
    const t = useT();
    const modal = useModal('settings');
    const [section, setSection] = useState('general');
    useEffect(() => {
        if (modal.open) setSection(SECTIONS.indexOf(modal.params.section) >= 0 ? modal.params.section : 'general');
    }, [modal]);
    const handleSection = useCallback(e => setSection(e.currentTarget.getAttribute('data-id')), []);
    const handleLocale = useCallback(e => onSelectLocale(e.target.value), [onSelectLocale]);
    if (!modal.open) return null;
    return (
        <Modal
            className={styles.modal}
            contentLabel={t('nexora.settings.settingsModal')}
            onRequestClose={handleClose}
        >
            <div
                className={styles.body}
                data-testid="settings-settings-modal"
            >
                <div className={styles.nav}>
                    {SECTIONS.map(s => (
                        <button
                            className={classNames(styles.item, {[styles.itemOn]: s === section})}
                            data-id={s}
                            data-testid={`settings-nav-${s}`}
                            key={s}
                            onClick={handleSection}
                        >{t(`nexora.settings.${s}`)}</button>
                    ))}
                </div>
                <div className={styles.content}>
                    {section === 'general' ? (
                        <label>
                            {`${t('nexora.settings.language')}  `}
                            <select
                                data-testid="settings-language"
                                value={locale}
                                onChange={handleLocale}
                            >
                                <option value="zh-cn">{'简体中文'}</option>
                                <option value="en">{'English'}</option>
                            </select>
                        </label>
                    ) : null}
                    {section === 'toolchain' ? <ToolchainSettings vm={vm} /> : null}
                    {section === 'ai' ? <AiSettings vm={vm} /> : null}
                    {section === 'plugins' ? <PluginsPanel vm={vm} /> : null}
                    {section === 'about' ? (
                        <div>
                            <p>{t('nexora.settings.aboutBody')}</p>
                            <p>{t('nexora.settings.license')}</p>
                        </div>
                    ) : null}
                </div>
            </div>
        </Modal>
    );
};

SettingsModal.propTypes = {
    vm: PropTypes.shape({}),
    locale: PropTypes.string,
    onSelectLocale: PropTypes.func
};

export default connect(
    state => ({locale: state.locales.locale}),
    dispatch => ({onSelectLocale: l => dispatch(selectLocale(l))})
)(SettingsModal);
