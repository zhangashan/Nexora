import PropTypes from 'prop-types';
import React, {useCallback} from 'react';
import classNames from 'classnames';
import {connect} from 'react-redux';
import layout, {STAGE_DISPLAY_SCALES, STAGE_SIZE_MODES} from '../../lib/layout-constants';
import {setStageSize} from '../../reducers/stage-size';
import {setFullScreen} from '../../reducers/mode';
import smallIcon from '../brand/icon-small-stage.svg';
import largeIcon from '../brand/icon-large-stage.svg';
import fullIcon from '../brand/icon-fullscreen.svg';
import exitIcon from '../brand/icon-unfullscreen.svg';
import {SimControls, SimStage, useSimState} from './SimStage.jsx';
import StageControls from '../stage/StageControls.jsx';
import {useT} from '../core';
import styles from './shell.css';

// 舞台外框：保留尺寸切换与全屏，内容由 stage 模块提供
const StageFrame = ({vm, stageSize, isFullScreen, onSize, onFullScreen}) => {
    const t = useT();
    const sim = useSimState(vm);
    const handleSmall = useCallback(() => onSize(STAGE_SIZE_MODES.small), [onSize]);
    const handleLarge = useCallback(() => onSize(STAGE_SIZE_MODES.large), [onSize]);
    const handleFull = useCallback(() => onFullScreen(!isFullScreen), [onFullScreen, isFullScreen]);
    const scale = STAGE_DISPLAY_SCALES[stageSize] || 1;
    const small = stageSize === 'small';
    const size = isFullScreen ? null : {
        width: Math.round(layout.standardStageWidth * scale),
        height: Math.round(layout.standardStageHeight * scale)
    };
    const tool = (id, icon, on, handler) => (
        <button
            className={classNames(styles.tool, {[styles.toolOn]: on})}
            data-testid={`shell-${id}`}
            title={t(`nexora.shell.${id}`)}
            onClick={handler}
        >
            <img
                alt={t(`nexora.shell.${id}`)}
                draggable={false}
                src={icon}
            />
        </button>
    );
    return (
        <div
            className={classNames(styles.stage, {[styles.fullscreen]: isFullScreen})}
            data-testid="shell-stage"
            style={size ? {width: size.width} : null}
        >
            <div className={styles.stageHeader}>
                <SimControls
                    running={sim.running}
                    vm={vm}
                />
                <div className={styles.stageControls}><StageControls vm={vm} /></div>
                <div className={styles.stageTools}>
                    {isFullScreen ? null : tool('smallStage', smallIcon, small, handleSmall)}
                    {isFullScreen ? null : tool('largeStage', largeIcon, !small, handleLarge)}
                    {tool(isFullScreen ? 'exitFullscreen' : 'fullscreen', isFullScreen ? exitIcon : fullIcon,
                        false, handleFull)}
                </div>
            </div>
            <div
                className={styles.stageBody}
                style={size}
            >
                <SimStage
                    sim={sim}
                    vm={vm}
                />
            </div>
        </div>
    );
};

StageFrame.propTypes = {
    vm: PropTypes.shape({}),
    stageSize: PropTypes.string,
    isFullScreen: PropTypes.bool,
    onSize: PropTypes.func,
    onFullScreen: PropTypes.func
};

export default connect(null, dispatch => ({
    onSize: s => dispatch(setStageSize(s)),
    onFullScreen: f => dispatch(setFullScreen(f))
}))(StageFrame);
