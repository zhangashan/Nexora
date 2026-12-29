import React from 'react';
import logo from '../../nexora/brand/logo.svg';
import {useT} from '../../nexora/core/i18n';
import styles from './loader.css';

const LoaderComponent = () => {
    const t = useT();
    return (
        <div
            className={styles.nexoraLoader}
            data-testid="shell-loader"
        >
            <img
                alt="Nexora"
                src={logo}
            />
            <div className={styles.nexoraTitle}>{'Nexora'}</div>
            <div>{t('nexora.shell.loading')}</div>
        </div>
    );
};

export default LoaderComponent;
