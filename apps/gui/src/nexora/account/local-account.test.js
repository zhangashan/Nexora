/* eslint-env jest */
import {createLocalAccount, STORAGE_KEY, initialsOf} from './local-account';

const memStorage = () => {
    const m = new Map();
    return {
        getItem: k => (m.has(k) ? m.get(k) : null),
        setItem: (k, v) => m.set(k, String(v)),
        removeItem: k => m.delete(k),
        dump: () => Array.from(m.values()).join('')
    };
};

const expectError = async (p, msg) => {
    let err = null;
    try {
        await p;
    } catch (e) {
        err = e;
    }
    expect(err).not.toBeNull();
    expect(err.message).toContain(msg);
};

describe('local account service', () => {
    let storage;
    let account;
    beforeEach(() => {
        storage = memStorage();
        account = createLocalAccount({storage});
    });

    test('register signs in and stores only salted PBKDF2 hash', async () => {
        const s = await account.register({username: 'alice', password: 'secret1', displayName: '爱丽丝'});
        expect(s).toMatchObject({username: 'alice', displayName: '爱丽丝', kind: 'local', locked: false});
        expect(account.getSession()).toEqual(s);
        const raw = storage.getItem(STORAGE_KEY);
        expect(raw).not.toContain('secret1');
        const user = JSON.parse(raw).users[0];
        expect(user.hash).toMatch(/^[0-9a-f]{64}$/);
        expect(user.salt).toMatch(/^[0-9a-f]{32}$/);
        expect(user.iterations).toBeGreaterThanOrEqual(100000);
    });

    test('same password yields different hashes', async () => {
        await account.register({username: 'alice', password: 'secret1'});
        await account.register({username: 'bobby', password: 'secret1'});
        const users = JSON.parse(storage.getItem(STORAGE_KEY)).users;
        expect(users[0].hash).not.toBe(users[1].hash);
    });

    test('validation and duplicate usernames', async () => {
        await account.register({username: 'Alice', password: 'secret1'});
        await expectError(account.register({username: 'alice', password: 'secret1'}), '用户名已存在');
        await expectError(account.register({username: 'ab', password: 'secret1'}), '用户名');
        await expectError(account.register({username: 'carol', password: '123'}), '至少 6 位');
    });

    test('login, logout and persistence across instances', async () => {
        await account.register({username: 'Alice', password: 'secret1'});
        await account.logout();
        expect(account.getSession()).toBeNull();
        await expectError(account.login({username: 'alice', password: 'nope12'}), '用户名或密码错误');
        await expectError(account.login({username: 'ghost', password: 'secret1'}), '用户名或密码错误');
        const s = await account.login({username: 'ALICE', password: 'secret1'});
        expect(s.username).toBe('Alice');
        const again = createLocalAccount({storage});
        expect(again.getSession().username).toBe('Alice');
    });

    test('locks login after repeated failures', async () => {
        let now = 1000;
        account = createLocalAccount({storage, now: () => now});
        await account.register({username: 'alice', password: 'secret1'});
        for (let i = 0; i < 5; i++) {
            await expectError(account.login({username: 'alice', password: 'bad'}), '用户名或密码错误');
        }
        await expectError(account.login({username: 'alice', password: 'secret1'}), '失败次数过多');
        now += 31000;
        await expect(account.login({username: 'alice', password: 'secret1'}))
            .resolves.toMatchObject({username: 'alice'});
    });

    test('profile update: name, email, note, color, icon, avatar', async () => {
        await account.register({username: 'alice', password: 'secret1'});
        const png = 'data:image/png;base64,iVBORw0KGgo=';
        const s = await account.updateProfile({
            displayName: 'Ali',
            email: 'ali@example.com',
            note: 'hi',
            avatarColor: '#FF6680',
            avatarIcon: '🚀',
            avatarDataUrl: png
        });
        expect(s).toMatchObject({
            displayName: 'Ali',
            email: 'ali@example.com',
            note: 'hi',
            avatarColor: '#FF6680',
            avatarIcon: '🚀',
            avatarDataUrl: png
        });
        expect(account.getSession().displayName).toBe('Ali');
        const cleared = await account.updateProfile({avatarDataUrl: null, displayName: ''});
        expect(cleared.avatarDataUrl).toBeUndefined();
        expect(cleared.displayName).toBe('alice');
        await expectError(account.updateProfile({email: 'not-an-email'}), '邮箱');
        await expectError(account.updateProfile({avatarColor: 'red'}), '颜色');
        await account.logout();
        await expectError(account.updateProfile({displayName: 'x'}), '尚未登录');
    });

    test('change password', async () => {
        await account.register({username: 'alice', password: 'secret1'});
        await expectError(account.changePassword({oldPassword: 'wrong1', newPassword: 'secret2'}), '原密码错误');
        await expectError(account.changePassword({oldPassword: 'secret1', newPassword: '123'}), '新密码至少');
        await expectError(account.changePassword({oldPassword: 'secret1', newPassword: 'secret1'}), '不能与原密码相同');
        await account.changePassword({oldPassword: 'secret1', newPassword: 'secret2'});
        expect(storage.getItem(STORAGE_KEY)).not.toContain('secret2');
        await account.logout();
        await expectError(account.login({username: 'alice', password: 'secret1'}), '用户名或密码错误');
        await expect(account.login({username: 'alice', password: 'secret2'}))
            .resolves.toMatchObject({username: 'alice'});
    });

    test('session lock and unlock', async () => {
        await account.register({username: 'alice', password: 'secret1'});
        await account.lock();
        expect(account.getSession().locked).toBe(true);
        expect(createLocalAccount({storage}).getSession().locked).toBe(true);
        await expectError(account.updateProfile({displayName: 'x'}), '锁定');
        await expectError(account.unlock('wrong1'), '密码错误');
        const s = await account.unlock('secret1');
        expect(s.locked).toBe(false);
        await account.lock();
        await account.logout();
        expect(account.getSession()).toBeNull();
    });

    test('subscribers are notified', async () => {
        const seen = [];
        const off = account.subscribe(s => seen.push(s && s.username));
        await account.register({username: 'alice', password: 'secret1'});
        await account.logout();
        off();
        expect(seen).toEqual(['alice', null]);
    });

    test('initials', () => {
        expect(initialsOf('爱丽丝')).toBe('爱');
        expect(initialsOf('john doe')).toBe('JD');
        expect(initialsOf('')).toBe('?');
    });
});
