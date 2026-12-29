import classNames from 'classnames';
import PropTypes from 'prop-types';
import React from 'react';
import styles from './code-mode.css';
import {toggleCodeMode, useCodeModeT, useIsCodeMode} from './nav';

// 顶栏右侧、账号左侧的「C 代码」入口。再点一次返回之前的视图。
const CodeModeButton = ({vm}) => {
    const t = useCodeModeT();
    const active = useIsCodeMode();
    return (
        <button
            aria-pressed={active}
            className={classNames(styles.toggle, {[styles.toggleActive]: active})}
            data-has-vm={vm ? 'true' : 'false'}
            data-testid="code-mode-code-mode-button"
            title={t(active ? 'leave' : 'enter')}
            type="button"
            onClick={toggleCodeMode}
        >
            <span
                aria-hidden="true"
                className={styles.toggleIcon}
            >{'</>'}</span>
            <span>{t('codeModeButton')}</span>
        </button>
    );
};

CodeModeButton.propTypes = {
    vm: PropTypes.shape({})
};

export default CodeModeButton;
