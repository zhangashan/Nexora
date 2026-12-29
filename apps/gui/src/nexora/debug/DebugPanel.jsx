import PropTypes from 'prop-types';
import React from 'react';
import messages from './messages';

// 占位组件。负责人：Nexora-设备通信与在线调试工程师
const DebugPanel = ({vm}) => (
    <div
        data-testid="debug-debug-panel"
        data-has-vm={vm ? 'true' : 'false'}
    >
        {messages['zh-cn']['nexora.debug.debugPanel']}
    </div>
);

DebugPanel.propTypes = {
    vm: PropTypes.shape({})
};

export default DebugPanel;
