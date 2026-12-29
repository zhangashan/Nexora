import PropTypes from 'prop-types';
import React from 'react';
import {navigateTo} from '../core';
import styles from './device-status.css';
import {getDeviceState, subscribeDeviceState} from './deviceState';

// 负责人：Nexora-设备通信与在线调试工程师
// 顶栏设备连接状态。挂载契约：默认导出，props 仅 {vm}。

const STATUS_TEXT = {
    disconnected: '未连接',
    connecting: '连接中…',
    connected: '已连接',
    reconnecting: '重连中…',
    error: '连接错误'
};

const STATUS_CLASS = {
    disconnected: '',
    connecting: 'statusConnecting',
    connected: 'statusConnected',
    reconnecting: 'statusReconnecting',
    error: 'statusError'
};

class DeviceStatus extends React.Component {
    constructor (props) {
        super(props);
        this.state = {device: getDeviceState()};
        this.handleChange = this.handleChange.bind(this);
        this.handleClick = this.handleClick.bind(this);
    }

    componentDidMount () {
        this.unsubscribe = subscribeDeviceState(this.handleChange);
        this.handleChange(getDeviceState());
    }

    componentWillUnmount () {
        if (this.unsubscribe) this.unsubscribe();
    }

    handleChange (device) {
        this.setState({device});
    }

    handleClick () {
        navigateTo({view: 'console', tab: 'serial'});
    }

    render () {
        const {status, port, baudRate, simulated, error} = this.state.device;
        const text = STATUS_TEXT[status] || STATUS_TEXT.disconnected;
        const cls = [styles.deviceStatus, styles[STATUS_CLASS[status]] || ''].join(' ');
        const title = status === 'error' && error ? error :
            (port ? `${port}${baudRate ? ` @ ${baudRate}` : ''}` : '点击打开串口面板');
        return (
            <div
                className={cls}
                data-testid="console-device-status"
                data-status={status}
                data-has-vm={this.props.vm ? 'true' : 'false'}
                title={title}
                role="button"
                onClick={this.handleClick}
            >
                <span className={styles.dot} />
                <span data-testid="console-device-status-text">{text}</span>
                {port && status !== 'disconnected' && (
                    <span
                        className={styles.port}
                        data-testid="console-device-status-port"
                    >
                        {port}
                    </span>
                )}
                {simulated && status === 'connected' && <span className={styles.sim}>{'模拟'}</span>}
            </div>
        );
    }
}

DeviceStatus.propTypes = {
    vm: PropTypes.shape({})
};

export default DeviceStatus;
