import PropTypes from 'prop-types';
import React from 'react';

import {useProject} from '../core';
import AssetDrawer from '../designer/AssetDrawer.jsx';

// 独立资源抽屉入口：委托给屏幕设计器的真实资源抽屉（designer/AssetDrawer），
// 并从 core 项目状态读取资源列表与归档文件，保证导入/重命名/删除与设计器共用同一份数据。
const AssetsDrawer = ({vm}) => {
    void vm;
    const project = useProject(s => s.project);
    const entries = (project && project.assets && project.assets.entries) || [];
    const extraFiles = (project && project.extraFiles) || null;
    return (
        <div data-testid="assets-assets-drawer">
            <AssetDrawer
                entries={entries}
                extraFiles={extraFiles}
            />
        </div>
    );
};

AssetsDrawer.propTypes = {
    vm: PropTypes.shape({})
};

export default AssetsDrawer;
