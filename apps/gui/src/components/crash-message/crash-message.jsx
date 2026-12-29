import PropTypes from 'prop-types';
import React from 'react';
import Box from '../box/box.jsx';
import {t} from '../../nexora/core/i18n';
import styles from './crash-message.css';
import reloadIcon from './reload.svg';

const CrashMessage = props => (
    <div className={styles.crashWrapper}>
        <Box className={styles.body}>
            <img
                className={styles.reloadIcon}
                src={reloadIcon}
            />
            <h2>{t('nexora.shell.crashTitle')}</h2>
            <p>{t('nexora.shell.crashBody')}</p>
            <button
                className={styles.reloadButton}
                onClick={props.onReload}
            >{t('nexora.shell.reload')}</button>
        </Box>
    </div>
);

CrashMessage.propTypes = {
    onReload: PropTypes.func.isRequired
};

export default CrashMessage;
