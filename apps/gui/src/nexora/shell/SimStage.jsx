import PropTypes from 'prop-types';
import React, {useCallback, useEffect, useRef, useState} from 'react';
import {applyWidgetOverrides} from '@nexora/contracts';
import GreenFlag from '../../components/green-flag/green-flag.jsx';
import StopAll from '../../components/stop-all/stop-all.jsx';
import NexoraStage from '../stage/NexoraStage.jsx';
import ScreenRenderer from '../screen-render/ScreenRenderer.jsx';
import {useProject, useT} from '../core';
import {getSim, readSimState} from '../core/sim';
import styles from './shell.css';

const noop = () => {};
const IDLE = {running: false, pageId: null, values: {}, widgetOverrides: {}};

export const useSimState = vm => {
    const sim = getSim(vm);
    const [state, setState] = useState(() => (sim ? readSimState(sim) : IDLE));
    useEffect(() => {
        if (!sim) return noop;
        setState(readSimState(sim));
        return sim.subscribe(() => setState(readSimState(sim)));
    }, [sim]);
    return state;
};

export const SimControls = ({vm, running}) => {
    const t = useT();
    const start = useCallback(() => {
        const sim = getSim(vm);
        if (sim) sim.start();
    }, [vm]);
    const stop = useCallback(() => {
        const sim = getSim(vm);
        if (sim) sim.stop();
    }, [vm]);
    return (
        <div
            className={styles.simControls}
            data-running={running ? 'true' : 'false'}
            data-testid="shell-sim-controls"
        >
            <GreenFlag
                active={running}
                data-testid="shell-sim-start"
                title={t('nexora.shell.simStart')}
                onClick={start}
            />
            <StopAll
                active={running}
                data-testid="shell-sim-stop"
                title={t('nexora.shell.simStop')}
                onClick={stop}
            />
        </div>
    );
};
SimControls.propTypes = {vm: PropTypes.shape({}), running: PropTypes.bool};

const MARGIN = 32;

// 过渡适配：NexoraStage 尚未接收运行时 props 时，运行期间直接接 ScreenRenderer。
const RuntimeStage = ({page, values, widgetOverrides, onWidgetEvent}) => {
    const ref = useRef(null);
    const [box, setBox] = useState({w: 480, h: 360});
    useEffect(() => {
        const el = ref.current;
        const measure = () => {
            if (el.clientWidth && el.clientHeight) setBox({w: el.clientWidth, h: el.clientHeight});
        };
        measure();
        if (typeof ResizeObserver === 'undefined') {
            window.addEventListener('resize', measure);
            return () => window.removeEventListener('resize', measure);
        }
        const ro = new ResizeObserver(measure);
        ro.observe(el);
        return () => ro.disconnect();
    }, []);
    const scale = Math.max(0.1, Math.min((box.w - MARGIN) / page.width, (box.h - MARGIN) / page.height));
    // 渲染器的控件外层铺满整屏，这里按坐标命中最上层控件
    const hit = useCallback(e => {
        const screen = ref.current.querySelector('[data-testid="screen-render-screen"]');
        if (!screen) return;
        const r = screen.getBoundingClientRect();
        const x = (e.clientX - r.left) / scale;
        const y = (e.clientY - r.top) / scale;
        const found = page.widgets
            .filter(w => w.visible !== false && !w.disabled &&
                x >= w.x && x <= w.x + w.width && y >= w.y && y <= w.y + w.height)
            .sort((a, b) => (b.zIndex || 0) - (a.zIndex || 0))[0];
        if (found) onWidgetEvent(found.id, 'onClick');
    }, [page, scale, onWidgetEvent]);
    return (
        <div
            ref={ref}
            className={styles.simStage}
            data-page-id={page.id}
            data-testid="shell-sim-stage"
            onClick={hit}
        >
            <div className={styles.simBezel}>
                <ScreenRenderer
                    mode="run"
                    page={applyWidgetOverrides(page, widgetOverrides)}
                    scale={scale}
                    values={values}
                    widgetOverrides={widgetOverrides}
                />
            </div>
        </div>
    );
};
RuntimeStage.propTypes = {
    page: PropTypes.shape({
        id: PropTypes.string,
        width: PropTypes.number,
        height: PropTypes.number,
        widgets: PropTypes.arrayOf(PropTypes.shape({}))
    }),
    values: PropTypes.shape({}),
    widgetOverrides: PropTypes.shape({}),
    onWidgetEvent: PropTypes.func
};

export const SimStage = ({vm, sim}) => {
    const pages = useProject(s => s.project.ui.pages);
    const activePageId = useProject(s => s.activePageId);
    const onWidgetEvent = useCallback((widgetId, eventType, value) => {
        const runtime = getSim(vm);
        if (!runtime) return;
        if (typeof value !== 'undefined' && runtime.setWidgetValue) runtime.setWidgetValue(widgetId, null, value);
        runtime.triggerEvent(widgetId, eventType || 'onClick');
    }, [vm]);
    if (NexoraStage.acceptsRuntimeProps) {
        return (
            <NexoraStage
                vm={vm}
                values={sim.running ? sim.values : null}
                widgetOverrides={sim.widgetOverrides}
                onWidgetEvent={sim.running ? onWidgetEvent : null}
            />
        );
    }
    const page = pages.find(p => p.id === (sim.pageId || activePageId)) || pages[0];
    if (!sim.running || !page) return <NexoraStage vm={vm} />;
    return (
        <RuntimeStage
            page={page}
            values={sim.values}
            widgetOverrides={sim.widgetOverrides}
            onWidgetEvent={onWidgetEvent}
        />
    );
};
SimStage.propTypes = {
    vm: PropTypes.shape({}),
    sim: PropTypes.shape({
        running: PropTypes.bool,
        pageId: PropTypes.string,
        values: PropTypes.shape({}),
        widgetOverrides: PropTypes.shape({})
    })
};
