import PropTypes from 'prop-types';
import React from 'react';
import messages from './messages';

// 占位组件。负责人：Nexora-UI屏幕设计器工程师
const AssetsDrawer = ({vm}) => (
    <div
        data-testid="assets-assets-drawer"
        data-has-vm={vm ? 'true' : 'false'}
    >
        {messages['zh-cn']['nexora.assets.assetsDrawer']}
    </div>
);

AssetsDrawer.propTypes = {
    vm: PropTypes.shape({})
};

export default AssetsDrawer;
