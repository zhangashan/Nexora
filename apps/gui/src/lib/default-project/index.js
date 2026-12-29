import {createBlankVmProject} from '@nexora/contracts';
/* eslint-disable import/no-unresolved */
import backdrop from '!raw-loader!./cd21514d0531fdffb22204e0ec5ed84a.svg?';
/* eslint-enable import/no-unresolved */

// 空白项目：只有一个 Stage 目标
const defaultProject = () => [{
    id: 0,
    assetType: 'Project',
    dataFormat: 'JSON',
    data: JSON.stringify(createBlankVmProject())
}, {
    id: 'cd21514d0531fdffb22204e0ec5ed84a',
    assetType: 'ImageVector',
    dataFormat: 'SVG',
    data: new TextEncoder().encode(backdrop)
}];

export default defaultProject;
