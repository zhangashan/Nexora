import PropTypes from 'prop-types';
import React from 'react';

import {useProject} from '../core';
import {findPage, sortedPages} from '../designer/page-ops';

// 舞台头部的屏幕信息：当前页面名称与分辨率。
const StageControls = () => {
    const project = useProject(s => s.project);
    const activePageId = useProject(s => s.activePageId);
    const pages = sortedPages(project);
    const page = findPage(project, activePageId) || pages[0] || null;
    const display = project.hardware && project.hardware.display;
    return (
        <div
            data-testid="stage-stage-controls"
            style={{
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                fontSize: 12,
                color: '#575E75',
                fontFamily: '"Helvetica Neue", Helvetica, Arial, sans-serif',
                padding: '0 6px',
                whiteSpace: 'nowrap',
                overflow: 'hidden'
            }}
        >
            <span
                data-testid="stage-page-name"
                style={{
                    fontWeight: 'bold',
                    backgroundColor: '#E5F0FF',
                    borderRadius: 12,
                    padding: '2px 8px'
                }}
            >
                {page ? page.name : '—'}
            </span>
            <span data-testid="stage-screen-size">
                {page ? `${page.width}×${page.height}` : ''}
            </span>
            {display ? <span style={{opacity: 0.8}}>{display.driverIc}</span> : null}
        </div>
    );
};

StageControls.propTypes = {
    vm: PropTypes.shape({})
};

export default StageControls;
