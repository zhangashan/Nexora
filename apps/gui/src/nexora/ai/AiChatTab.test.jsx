/* eslint-env jest */
import React from 'react';
import {mount} from 'enzyme';

const mockDispatchPatch = jest.fn();
const mockUndo = jest.fn();
const mockFlushBlocks = jest.fn(() => Promise.resolve());
const mockPreviewPatch = jest.fn((project, patch) => ({
    ok: true,
    errors: [],
    diagnostics: [],
    diff: (patch.actions || []).map((a, idx) => ({
        actionId: `a${idx}`,
        index: idx,
        type: a.type,
        kind: a.type.includes('add') ? 'add' : 'update',
        targetId: (a.widget && a.widget.id) || `t${idx}`,
        summary: a.type === 'ui.add_widget' ? `新增控件 ${a.widget.name}` : `执行 ${a.type}`,
        before: null,
        after: a.widget || null,
        requiresConfirmation: false
    })),
    project
}));

const mockBusListeners = {};
jest.mock('../core', () => ({
    host: {
        simulated: false,
        ai: null,
        on: () => () => null
    },
    bus: {
        on: (ev, fn) => {
            (mockBusListeners[ev] = mockBusListeners[ev] || []).push(fn);
            return () => {
                mockBusListeners[ev] = (mockBusListeners[ev] || []).filter(f => f !== fn);
            };
        },
        emit: (ev, payload) => (mockBusListeners[ev] || []).forEach(fn => fn(payload))
    },
    getProjectState: () => ({
        project: {
            meta: {name: 'ESP32 温控器'},
            ui: {pages: [{id: 'page_main', name: '主页面', widgets: []}]}
        },
        revision: 3,
        activePageId: 'page_main',
        selectedWidgetIds: [],
        canUndo: true
    }),
    dispatchPatch: (...args) => mockDispatchPatch(...args),
    undo: (...args) => mockUndo(...args),
    flushBlocks: (...args) => mockFlushBlocks(...args),
    previewPatch: (...args) => mockPreviewPatch(...args)
}));

import AiChatTab from './AiChatTab.jsx';
import AiSettings, {configureAiSettings} from './AiSettings.jsx';
import {configureAiClientForTest} from './aiClient';

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

const createFakeAiHost = profiles => {
    const listeners = {};
    const savedProfiles = [...profiles];
    const keys = new Map();
    const chatCalls = [];
    const abortCalls = [];

    return {
        simulated: false,
        chatCalls,
        abortCalls,
        emit: (event, payload) => (listeners[event] || []).forEach(fn => fn(payload)),
        on: (event, fn) => {
            (listeners[event] = listeners[event] || []).push(fn);
            return () => {
                listeners[event] = (listeners[event] || []).filter(f => f !== fn);
            };
        },
        ai: {
            profiles: {
                list: jest.fn(() => Promise.resolve([...savedProfiles])),
                save: jest.fn(({profile}) => {
                    const idx = savedProfiles.findIndex(p => p.id === profile.id);
                    if (idx >= 0) savedProfiles[idx] = profile;
                    else savedProfiles.push(profile);
                    return Promise.resolve(profile);
                }),
                remove: jest.fn(({profileId}) => {
                    const idx = savedProfiles.findIndex(p => p.id === profileId);
                    if (idx >= 0) savedProfiles.splice(idx, 1);
                    return Promise.resolve();
                })
            },
            setKey: jest.fn(({profileId, apiKey}) => {
                keys.set(profileId, apiKey);
                return Promise.resolve();
            }),
            hasKey: jest.fn(({profileId}) => Promise.resolve(keys.has(profileId))),
            deleteKey: jest.fn(({profileId}) => {
                keys.delete(profileId);
                return Promise.resolve();
            }),
            test: jest.fn(() => Promise.resolve({ok: true, latencyMs: 42, resolvedModel: 'gpt-4.1'})),
            chat: jest.fn(req => {
                chatCalls.push(req);
                return Promise.resolve({requestId: 'req_real_1'});
            }),
            abort: jest.fn(req => {
                abortCalls.push(req);
                return Promise.resolve();
            })
        }
    };
};

describe('AiChatTab & AiSettings real backend integration', () => {
    beforeEach(() => {
        mockDispatchPatch.mockReset();
        mockUndo.mockReset();
        mockFlushBlocks.mockClear();
        mockPreviewPatch.mockClear();
        if (typeof window !== 'undefined' && window.localStorage) {
            window.localStorage.clear();
        }
    });

    afterEach(() => {
        configureAiClientForTest(null);
        configureAiSettings({});
    });

    test('AiChatTab streams real ai.chunk/ai.done, previews proposedPatch, applies and undoes', async () => {
        const fakeHost = createFakeAiHost([{
            id: 'p_openai',
            name: 'OpenAI',
            protocol: 'openai_compatible',
            baseUrl: 'https://api.openai.com/v1',
            model: 'gpt-4.1',
            isDefault: true
        }]);
        configureAiClientForTest(fakeHost);
        mockDispatchPatch.mockReturnValue({applied: true, patchId: 'patch_99', appliedActionCount: 1});

        const wrapper = mount(<AiChatTab vm={{}} />);
        await flush();
        wrapper.update();

        expect(wrapper.find('[data-testid="ai-profile-select"]').hostNodes()
            .prop('value')).toBe('p_openai');

        wrapper.find('[data-testid="ai-chat-input"]').hostNodes()
            .simulate('change', {target: {value: '加一个温度标签'}});
        wrapper.find('[data-testid="ai-send-button"]').hostNodes()
            .simulate('click');
        await flush();
        await flush();

        expect(mockFlushBlocks).toHaveBeenCalled();
        expect(fakeHost.chatCalls).toHaveLength(1);
        expect(fakeHost.chatCalls[0].profileId).toBe('p_openai');
        expect(fakeHost.chatCalls[0].project.meta.name).toBe('ESP32 温控器');

        // 推送流式增量块
        fakeHost.emit('ai.chunk', {requestId: 'req_real_1', delta: '好的，'});
        fakeHost.emit('ai.chunk', {requestId: 'req_real_1', delta: '已为你生成变更预览。'});
        wrapper.update();
        expect(wrapper.find('[data-testid="ai-message-list"]').text()).toContain('好的，已为你生成变更预览。');

        // 推送完成事件与结构化 proposedPatch
        const proposedPatch = {
            id: 'patch_ai_1',
            title: '添加温度标签',
            summary: '新增温度显示控件',
            source: 'ai',
            actions: [{
                type: 'ui.add_widget',
                pageId: 'page_main',
                widget: {id: 'w_temp', name: '温度标签', type: 'label'}
            }]
        };
        fakeHost.emit('ai.done', {
            requestId: 'req_real_1',
            status: 'done',
            message: {id: 'm_ai_1', role: 'assistant', content: '好的，已为你生成变更预览。', createdAt: ''},
            proposedPatch
        });
        wrapper.update();

        expect(wrapper.find('[data-testid="ai-proposal-card"]').hostNodes()).toHaveLength(1);
        expect(wrapper.find('[data-testid="ai-proposal-card"]').text()).toContain('新增控件 温度标签');

        // 点击应用补丁
        wrapper.find('[data-testid="ai-apply-patch"]').hostNodes()
            .simulate('click');
        wrapper.update();
        expect(mockDispatchPatch).toHaveBeenCalledWith(proposedPatch, {actionIds: ['a0'], expectedRevision: 3});
        expect(wrapper.find('[data-testid="ai-undo-patch"]').hostNodes()).toHaveLength(1);

        // 点击撤销
        wrapper.find('[data-testid="ai-undo-patch"]').hostNodes()
            .simulate('click');
        wrapper.update();
        expect(mockUndo).toHaveBeenCalledTimes(1);
        expect(wrapper.find('[data-testid="ai-notice"]').text()).toContain('已撤销');

        wrapper.unmount();
    });

    test('AiChatTab supports aborting an in-flight stream via host.ai.abort', async () => {
        const fakeHost = createFakeAiHost([{
            id: 'p_ollama',
            name: 'Ollama',
            protocol: 'ollama',
            baseUrl: 'http://127.0.0.1:11434',
            model: 'mimo-v2.6',
            isDefault: true
        }]);
        configureAiClientForTest(fakeHost);

        const wrapper = mount(<AiChatTab vm={{}} />);
        await flush();
        wrapper.update();

        wrapper.find('[data-testid="ai-chat-input"]').hostNodes()
            .simulate('change', {target: {value: '解释引脚配置'}});
        wrapper.find('[data-testid="ai-send-button"]').hostNodes()
            .simulate('click');
        await flush();
        await flush();
        wrapper.update();

        wrapper.find('[data-testid="ai-stop-button"]').hostNodes()
            .simulate('click');
        expect(fakeHost.abortCalls).toEqual([{requestId: 'req_real_1'}]);

        fakeHost.emit('ai.done', {requestId: 'req_real_1', status: 'aborted'});
        wrapper.update();
        expect(wrapper.find('[data-testid="ai-message-list"]').text()).toContain('已停止');
        wrapper.unmount();
    });

    test('AiSettings persists profiles via host.ai and never leaks plaintext API keys into profile JSON', async () => {
        const fakeHost = createFakeAiHost([]);
        configureAiClientForTest(fakeHost);
        const secretWrites = [];
        configureAiSettings({
            secretStore: {
                setKey: (id, key) => {
                    secretWrites.push([id, key]);
                    return Promise.resolve();
                },
                hasKey: () => Promise.resolve(secretWrites.length > 0),
                deleteKey: () => Promise.resolve()
            },
            probe: () => Promise.resolve({ok: true, latencyMs: 35, resolvedModel: 'gpt-4.1'})
        });

        const wrapper = mount(<AiSettings vm={{}} />);
        await flush();
        wrapper.update();

        wrapper.find('[data-testid="ai-proto-openai_compatible"]').hostNodes()
            .simulate('click', {currentTarget: {getAttribute: () => 'openai_compatible'}});
        wrapper.update();
        wrapper.find('[data-testid="ai-settings-name"]').hostNodes()
            .simulate('change', {target: {value: '我的 OpenAI'}});
        wrapper.find('[data-testid="ai-settings-apikey"]').hostNodes()
            .simulate('change', {target: {value: 'sk-secret-never-in-json'}});
        wrapper.find('[data-testid="ai-settings-save"]').hostNodes()
            .simulate('click');
        await flush();
        await flush();
        wrapper.update();

        expect(secretWrites).toHaveLength(1);
        expect(secretWrites[0][1]).toBe('sk-secret-never-in-json');
        expect(fakeHost.ai.profiles.save).toHaveBeenCalledTimes(1);
        const savedArg = fakeHost.ai.profiles.save.mock.calls[0][0].profile;
        expect(JSON.stringify(savedArg)).not.toContain('sk-secret-never-in-json');
        expect(wrapper.find('[data-testid="ai-settings-notice"]').text()).toContain('已保存配置');

        wrapper.unmount();
    });
});
