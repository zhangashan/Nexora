import classNames from 'classnames';
import PropTypes from 'prop-types';
import React from 'react';
import {connect} from 'react-redux';
import MediaQuery from 'react-responsive';
import {Tab, Tabs, TabList, TabPanel} from 'react-tabs';
import tabStyles from 'react-tabs/style/react-tabs.css';
import VM from 'scratch-vm';

import Blocks from '../../containers/blocks.jsx';
import Loader from '../loader/loader.jsx';
import Box from '../box/box.jsx';
import MenuBar from '../menu-bar/menu-bar.jsx';
import Alerts from '../../containers/alerts.jsx';
import layout, {STAGE_SIZE_MODES} from '../../lib/layout-constants';
import {resolveStageSize} from '../../lib/screen-utils';
import {themeMap} from '../../lib/themes';
import {TAB_VISUAL_ORDER, CODE_MODE_INDEX} from '../../reducers/editor-tab';

import {useT} from '../../nexora/core/i18n';
import AiChatTab from '../../nexora/ai/AiChatTab.jsx';
import ScreenDesigner from '../../nexora/designer/ScreenDesigner.jsx';
import CodeModeView from '../../nexora/code-mode/CodeModeView.jsx';
import ConsolePanel from '../../nexora/console/ConsolePanel.jsx';
import DeviceLibraryModal from '../../nexora/device-library/DeviceLibraryModal.jsx';
import SettingsModal from '../../nexora/settings/SettingsModal.jsx';
import StageFrame from '../../nexora/shell/StageFrame.jsx';
import shellStyles from '../../nexora/shell/shell.css';
import aiIcon from '../../nexora/brand/icon-ai.svg';
import screenIcon from '../../nexora/brand/icon-screen.svg';
import addDisplayIcon from '../../nexora/brand/icon-add-display.svg';

import styles from './gui.css';
import codeIcon from './icon--code.svg';

const TABS = [
    {id: 'ai', icon: aiIcon, label: 'nexora.shell.tabAi'},
    {id: 'blocks', icon: codeIcon, label: 'nexora.shell.tabCode'},
    {id: 'screen', icon: screenIcon, label: 'nexora.shell.tabScreen'}
];

const GUIComponent = ({
    activeTabIndex,
    alertsVisible,
    basePath,
    blocksTabVisible,
    isFullScreen,
    isRtl,
    loading,
    onActivateTab,
    onExtensionButtonClick,
    stageSizeMode,
    theme,
    vm
}) => {
    const t = useT();
    const tabClassNames = {
        tabs: styles.tabs,
        tab: classNames(tabStyles.reactTabsTab, styles.tab),
        tabList: classNames(tabStyles.reactTabsTabList, styles.tabList),
        tabPanel: classNames(tabStyles.reactTabsTabPanel, styles.tabPanel),
        tabPanelSelected: classNames(tabStyles.reactTabsTabPanelSelected, styles.isSelected),
        tabSelected: classNames(tabStyles.reactTabsTabSelected, styles.isSelected)
    };
    const panel = (id, node) => (
        <TabPanel className={tabClassNames.tabPanel}>
            <div
                className={shellStyles.panel}
                data-testid={`shell-panel-${id}`}
            >{node}</div>
        </TabPanel>
    );

    return (<MediaQuery minWidth={layout.fullSizeMinWidth}>{isFullSize => {
        const stageSize = resolveStageSize(stageSizeMode, isFullSize);
        return (
            <Box
                className={styles.pageWrapper}
                dir={isRtl ? 'rtl' : 'ltr'}
            >
                {loading ? <Loader /> : null}
                {alertsVisible ? <Alerts className={styles.alertsContainer} /> : null}
                <DeviceLibraryModal vm={vm} />
                <SettingsModal vm={vm} />
                <MenuBar
                    className={styles.menuBarPosition}
                    vm={vm}
                />
                <Box className={styles.bodyWrapper}>
                    <Box className={styles.flexWrapper}>
                        <Box className={classNames(styles.editorWrapper, styles.nexoraEditor)}>
                            <Tabs
                                forceRenderTabPanel
                                className={classNames(tabClassNames.tabs, styles.nexoraTabs)}
                                selectedIndex={Math.max(0, TAB_VISUAL_ORDER.indexOf(activeTabIndex))}
                                selectedTabClassName={tabClassNames.tabSelected}
                                selectedTabPanelClassName={tabClassNames.tabPanelSelected}
                                onSelect={onActivateTab}
                            >
                                <TabList className={tabClassNames.tabList}>
                                    {TABS.map(tab => (
                                        <Tab
                                            className={tabClassNames.tab}
                                            data-testid={`shell-tab-${tab.id}`}
                                            key={tab.id}
                                        >
                                            <img
                                                draggable={false}
                                                src={tab.icon}
                                            />
                                            {t(tab.label)}
                                        </Tab>
                                    ))}
                                    {/* 代码模式没有可见标签，仅占位以满足 react-tabs 的配对要求 */}
                                    <Tab
                                        className={styles.hiddenTab}
                                        disabled={activeTabIndex !== CODE_MODE_INDEX}
                                    />
                                </TabList>
                                {panel('ai', <AiChatTab vm={vm} />)}
                                <TabPanel className={tabClassNames.tabPanel}>
                                    <Box className={styles.blocksWrapper}>
                                        <Blocks
                                            key={theme}
                                            canUseCloud={false}
                                            grow={1}
                                            isVisible={blocksTabVisible}
                                            options={{
                                                media: `${basePath}static/${themeMap[theme].blocksMediaFolder}/`
                                            }}
                                            stageSize={stageSize}
                                            theme={theme}
                                            vm={vm}
                                        />
                                    </Box>
                                    <Box className={styles.extensionButtonContainer}>
                                        <button
                                            className={styles.extensionButton}
                                            data-testid="shell-add-display"
                                            title={t('nexora.shell.addDisplay')}
                                            onClick={onExtensionButtonClick}
                                        >
                                            <img
                                                className={styles.extensionButtonIcon}
                                                draggable={false}
                                                src={addDisplayIcon}
                                            />
                                        </button>
                                    </Box>
                                </TabPanel>
                                {panel('screen', <ScreenDesigner vm={vm} />)}
                                {panel('code', <CodeModeView vm={vm} />)}
                            </Tabs>
                        </Box>
                        <Box className={classNames(styles.stageAndTargetWrapper, styles[stageSize])}>
                            <StageFrame
                                isFullScreen={isFullScreen}
                                stageSize={stageSize}
                                vm={vm}
                            />
                            <Box className={styles.targetWrapper}>
                                <div
                                    className={shellStyles.console}
                                    data-testid="shell-console-slot"
                                >
                                    <ConsolePanel vm={vm} />
                                </div>
                            </Box>
                        </Box>
                    </Box>
                </Box>
            </Box>
        );
    }}</MediaQuery>);
};

GUIComponent.propTypes = {
    activeTabIndex: PropTypes.number,
    alertsVisible: PropTypes.bool,
    basePath: PropTypes.string,
    blocksTabVisible: PropTypes.bool,
    isFullScreen: PropTypes.bool,
    isRtl: PropTypes.bool,
    loading: PropTypes.bool,
    onActivateTab: PropTypes.func,
    onExtensionButtonClick: PropTypes.func,
    stageSizeMode: PropTypes.oneOf(Object.keys(STAGE_SIZE_MODES)),
    theme: PropTypes.string,
    vm: PropTypes.instanceOf(VM)
};

GUIComponent.defaultProps = {
    basePath: './',
    loading: false,
    stageSizeMode: STAGE_SIZE_MODES.large
};

const mapStateToProps = state => ({
    stageSizeMode: state.scratchGui.stageSize.stageSize,
    theme: state.scratchGui.theme.theme
});

export default connect(mapStateToProps)(GUIComponent);
