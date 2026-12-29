import PropTypes from 'prop-types';
import React, {useCallback, useEffect, useState} from 'react';
import {host, useT} from '../core';
import styles from './build.css';

const LOCKED = {espIdf: '5.5.7', lvgl: '9.6.1', target: 'ESP32-S3'};

const ToolchainSettings = ({vm}) => {
    const t = useT();
    const tr = key => t(`nexora.build.${key}`);
    const [status, setStatus] = useState(null);

    const detect = useCallback(() => {
        setStatus(null);
        if (!host || !host.toolchain) {
            setStatus({available: false, esptoolAvailable: false, hostMissing: true});
            return;
        }
        Promise.resolve()
            .then(() => host.toolchain.detect())
            .then(
                res => setStatus(res || {available: false, esptoolAvailable: false}),
                () => setStatus({available: false, esptoolAvailable: false})
            );
    }, []);
    useEffect(detect, [detect]);

    let statusText = tr('checking');
    if (status) {
        if (status.hostMissing || status.simulated) {
            statusText = tr('errHost');
        } else {
            statusText = status.available ? tr('available') : tr('unavailable');
            if (status.available && status.espIdfVersion) statusText += ` · ESP-IDF ${status.espIdfVersion}`;
        }
    }

    return (
        <div
            className={styles.settings}
            data-has-vm={vm ? 'true' : 'false'}
            data-testid="build-toolchain-settings"
        >
            <h3>{tr('toolchainSettings')}</h3>
            <h4>{tr('lockedVersions')}</h4>
            <dl>
                <dt>{'ESP-IDF'}</dt>
                <dd>{LOCKED.espIdf}</dd>
                <dt>{'LVGL'}</dt>
                <dd>{LOCKED.lvgl}</dd>
                <dt>{tr('target')}</dt>
                <dd>{LOCKED.target}</dd>
            </dl>
            <h4>{tr('status')}</h4>
            <p data-testid="build-settings-status">
                {statusText}
                {status && status.simulated ? (
                    <span className={styles.badge}>{tr('simulated')}</span>
                ) : null}
            </p>
            {status && !status.hostMissing ? (
                <dl>
                    <dt>{tr('esptool')}</dt>
                    <dd>{status.esptoolAvailable ? tr('available') : tr('unavailable')}</dd>
                    {status.location ? (
                        <React.Fragment>
                            <dt>{tr('location')}</dt>
                            <dd>{status.location}</dd>
                        </React.Fragment>
                    ) : null}
                </dl>
            ) : null}
            <button
                data-testid="build-settings-recheck"
                disabled={!status}
                type="button"
                onClick={detect}
            >{tr('recheck')}</button>
            <p className={styles.hint}>{tr('realHint')}</p>
        </div>
    );
};

ToolchainSettings.propTypes = {
    vm: PropTypes.shape({})
};

export default ToolchainSettings;
