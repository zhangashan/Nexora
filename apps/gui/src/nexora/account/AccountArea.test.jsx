/* eslint-env jest */
import React from 'react';
import {mount} from 'enzyme';
import {act} from 'react-dom/test-utils';

jest.mock('../../components/modal/modal.jsx', () => {
    const ReactLib = require('react');
    const MockModal = ({children}) => ReactLib.createElement('div', {'data-mock-modal': true}, children);
    return MockModal;
});

jest.mock('../core', () => {
    const modals = {};
    const listeners = new Set();
    const messages = Object.assign(
        {}, require('./messages').default['zh-cn'], require('../settings/messages').default['zh-cn']
    );
    return {
        useT: () => id => messages[id] || id,
        openModal: (name, params) => {
            modals[name] = {open: true, params: params || {}};
            listeners.forEach(fn => fn());
        },
        closeModal: name => {
            modals[name] = {open: false, params: {}};
            listeners.forEach(fn => fn());
        },
        useModal: name => {
            const [, force] = require('react').useReducer(n => n + 1, 0);
            require('react').useEffect(() => {
                listeners.add(force);
                return () => listeners.delete(force);
            }, [force]);
            return modals[name] || {open: false, params: {}};
        },
        __reset: () => {
            Object.keys(modals).forEach(k => delete modals[k]);
        }
    };
});

import {closeModal} from '../core';
import AccountArea from './AccountArea.jsx';
import {createLocalAccount, setLocalAccountForTest} from './local-account';

const memStorage = () => {
    const m = new Map();
    return {
        getItem: k => (m.has(k) ? m.get(k) : null),
        setItem: (k, v) => m.set(k, String(v)),
        removeItem: k => m.delete(k)
    };
};

const flush = async () => {
    await act(async () => {
        await new Promise(r => setTimeout(r, 400));
    });
};

const tid = (w, id) => {
    const f = w.find(`[data-testid="${id}"]`); const h = f.hostNodes(); return h.length ? h : f;
};

const setInput = (w, id, value) => {
    tid(w, id).simulate('change', {target: {value}});
};

describe('AccountArea', () => {
    let account;
    let wrapper;
    beforeEach(() => {
        account = createLocalAccount({storage: memStorage()});
        setLocalAccountForTest(account);
        ['login', 'account', 'settings'].forEach(closeModal);
    });
    afterEach(() => {
        if (wrapper) wrapper.unmount();
        wrapper = null;
        setLocalAccountForTest(null);
    });

    test('logged out shows 登录 and menu entries for login and settings', () => {
        wrapper = mount(<AccountArea />);
        expect(tid(wrapper, 'account-account-area').text()).toContain('登录');
        tid(wrapper, 'account-account-area').simulate('click');
        wrapper.update();
        expect(tid(wrapper, 'account-login').exists()).toBe(true);
        expect(tid(wrapper, 'account-settings').exists()).toBe(true);
    });

    test('register, show avatar and name, edit profile, change password, lock, logout', async () => {
        wrapper = mount(<AccountArea />);
        tid(wrapper, 'account-account-area').simulate('click');
        wrapper.update();
        tid(wrapper, 'account-login').simulate('click');
        wrapper.update();
        expect(tid(wrapper, 'account-login-dialog').exists()).toBe(true);

        tid(wrapper, 'account-tab-register').simulate('click');
        wrapper.update();
        setInput(wrapper, 'account-username', 'alice');
        setInput(wrapper, 'account-display-name', '爱丽丝');
        setInput(wrapper, 'account-password', 'secret1');
        setInput(wrapper, 'account-password-confirm', 'secret1');
        tid(wrapper, 'account-login-dialog').simulate('submit');
        await flush();
        wrapper.update();
        expect(account.getSession()).toMatchObject({username: 'alice', displayName: '爱丽丝'});
        expect(tid(wrapper, 'account-login-dialog').exists()).toBe(false);
        expect(tid(wrapper, 'account-display-name-label').text()).toBe('爱丽丝');
        expect(tid(wrapper, 'account-avatar').text()).toBe('爱');

        tid(wrapper, 'account-account-area').simulate('click');
        wrapper.update();
        expect(tid(wrapper, 'account-menu-user').text()).toContain('@alice');
        tid(wrapper, 'account-profile').simulate('click');
        wrapper.update();
        expect(tid(wrapper, 'account-profile-panel').exists()).toBe(true);
        setInput(wrapper, 'account-profile-display-name', 'Ali');
        setInput(wrapper, 'account-profile-email', 'ali@example.com');
        tid(wrapper, 'account-color-FF6680').simulate('click');
        wrapper.update();
        tid(wrapper, 'account-profile-panel').simulate('submit');
        await flush();
        wrapper.update();
        expect(account.getSession()).toMatchObject({
            displayName: 'Ali', email: 'ali@example.com', avatarColor: '#FF6680'
        });
        expect(tid(wrapper, 'account-success').text()).toContain('已保存');
        expect(tid(wrapper, 'account-display-name-label').text()).toBe('Ali');

        tid(wrapper, 'account-tab-security').simulate('click');
        wrapper.update();
        setInput(wrapper, 'account-old-password', 'wrong1');
        setInput(wrapper, 'account-new-password', 'secret2');
        setInput(wrapper, 'account-new-password-confirm', 'secret2');
        tid(wrapper, 'account-security-panel').find('form')
            .simulate('submit');
        await flush();
        wrapper.update();
        expect(tid(wrapper, 'account-error').text()).toContain('原密码错误');
        setInput(wrapper, 'account-old-password', 'secret1');
        tid(wrapper, 'account-security-panel').find('form')
            .simulate('submit');
        await flush();
        wrapper.update();
        expect(tid(wrapper, 'account-success').text()).toContain('密码已修改');

        tid(wrapper, 'account-lock').simulate('click');
        await flush();
        wrapper.update();
        expect(tid(wrapper, 'account-unlock-dialog').exists()).toBe(true);
        expect(tid(wrapper, 'account-account-area').text()).toContain('已锁定');
        setInput(wrapper, 'account-unlock-password', 'bad');
        tid(wrapper, 'account-unlock-dialog').simulate('submit');
        await flush();
        wrapper.update();
        expect(tid(wrapper, 'account-error').text()).toContain('密码错误');
        setInput(wrapper, 'account-unlock-password', 'secret2');
        tid(wrapper, 'account-unlock-dialog').simulate('submit');
        await flush();
        wrapper.update();
        expect(tid(wrapper, 'account-unlock-dialog').exists()).toBe(false);
        expect(account.getSession().locked).toBe(false);

        tid(wrapper, 'account-account-area').simulate('click');
        wrapper.update();
        tid(wrapper, 'account-logout').simulate('click');
        await flush();
        wrapper.update();
        expect(account.getSession()).toBeNull();
        expect(tid(wrapper, 'account-account-area').text()).toContain('登录');
    });

    test('login with wrong password shows error', async () => {
        await account.register({username: 'alice', password: 'secret1'});
        await account.logout();
        wrapper = mount(<AccountArea />);
        tid(wrapper, 'account-account-area').simulate('click');
        wrapper.update();
        tid(wrapper, 'account-login').simulate('click');
        wrapper.update();
        setInput(wrapper, 'account-username', 'alice');
        setInput(wrapper, 'account-password', 'bad');
        tid(wrapper, 'account-login-dialog').simulate('submit');
        await flush();
        wrapper.update();
        expect(tid(wrapper, 'account-error').text()).toContain('用户名或密码错误');
        setInput(wrapper, 'account-password', 'secret1');
        tid(wrapper, 'account-login-dialog').simulate('submit');
        await flush();
        wrapper.update();
        expect(tid(wrapper, 'account-display-name-label').text()).toBe('alice');
    });
});
