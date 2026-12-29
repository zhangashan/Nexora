import {bus, flushBlocks, getProjectState, getService, host, openModal} from '../core';
import {createBuildController} from './buildMachine';

// 模块级单例：组件重新挂载时保留任务状态。真实服务由 core 替换 host 即可接入。
let controller = null;

export const getBuildController = () => {
    if (!controller) {
        controller = createBuildController({
            host,
            getProject: () => getProjectState().project,
            beforeBuild: async () => {
                const bridge = getService('vmBridge');
                if (bridge) await bridge.flush();
                await flushBlocks();
            },
            onToolchainMissing: () => openModal('toolchainWizard')
        });
        bus.on('project.loaded', () => controller.reset());
    }
    return controller;
};

export const setBuildControllerForTest = next => {
    controller = next;
};
