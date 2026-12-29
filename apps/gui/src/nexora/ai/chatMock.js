// AI 聊天页 P1 演示用 mock：流式回复播放器与演示数据。
// 纯逻辑，不依赖 React，便于在 Node 中单测。

export const MOCK_REPLY_TEXT = [
    '好的，我来帮你完成。根据当前项目上下文，我建议做以下修改：\n',
    '1. 在「主页面」添加一个标签控件，显示文字「温度：25℃」；\n',
    '2. 新建变量 temperature，并把它绑定到该标签的文本；\n',
    '3. 在积木区添加「当点击 开始按钮」脚本，每秒读取一次温度。\n\n',
    '下面是变更预览，请确认后点击「应用」。'
].join('');

export const MOCK_PROPOSAL = {
    title: '在主页面添加温度显示',
    items: [
        {id: 'a1', kind: '屏幕', summary: '新增控件 label「温度显示」到 主页面 (20, 40)'},
        {id: 'a2', kind: '变量', summary: '新增变量 temperature（数字，初始值 25）'},
        {id: 'a3', kind: '绑定', summary: '温度显示.text ← temperature'},
        {id: 'a4', kind: '积木', summary: '新增脚本：当 开始按钮 被点击 → 重复执行 设置 temperature'}
    ]
};

/**
 * 把文本切成流式 token：ASCII 连续字符按 1~3 个一组，其余字符（中文、标点）逐字。
 * @param {string} text 文本
 * @returns {string[]} token 列表
 */
export const tokenize = text => {
    const tokens = [];
    const chars = Array.from(String(text || ''));
    let buf = '';
    chars.forEach(ch => {
        if (/[A-Za-z0-9_.:]/.test(ch)) {
            buf += ch;
            if (buf.length >= 3) {
                tokens.push(buf);
                buf = '';
            }
            return;
        }
        if (buf) {
            tokens.push(buf);
            buf = '';
        }
        tokens.push(ch);
    });
    if (buf) tokens.push(buf);
    return tokens;
};

/**
 * 创建一个可停止的流式播放器。
 * @param {object} options 配置
 * @param {string[]} options.tokens token 列表
 * @param {number} [options.intervalMs] 每个 token 的间隔
 * @param {Function} options.onToken 每输出一个 token 时回调 (token, index)
 * @param {Function} [options.onDone] 结束回调 ({stopped, emitted})
 * @param {Function} [options.schedule] 定时器函数，默认 setTimeout
 * @param {Function} [options.cancel] 取消定时器函数，默认 clearTimeout
 * @returns {{start: Function, stop: Function, isRunning: Function}} 播放器
 */
export const createStreamPlayer = options => {
    const tokens = options.tokens || [];
    const intervalMs = typeof options.intervalMs === 'number' ? options.intervalMs : 40;
    const schedule = options.schedule || ((fn, ms) => setTimeout(fn, ms));
    const cancel = options.cancel || (id => clearTimeout(id));
    let index = 0;
    let timer = null;
    let running = false;
    let finished = false;

    const finish = stopped => {
        running = false;
        finished = true;
        timer = null;
        if (options.onDone) options.onDone({stopped: stopped, emitted: index});
    };

    const tick = () => {
        if (!running) return;
        if (index >= tokens.length) {
            finish(false);
            return;
        }
        const token = tokens[index];
        index += 1;
        options.onToken(token, index - 1);
        if (index >= tokens.length) {
            finish(false);
            return;
        }
        timer = schedule(tick, intervalMs);
    };

    return {
        start: () => {
            if (running || finished) return;
            running = true;
            timer = schedule(tick, intervalMs);
        },
        stop: () => {
            if (!running) return;
            if (timer !== null) cancel(timer);
            finish(true);
        },
        isRunning: () => running
    };
};

let seq = 0;
export const nextMessageId = () => {
    seq += 1;
    return `msg_${seq}`;
};
