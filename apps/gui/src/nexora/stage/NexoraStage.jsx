import PropTypes from 'prop-types';
import React from 'react';
import bindAll from 'lodash.bindall';

import {useProject} from '../core';
import ScreenRenderer from '../screen-render/ScreenRenderer.jsx';
import {findPage, findWidget, sortedPages} from '../designer/page-ops';

const FONT = '"Helvetica Neue", Helvetica, Arial, sans-serif';
const BEZEL = 8;

const fromVmValue = (def, raw) => {
    if (!def) return raw;
    if (def.type === 'bool') return raw === true || raw === 'true' || (Number(raw) || 0) !== 0;
    if (def.type === 'int32' || def.type === 'float32') {
        const n = Number(raw);
        return isFinite(n) ? n : 0;
    }
    return String(raw);
};

/**
 * 统一读取舞台变量值：
 * - 运行态优先使用 runtimeValues；
 * - 空闲态先回退到项目变量初始值，再叠加 scratch-vm 舞台变量（兼容 0/1 与 bool）。
 * @param {object} project 项目模型
 * @param {object} vm scratch-vm 实例
 * @param {object|null} runtimeValues 模拟器传入的运行时变量值
 * @returns {object} 变量 ID 到值的映射
 */
export const resolveStageValues = (project, vm, runtimeValues) => {
    const vars = (project && project.logic && project.logic.variables) || [];
    const defs = {};
    const values = {};
    vars.forEach(def => {
        defs[def.id] = def;
        values[def.id] = def.initialValue;
    });
    if (runtimeValues) {
        return Object.assign(values, runtimeValues);
    }
    try {
        const runtime = vm && vm.runtime;
        const stage = runtime && typeof runtime.getTargetForStage === 'function' ? runtime.getTargetForStage() : null;
        if (stage && stage.variables) {
            Object.keys(stage.variables).forEach(id => {
                values[id] = fromVmValue(defs[id], stage.variables[id].value);
            });
        }
    } catch (e) {
        // 忽略无效 VM 实例
    }
    return values;
};

const entryPageId = project => {
    const pages = sortedPages(project);
    const entry = pages.find(p => p.isEntryPage) || pages[0];
    return entry ? entry.id : null;
};

// 舞台预览：与屏幕开发页共用 ScreenRenderer，支持空闲与模拟运行双态一致渲染。
class NexoraStage extends React.Component {
    static getDerivedStateFromProps (props, state) {
        const isRunning = typeof props.onWidgetEvent === 'function';
        if (!state.wasRunning && isRunning) {
            return {wasRunning: true, simPageId: entryPageId(props.project)};
        }
        if (state.wasRunning && !isRunning) {
            return {wasRunning: false, simPageId: null};
        }
        return null;
    }

    constructor (props) {
        super(props);
        const isRunning = typeof props.onWidgetEvent === 'function';
        this.state = {w: 0, h: 0, tick: 0, simPageId: null, wasRunning: isRunning};
        this.container = null;
        this.timer = null;
        bindAll(this, ['setContainer', 'updateBox', 'refresh', 'handleWidgetEvent']);
    }

    componentDidMount () {
        this.updateBox();
        if (typeof ResizeObserver === 'undefined') {
            window.addEventListener('resize', this.updateBox);
        } else if (this.container) {
            this.observer = new ResizeObserver(this.updateBox);
            this.observer.observe(this.container);
        }
        this.syncTimer();
    }

    componentDidUpdate (prevProps) {
        if (prevProps.vm !== this.props.vm || Boolean(prevProps.values) !== Boolean(this.props.values)) {
            this.syncTimer();
        }
    }

    componentWillUnmount () {
        window.removeEventListener('resize', this.updateBox);
        if (this.observer) this.observer.disconnect();
        this.clearTimer();
    }

    clearTimer () {
        if (this.timer) {
            clearInterval(this.timer);
            this.timer = null;
        }
    }

    syncTimer () {
        this.clearTimer();
        const {vm, values} = this.props;
        // 外部未提供实时 values 时，通过定时器轮询 VM 变量变化
        if (vm && vm.runtime && !values) {
            this.timer = setInterval(this.refresh, 250);
        }
    }

    setContainer (el) {
        this.container = el;
    }

    updateBox () {
        const el = this.container;
        if (!el) return;
        if (el.clientWidth !== this.state.w || el.clientHeight !== this.state.h) {
            this.setState({w: el.clientWidth, h: el.clientHeight});
        }
    }

    refresh () {
        this.setState(prev => ({tick: prev.tick + 1}));
    }

    getDisplayPage () {
        const {project, activePageId, onWidgetEvent} = this.props;
        const pages = sortedPages(project);
        const isRunning = typeof onWidgetEvent === 'function';
        if (isRunning && this.state.simPageId) {
            const simPage = findPage(project, this.state.simPageId);
            if (simPage) return simPage;
        }
        return findPage(project, activePageId) || pages[0] || null;
    }

    handleWidgetEvent (widgetId, eventType, value, meta) {
        const {project, onWidgetEvent} = this.props;
        if (eventType === 'onClick') {
            const page = this.getDisplayPage();
            const widget = findWidget(page, widgetId);
            const targetPageId = (meta && meta.navigatePageId) ||
                (widget && widget.props && widget.props.navigatePageId) || '';
            if (targetPageId && findPage(project, targetPageId)) {
                this.setState({simPageId: targetPageId});
            }
        }
        if (typeof onWidgetEvent === 'function') {
            onWidgetEvent(widgetId, eventType, value);
        }
    }

    render () {
        const {project, vm, values: runtimeValues, widgetOverrides, onWidgetEvent} = this.props;
        const page = this.getDisplayPage();
        const width = page ? page.width || 240 : 240;
        const height = page ? page.height || 320 : 320;
        const {w, h} = this.state;
        // 容器尚未测量时按 Scratch 大舞台宽度（480）显示
        const measured = w > 0 && h > 0;
        const availW = measured ? w - (2 * BEZEL) - 16 : 480;
        const availH = measured ? h - (2 * BEZEL) - 16 : Math.round(480 * height / width);
        const scale = Math.max(0.1, Math.min(availW / width, availH / height));
        const values = resolveStageValues(project, vm, runtimeValues);
        const isRunning = typeof onWidgetEvent === 'function';

        return (
            <div
                data-has-vm={vm ? 'true' : 'false'}
                data-page-id={page ? page.id : ''}
                data-running={isRunning ? 'true' : 'false'}
                data-testid="stage-nexora-stage"
                style={{
                    width: '100%',
                    height: '100%',
                    minHeight: Math.round((480 * height / width) + 32),
                    display: 'flex',
                    flexDirection: 'column',
                    fontFamily: FONT,
                    boxSizing: 'border-box'
                }}
            >
                <div
                    ref={this.setContainer}
                    style={{
                        flex: 1,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        backgroundColor: '#E9F1FC',
                        borderRadius: 8,
                        border: '1px solid rgba(0, 0, 0, 0.15)',
                        padding: BEZEL,
                        boxSizing: 'border-box',
                        overflow: 'hidden'
                    }}
                >
                    {page ? (
                        <div
                            style={{
                                padding: BEZEL,
                                backgroundColor: '#3B3F4A',
                                borderRadius: 12,
                                boxShadow: '0 2px 10px rgba(0,0,0,0.25)',
                                lineHeight: 0
                            }}
                        >
                            <ScreenRenderer
                                mode="run"
                                page={page}
                                scale={scale}
                                values={values}
                                widgetOverrides={widgetOverrides}
                                onWidgetEvent={isRunning ? this.handleWidgetEvent : null}
                            />
                        </div>
                    ) : (
                        <span style={{color: '#575E75', fontSize: 12}}>{'暂无页面'}</span>
                    )}
                </div>
            </div>
        );
    }
}

NexoraStage.propTypes = {
    vm: PropTypes.shape({runtime: PropTypes.shape({})}),
    project: PropTypes.shape({}).isRequired,
    activePageId: PropTypes.string,
    values: PropTypes.objectOf(PropTypes.oneOfType([PropTypes.bool, PropTypes.number, PropTypes.string])),
    widgetOverrides: PropTypes.objectOf(PropTypes.shape({})),
    onWidgetEvent: PropTypes.func
};

const NexoraStageMount = ({vm, values, widgetOverrides, onWidgetEvent}) => {
    const project = useProject(s => s.project);
    const activePageId = useProject(s => s.activePageId);
    return (
        <NexoraStage
            activePageId={activePageId}
            project={project}
            values={values}
            vm={vm}
            widgetOverrides={widgetOverrides}
            onWidgetEvent={onWidgetEvent}
        />
    );
};
NexoraStageMount.acceptsRuntimeProps = true;
NexoraStageMount.propTypes = {
    vm: PropTypes.shape({}),
    values: PropTypes.objectOf(PropTypes.oneOfType([PropTypes.bool, PropTypes.number, PropTypes.string])),
    widgetOverrides: PropTypes.objectOf(PropTypes.shape({})),
    onWidgetEvent: PropTypes.func
};

export {NexoraStage};
export default NexoraStageMount;
