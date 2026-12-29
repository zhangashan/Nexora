import PropTypes from 'prop-types';
import React from 'react';
import TopBar from '../../nexora/shell/TopBar.jsx';

// Nexora 顶栏：渲染与文件操作交给 nexora/shell/TopBar
const MenuBar = ({className, vm}) => (
    <div className={className}>
        <TopBar vm={vm} />
    </div>
);

MenuBar.propTypes = {
    className: PropTypes.string,
    vm: PropTypes.shape({})
};

export default MenuBar;
