import PropTypes from 'prop-types';
import React from 'react';
import {openModal} from './index';
import AiChatTab from '../ai/AiChatTab.jsx';
import AiSettings from '../ai/AiSettings.jsx';
import ScreenDesigner from '../designer/ScreenDesigner.jsx';
import NexoraStage from '../stage/NexoraStage.jsx';
import StageControls from '../stage/StageControls.jsx';
import DeviceLibraryModal from '../device-library/DeviceLibraryModal.jsx';
import CodeModeButton from '../code-mode/CodeModeButton.jsx';
import CodeModeView from '../code-mode/CodeModeView.jsx';
import BuildButtons from '../build/BuildButtons.jsx';
import ToolchainSettings from '../build/ToolchainSettings.jsx';
import ConsolePanel from '../console/ConsolePanel.jsx';
import DeviceStatus from '../console/DeviceStatus.jsx';
import DebugPanel from '../debug/DebugPanel.jsx';
import AssetsDrawer from '../assets/AssetsDrawer.jsx';
import TopBar from '../shell/TopBar.jsx';
import AccountArea from '../account/AccountArea.jsx';
import SettingsModal from '../settings/SettingsModal.jsx';
import PluginsPanel from '../plugins/PluginsPanel.jsx';
import BrandLogo from '../brand/BrandLogo.jsx';
import ScreenRenderer from '../screen-render/ScreenRenderer.jsx';
import demo from '../../../../../fixtures/demo-project.json';

const demoPages = demo.ui.pages;
const demoPage = demoPages.find(p => p.isEntryPage) || demoPages[0];
const demoValues = {};
demo.logic.variables.forEach(v => {
    demoValues[v.id] = v.initialValue;
});

// ScreenRenderer 不是 {vm} 型挂载点，用示例项目的主页面预览
const ScreenRendererPreview = () => (
    <ScreenRenderer
        page={demoPage}
        values={demoValues}
        scale={1}
        mode="design"
    />
);

const MOUNTS = {
    AiChatTab,
    AiSettings,
    ScreenDesigner,
    ScreenRenderer: ScreenRendererPreview,
    NexoraStage,
    StageControls,
    DeviceLibraryModal,
    CodeModeButton,
    CodeModeView,
    BuildButtons,
    ToolchainSettings,
    ConsolePanel,
    DeviceStatus,
    DebugPanel,
    AssetsDrawer,
    TopBar,
    AccountArea,
    SettingsModal,
    PluginsPanel,
    BrandLogo
};

const handleOpenLibrary = () => openModal('deviceLibrary');

// 组件独立预览页：/nexora-preview.html?mount=ScreenDesigner
const Preview = ({vm, only}) => (
    <div style={{padding: 16, fontFamily: 'sans-serif'}}>
        <button
            data-testid="core-open-device-library"
            onClick={handleOpenLibrary}
        >
            {'openModal(deviceLibrary)'}
        </button>
        {Object.keys(MOUNTS).filter(n => !only || n === only)
            .map(name => {
                const Mount = MOUNTS[name];
                return (
                    <section
                        key={name}
                        style={{border: '1px solid #d9e3f2', margin: '8px 0', padding: 8}}
                    >
                        <small>{name}</small>
                        <Mount vm={vm} />
                    </section>
                );
            })}
    </div>
);

Preview.propTypes = {
    vm: PropTypes.shape({}),
    only: PropTypes.string
};

export default Preview;
