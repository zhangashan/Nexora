import PropTypes from 'prop-types';
import React, {useCallback, useEffect, useRef, useState} from 'react';
import classNames from 'classnames';
import {host, useT} from '../core';
import styles from './plugins.css';

const SAMPLE_PLUGIN_PATH = 'plugins/sample-dht-relay';

const errorMessage = (err, fallback) => (err && err.message ? err.message : fallback);

const PluginsPanel = ({vm}) => {
    const t = useT();
    const tRef = useRef(t);
    tRef.current = t;
    const tr = key => tRef.current(`nexora.plugins.${key}`);

    const [plugins, setPlugins] = useState([]);
    const [loading, setLoading] = useState(true);
    const [busyId, setBusyId] = useState(null);
    const [importing, setImporting] = useState(false);
    const [importPath, setImportPath] = useState('');
    const [confirmRemoveId, setConfirmRemoveId] = useState(null);
    const [error, setError] = useState('');
    const [notice, setNotice] = useState('');

    const loadPlugins = useCallback(() => {
        if (!host || !host.plugins || typeof host.plugins.list !== 'function') {
            setPlugins([]);
            setLoading(false);
            setError(tRef.current('nexora.plugins.errHost'));
            return Promise.resolve();
        }
        setLoading(true);
        setError('');
        return Promise.resolve()
            .then(() => host.plugins.list())
            .then(
                list => {
                    setPlugins(Array.isArray(list) ? list : []);
                    setLoading(false);
                },
                err => {
                    setError(errorMessage(err, tRef.current('nexora.plugins.errLoad')));
                    setLoading(false);
                }
            );
    }, []);

    useEffect(() => {
        loadPlugins();
    }, [loadPlugins]);

    const handlePathChange = useCallback(e => {
        setImportPath(e.target.value);
        setError('');
    }, []);

    const handleFillSample = useCallback(() => {
        setImportPath(SAMPLE_PLUGIN_PATH);
        setError('');
    }, []);

    const handleImport = useCallback(e => {
        e.preventDefault();
        const trimmed = importPath.trim();
        if (!trimmed) {
            setError(tRef.current('nexora.plugins.errEmptyPath'));
            return;
        }
        if (!host || !host.plugins || typeof host.plugins.install !== 'function') {
            setError(tRef.current('nexora.plugins.errHost'));
            return;
        }
        setImporting(true);
        setError('');
        setNotice('');
        Promise.resolve()
            .then(() => host.plugins.install({source: 'local', path: trimmed}))
            .then(
                installed => {
                    setImporting(false);
                    if (installed) {
                        setImportPath('');
                        setNotice(tRef.current('nexora.plugins.installedOk'));
                        return loadPlugins();
                    }
                    return null;
                },
                err => {
                    setImporting(false);
                    setError(errorMessage(err, tRef.current('nexora.plugins.errInstall')));
                }
            );
    }, [importPath, loadPlugins]);

    const handleToggle = useCallback(e => {
        const id = e.currentTarget.getAttribute('data-id');
        const nextEnabled = e.currentTarget.getAttribute('data-enabled') !== 'true';
        if (!id || !host || !host.plugins) return;
        setBusyId(id);
        setError('');
        setNotice('');
        const op = nextEnabled ? host.plugins.enable({id}) : host.plugins.disable({id});
        Promise.resolve(op).then(
            updated => {
                setPlugins(prev => prev.map(p => (p.id === id ? updated : p)));
                setBusyId(null);
            },
            err => {
                setError(errorMessage(err, tRef.current('nexora.plugins.errToggle')));
                setBusyId(null);
            }
        );
    }, []);

    const handleAskRemove = useCallback(e => {
        setConfirmRemoveId(e.currentTarget.getAttribute('data-id'));
        setError('');
        setNotice('');
    }, []);

    const handleCancelRemove = useCallback(() => {
        setConfirmRemoveId(null);
    }, []);

    const handleConfirmRemove = useCallback(e => {
        const id = e.currentTarget.getAttribute('data-id');
        if (!id || !host || !host.plugins) return;
        setBusyId(id);
        setError('');
        setNotice('');
        Promise.resolve(host.plugins.remove({id})).then(
            () => {
                setConfirmRemoveId(null);
                setBusyId(null);
                setNotice(tRef.current('nexora.plugins.removedOk'));
                return loadPlugins();
            },
            err => {
                setBusyId(null);
                setError(errorMessage(err, tRef.current('nexora.plugins.errRemove')));
            }
        );
    }, [loadPlugins]);

    return (
        <div
            className={styles.panel}
            data-has-vm={vm ? 'true' : 'false'}
            data-testid="plugins-plugins-panel"
        >
            <div className={styles.header}>
                <div className={styles.titleGroup}>
                    <div className={styles.titleRow}>
                        <h3 className={styles.title}>{tr('title')}</h3>
                        {host && host.simulated ? (
                            <span
                                className={styles.simBadge}
                                data-testid="plugins-simulated-badge"
                            >
                                {tr('simulatedBadge')}
                            </span>
                        ) : null}
                    </div>
                    <p className={styles.subtitle}>{tr('subtitle')}</p>
                </div>
                <button
                    className={styles.btn}
                    data-testid="plugins-refresh"
                    disabled={loading}
                    type="button"
                    onClick={loadPlugins}
                >
                    {tr('refresh')}
                </button>
            </div>

            <form
                className={styles.importBox}
                onSubmit={handleImport}
            >
                <label
                    className={styles.importLabel}
                    htmlFor="nexora-plugin-import-path"
                >
                    {tr('importLabel')}
                </label>
                <div className={styles.importRow}>
                    <input
                        className={styles.input}
                        data-testid="plugins-import-path"
                        disabled={importing}
                        id="nexora-plugin-import-path"
                        placeholder={tr('importPlaceholder')}
                        type="text"
                        value={importPath}
                        onChange={handlePathChange}
                    />
                    <button
                        className={styles.btn}
                        data-testid="plugins-import-sample"
                        disabled={importing}
                        type="button"
                        onClick={handleFillSample}
                    >
                        {tr('fillSample')}
                    </button>
                    <button
                        className={classNames(styles.btn, styles.btnPrimary)}
                        data-testid="plugins-import-submit"
                        disabled={importing}
                        type="submit"
                    >
                        {importing ? tr('importing') : tr('importBtn')}
                    </button>
                </div>
            </form>

            {error ? (
                <div
                    className={styles.error}
                    data-testid="plugins-error"
                    role="alert"
                >
                    {error}
                </div>
            ) : null}

            {notice ? (
                <div
                    className={styles.notice}
                    data-testid="plugins-notice"
                >
                    {notice}
                </div>
            ) : null}

            {loading ? (
                <div
                    className={styles.empty}
                    data-testid="plugins-loading"
                >
                    {tr('loading')}
                </div>
            ) : null}

            {!loading && plugins.length === 0 ? (
                <div
                    className={styles.empty}
                    data-testid="plugins-empty"
                >
                    {tr('empty')}
                </div>
            ) : null}

            {!loading && plugins.length > 0 ? (
                <div
                    className={styles.list}
                    data-testid="plugins-list"
                >
                    {plugins.map(plugin => {
                        const isBusy = busyId === plugin.id;
                        const perms = Array.isArray(plugin.permissions) ? plugin.permissions : [];
                        const peripherals = (plugin.contributions && plugin.contributions.peripherals) || [];
                        const blocks = (plugin.contributions && plugin.contributions.blocks) || [];
                        return (
                            <div
                                className={classNames(styles.card, {[styles.cardDisabled]: !plugin.enabled})}
                                data-testid={`plugins-item-${plugin.id}`}
                                key={plugin.id}
                            >
                                <div className={styles.cardTop}>
                                    <div className={styles.cardInfo}>
                                        <div className={styles.cardNameRow}>
                                            <span className={styles.cardName}>{plugin.name}</span>
                                            <span className={styles.version}>{`v${plugin.version}`}</span>
                                            <span
                                                className={plugin.enabled ? styles.statusOn : styles.statusOff}
                                                data-testid={`plugins-status-${plugin.id}`}
                                            >
                                                {plugin.enabled ? tr('enabled') : tr('disabled')}
                                            </span>
                                        </div>
                                        <div className={styles.meta}>
                                            {plugin.author ?
                                                `${plugin.id} · ${tr('author')}: ${plugin.author}` :
                                                plugin.id}
                                        </div>
                                        {plugin.description ? (
                                            <p className={styles.desc}>{plugin.description}</p>
                                        ) : null}
                                    </div>
                                    <div className={styles.cardActions}>
                                        <button
                                            className={styles.btn}
                                            data-enabled={plugin.enabled ? 'true' : 'false'}
                                            data-id={plugin.id}
                                            data-testid={`plugins-toggle-${plugin.id}`}
                                            disabled={isBusy}
                                            type="button"
                                            onClick={handleToggle}
                                        >
                                            {plugin.enabled ? tr('disable') : tr('enable')}
                                        </button>
                                        {confirmRemoveId === plugin.id ? (
                                            <React.Fragment>
                                                <button
                                                    className={classNames(styles.btn, styles.btnDangerSolid)}
                                                    data-id={plugin.id}
                                                    data-testid={`plugins-confirm-remove-${plugin.id}`}
                                                    disabled={isBusy}
                                                    type="button"
                                                    onClick={handleConfirmRemove}
                                                >
                                                    {tr('confirmRemove')}
                                                </button>
                                                <button
                                                    className={styles.btn}
                                                    data-testid={`plugins-cancel-remove-${plugin.id}`}
                                                    disabled={isBusy}
                                                    type="button"
                                                    onClick={handleCancelRemove}
                                                >
                                                    {tr('cancelRemove')}
                                                </button>
                                            </React.Fragment>
                                        ) : (
                                            <button
                                                className={classNames(styles.btn, styles.btnDanger)}
                                                data-id={plugin.id}
                                                data-testid={`plugins-remove-${plugin.id}`}
                                                disabled={isBusy}
                                                type="button"
                                                onClick={handleAskRemove}
                                            >
                                                {tr('remove')}
                                            </button>
                                        )}
                                    </div>
                                </div>

                                <div className={styles.detailRow}>
                                    <span className={styles.detailLabel}>{`${tr('permissions')}:`}</span>
                                    {perms.length > 0 ? perms.map(perm => (
                                        <span
                                            className={styles.permBadge}
                                            key={perm}
                                        >
                                            {perm}
                                        </span>
                                    )) : (
                                        <span>{tr('noPermissions')}</span>
                                    )}
                                </div>

                                {peripherals.length > 0 || blocks.length > 0 ? (
                                    <div className={styles.detailRow}>
                                        <span className={styles.detailLabel}>{`${tr('contributions')}:`}</span>
                                        {peripherals.length > 0 ? (
                                            <span>{`${tr('peripheralsCount')} ${peripherals.length}`}</span>
                                        ) : null}
                                        {blocks.length > 0 ? (
                                            <span>{`${tr('blocksCount')} ${blocks.length}`}</span>
                                        ) : null}
                                    </div>
                                ) : null}
                            </div>
                        );
                    })}
                </div>
            ) : null}
        </div>
    );
};

PluginsPanel.propTypes = {
    vm: PropTypes.shape({})
};

export default PluginsPanel;
