import PropTypes from 'prop-types';
import React, {useCallback, useEffect, useReducer} from 'react';
import classNames from 'classnames';
import {navigateTo, useT} from '../core';
import {canFlash, isBusy} from './buildMachine';
import {getBuildController} from './controller';
import styles from './build.css';

const ERROR_KEYS = {
    HOST_UNAVAILABLE: 'errHost',
    NOT_IMPLEMENTED: 'errHost',
    DEVICE_MISSING: 'errDevice',
    TOOLCHAIN_MISSING: 'errToolchain'
};
const SUFFIX = {running: 'Running', success: 'Success', failed: 'Failed'};

const kb = bytes => `${Math.round(bytes / 1024)} KB`;

const BuildButtons = ({vm}) => {
    const t = useT();
    const tr = key => t(`nexora.build.${key}`);
    const controller = getBuildController();
    const force = useReducer(n => n + 1, 0)[1];
    const state = controller.getState();
    const {
        build: handleBuild,
        flash: handleFlash,
        cancel: handleCancel,
        toggleSimulation: handleToggleSim
    } = controller;

    useEffect(() => {
        controller.connect();
        const off = controller.subscribe(() => force());
        if (controller.getState() !== state) force();
        return off;
    }, [controller]);

    const busy = isBusy(state);
    const kind = state.flash.status === 'idle' && !state.flash.cancelled ? 'build' : 'flash';
    const job = state[kind];
    const handleShowLog = useCallback(() => navigateTo({view: 'console', tab: kind}), [kind]);
    const building = state.build.status === 'running';

    let text = tr(job.cancelled ? 'cancelled' : 'idle');
    if (job.status !== 'idle') text = tr(kind + SUFFIX[job.status]);
    if (job.status === 'running') text = `${text} ${job.percent}%`;
    const fallbackErr = ERROR_KEYS[job.errorCode] ? tr(ERROR_KEYS[job.errorCode]) : '';
    const detail = job.message || fallbackErr;
    if (job.status === 'failed' && detail) text = `${text}：${detail}`;

    let title = detail || text;
    if (job.status === 'success' && job.flashUsedBytes !== null) {
        title = `${text} · Flash ${kb(job.flashUsedBytes)} · RAM ${kb(job.ramUsedBytes || 0)}`;
    }

    return (
        <div
            className={styles.bar}
            data-has-vm={vm ? 'true' : 'false'}
            data-simulated={state.simulationMode ? 'true' : 'false'}
            data-state={job.status}
            data-testid="build-build-buttons"
        >
            {building ? (
                <button
                    className={styles.button}
                    data-testid="build-cancel"
                    title={job.message}
                    type="button"
                    onClick={handleCancel}
                >
                    <span
                        className={styles.progress}
                        style={{width: `${state.build.percent}%`}}
                    />
                    <span className={styles.label}>{tr('cancel')}</span>
                </button>
            ) : (
                <button
                    className={styles.button}
                    data-state={state.build.status}
                    data-testid="build-compile"
                    disabled={busy}
                    type="button"
                    onClick={handleBuild}
                >{tr('build')}</button>
            )}
            <button
                className={styles.button}
                data-state={state.flash.status}
                data-testid="build-flash"
                disabled={!canFlash(state)}
                title={state.lastBuildJobId ? tr('flash') : tr('needBuild')}
                type="button"
                onClick={handleFlash}
            >{tr('flash')}</button>
            <button
                aria-pressed={state.simulationMode}
                className={classNames(styles.simToggle, {[styles.simToggleActive]: state.simulationMode})}
                data-testid="build-sim-toggle"
                disabled={busy}
                title={tr('simToggleHint')}
                type="button"
                onClick={handleToggleSim}
            >{tr('simulated')}</button>
            <button
                aria-live="polite"
                className={classNames(styles.status, styles[job.status])}
                data-state={job.status}
                data-testid="build-status"
                title={`${title}（${tr('viewLog')}）`}
                type="button"
                onClick={handleShowLog}
            >
                <span className={styles.dot} />
                <span className={styles.text}>{text}</span>
                {state.simulationMode ? (
                    <span
                        className={styles.badge}
                        data-testid="build-simulated"
                    >{tr('simulated')}</span>
                ) : null}
            </button>
        </div>
    );
};

BuildButtons.propTypes = {
    vm: PropTypes.shape({})
};

export default BuildButtons;
