import PropTypes from 'prop-types';
import React from 'react';

import {useProject} from '../core';
import ScreenRenderer from '../screen-render/ScreenRenderer.jsx';
import {findPage, sortedPages} from '../designer/page-ops';

const FONT = '"Helvetica Neue", Helvetica, Arial, sans-serif';
const BEZEL = 8;

/**
 * 读取舞台运行时变量值（scratch-vm），供绑定属性显示。
 * @param {object} vm scratch-vm 实例
 * @returns {object|null} 变量 ID 到值的映射，无 VM 时为 null
 */
const readVmValues = vm => {
    try {
        const runtime = vm && vm.runtime;
        const stage = runtime && typeof runtime.getTargetForStage === 'function' ? runtime.getTargetForStage() : null;
        if (!stage || !stage.variables) return null;
        const values = {};
        Object.keys(stage.variables).forEach(id => {
            values[id] = stage.variables[id].value;
        });
        return values;
    } catch (e) {
        return null;
    }
};

// 舞台预览：与屏幕开发页共用 ScreenRenderer 和当前页（activePageId）。
class NexoraStage extends React.Component {
    constructor (props) {
        super(props);
        this.state = {w: 0, h: 0, tick: 0};
        this.container = null;
        this.timer = null;
        this.setContainer = this.setContainer.bind(this);
        this.updateBox = this.updateBox.bind(this);
        this.refresh = this.refresh.bind(this);
    }
    componentDidMount () {
        this.updateBox();
        if (typeof ResizeObserver === 'undefined') {
            window.addEventListener('resize', this.updateBox);
        } else if (this.container) {
            this.observer = new ResizeObserver(this.updateBox);
            this.observer.observe(this.container);
        }
        const vm = this.props.vm;
        if (vm && vm.runtime) {
            // 模拟运行时变量变化后刷新预览
            this.timer = setInterval(this.refresh, 250);
        }
    }
    componentWillUnmount () {
        window.removeEventListener('resize', this.updateBox);
        if (this.observer) this.observer.disconnect();
        if (this.timer) clearInterval(this.timer);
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
    render () {
        const {project, activePageId, vm} = this.props;
        const pages = sortedPages(project);
        const page = findPage(project, activePageId) || pages[0] || null;
        const width = page ? page.width || 240 : 240;
        const height = page ? page.height || 320 : 320;
        const {w, h} = this.state;
        // 容器尚未测量时按 Scratch 大舞台宽度（480）显示
        const measured = w > 0 && h > 0;
        const availW = measured ? w - (2 * BEZEL) - 16 : 480;
        const availH = measured ? h - (2 * BEZEL) - 16 : Math.round(480 * height / width);
        const scale = Math.max(0.1, Math.min(availW / width, availH / height));
        const values = readVmValues(vm);

        return (
            <div
                data-testid="stage-nexora-stage"
                data-has-vm={vm ? 'true' : 'false'}
                data-page-id={page ? page.id : ''}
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
                                page={page}
                                values={values}
                                scale={scale}
                                mode="run"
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
    activePageId: PropTypes.string
};

const NexoraStageMount = ({vm}) => {
    const project = useProject(s => s.project);
    const activePageId = useProject(s => s.activePageId);
    return (
        <NexoraStage
            vm={vm}
            project={project}
            activePageId={activePageId}
        />
    );
};
NexoraStageMount.propTypes = {vm: PropTypes.shape({})};

export {NexoraStage};
export default NexoraStageMount;
