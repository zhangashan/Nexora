import PropTypes from 'prop-types';
import React from 'react';
import {compose} from 'redux';
import {connect} from 'react-redux';
import ReactModal from 'react-modal';
import VM from 'scratch-vm';

import ErrorBoundaryHOC from '../lib/error-boundary-hoc.jsx';
import {getIsError} from '../reducers/project-state';
import {activateTab, BLOCKS_TAB_INDEX, TAB_VIEWS, TAB_VISUAL_ORDER} from '../reducers/editor-tab';
import FontLoaderHOC from '../lib/font-loader-hoc.jsx';
import LocalizationHOC from '../lib/localization-hoc.jsx';
import ProjectFetcherHOC from '../lib/project-fetcher-hoc.jsx';
import TitledHOC from '../lib/titled-hoc.jsx';
import vmListenerHOC from '../lib/vm-listener-hoc.jsx';
import vmManagerHOC from '../lib/vm-manager-hoc.jsx';
import makeBlocks from '../lib/blocks';
import GUIComponent from '../components/gui/gui.jsx';
import {bus, getCurrentView, hasUndoHandler, isPatchLatest, navigateTo, openModal, redoPatch, registerUndo, undoPatch}
    from '../nexora/core';
import {setI18nLocale} from '../nexora/core/i18n';
import {attachVm, ensureBlocksLoaded, flushBlocks} from '../nexora/core/vm-sync';
import '../nexora/core/project-io';

const handleSelect = i => navigateTo(TAB_VIEWS[TAB_VISUAL_ORDER[i]]);
const handleAddDisplay = () => openModal('deviceLibrary');

let ScratchBlocks = null;
const workspace = () => ScratchBlocks && ScratchBlocks.getMainWorkspace();

// 积木页默认撤销路由；blocks 模块可用 registerUndo('blocks', ...) 覆盖
const blocksUndo = {
    undo: () => {
        const ws = workspace();
        if (!isPatchLatest() && ws && ws.undoStack_.length) ws.undo(false);
        else undoPatch();
    },
    redo: () => {
        const ws = workspace();
        if (!isPatchLatest() && ws && ws.redoStack_.length) ws.undo(true);
        else redoPatch();
    },
    canUndo: () => true,
    canRedo: () => true
};

class GUI extends React.Component {
    constructor (props) {
        super(props);
        setI18nLocale(props.locale);
        attachVm(props.vm);
        this.state = {booting: !props.vm.runtime.getTargetForStage(), bootError: null};
        ScratchBlocks = makeBlocks(props.vm, false);
    }
    componentDidMount () {
        this.props.onVmInit(this.props.vm);
        ensureBlocksLoaded().then(
            () => this.setState({booting: false}),
            bootError => this.setState({booting: false, bootError})
        );
        this.offNav = bus.on('nav.changed', ({target}) => {
            const index = TAB_VIEWS.indexOf(target.view);
            if (index >= 0 && index !== this.props.activeTabIndex) {
                flushBlocks();
                this.props.onActivateTab(index);
            }
        });
        if (getCurrentView() === 'blocks' && !hasUndoHandler()) this.offUndo = registerUndo('blocks', blocksUndo);
    }
    componentDidUpdate (prevProps) {
        if (prevProps.locale !== this.props.locale) setI18nLocale(this.props.locale);
        if (prevProps.vm !== this.props.vm) attachVm(this.props.vm);
        const view = TAB_VIEWS[this.props.activeTabIndex];
        if (view && view !== getCurrentView()) navigateTo(view);
    }
    componentWillUnmount () {
        this.offNav();
        if (this.offUndo) this.offUndo();
    }
    render () {
        if (this.props.isError) throw new Error(`Nexora GUI error: ${this.props.error}`);
        if (this.state.bootError) throw new Error(`Nexora GUI error: ${this.state.bootError}`);
        const {fetchingProject, isLoading, ...rest} = this.props;
        return (
            <GUIComponent
                activeTabIndex={rest.activeTabIndex}
                alertsVisible={rest.alertsVisible}
                basePath={rest.basePath}
                blocksTabVisible={rest.activeTabIndex === BLOCKS_TAB_INDEX}
                isFullScreen={rest.isFullScreen}
                isRtl={rest.isRtl}
                loading={Boolean(fetchingProject || isLoading || this.state.booting)}
                vm={rest.vm}
                onActivateTab={handleSelect}
                onExtensionButtonClick={handleAddDisplay}
            />
        );
    }
}

GUI.propTypes = {
    activeTabIndex: PropTypes.number,
    error: PropTypes.oneOfType([PropTypes.object, PropTypes.string]),
    fetchingProject: PropTypes.bool,
    isError: PropTypes.bool,
    isLoading: PropTypes.bool,
    locale: PropTypes.string,
    onActivateTab: PropTypes.func,
    onVmInit: PropTypes.func,
    vm: PropTypes.instanceOf(VM).isRequired
};

GUI.defaultProps = {
    onVmInit: () => {}
};

const mapStateToProps = state => {
    const loadingState = state.scratchGui.projectState.loadingState;
    return {
        activeTabIndex: state.scratchGui.editorTab.activeTabIndex,
        alertsVisible: state.scratchGui.alerts.visible,
        error: state.scratchGui.projectState.error,
        isError: getIsError(loadingState),
        isFullScreen: state.scratchGui.mode.isFullScreen,
        isRtl: state.locales.isRtl,
        locale: state.locales.locale,
        vm: state.scratchGui.vm
    };
};

const mapDispatchToProps = dispatch => ({
    onActivateTab: tab => dispatch(activateTab(tab))
});

const ConnectedGUI = connect(mapStateToProps, mapDispatchToProps)(GUI);

const WrappedGui = compose(
    LocalizationHOC,
    ErrorBoundaryHOC('Top Level App'),
    FontLoaderHOC,
    ProjectFetcherHOC,
    TitledHOC,
    vmListenerHOC,
    vmManagerHOC
)(ConnectedGUI);

WrappedGui.setAppElement = ReactModal.setAppElement;

export default WrappedGui;
