// 纯逻辑单测：桌面端复用旧的空会话（没有 session/created）时，镜像群在首条用户消息时补建。
// 不连飞书、不连 DSH。
// 用法：node --import ../../tmp/mirror-test-register.mjs test/mirror-late.test.mjs
//   （宿主注入包 @deepseek-ai/* 与 SessionBinder 由 loader 钩子替换为最小桩）
import assert from 'node:assert/strict';
import { SessionMirror } from '../lib/mirror.js';

const SESSION = 'session-cacee741-f29a-4bbc-bf61-b48546a2653d';
const CHAT = 'oc_new';
const DAY = 24 * 3600 * 1000;
const TITLE = '评估TREE harness改进意见';
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const userText = (text, time, surface) => ({ seq: 0, type: 'user/message', time, data: { source: { kind: 'user', surface }, content: [{ type: 'text', text }] } });
const assistantText = (text, time) => ({ seq: 0, type: 'assistant/message', time, data: { message: { content: [{ type: 'text', text }] } } });
const turnEnd = (time) => ({ seq: 0, type: 'turn/end', time, data: { reason: { kind: 'completed' } } });

/**
 * 一个可驱动的镜像路由器。`log` 是会话的事件日志（宿主在派发前已追加该事件），
 * `deliver(event)` 模拟宿主：先追加、再派发。
 */
function makeMirror(options = {}) {
    const now = Date.now();
    const log = [...(options.log ?? [])];
    const state = {
        pairedOperators: ['ou_op'],
        chatBindings: { ...(options.chatBindings ?? {}) },
        sessionToChat: { ...(options.sessionToChat ?? {}) },
    };
    const calls = { create: [], cards: [], texts: [] };
    const lark = {
        createChatGroup: async (name, ids) => {
            await wait(options.createDelay ?? 5);
            calls.create.push({ name, ids });
            // “传了 undefined”表示建群失败，“没传”才是默认成功。
            return Object.hasOwn(options, 'createResult') ? options.createResult : CHAT;
        },
        sendCard: async (chatId, card) => {
            await wait(5);
            calls.cards.push({ chatId, text: card.elements[0].content });
            return 'om_card';
        },
        sendText: async (chatId, text) => {
            calls.texts.push({ chatId, text });
            return 'om_text';
        },
        replyCard: async () => {
            calls.cards.push({ via: 'reply' });
            return 'om_reply';
        },
        updateChatName: async () => true,
    };
    const mirror = new SessionMirror({
        ctx: { logger: { info() {}, warn() {} } },
        config: {
            mirrorMode: options.mirrorMode ?? 'group',
            mirrorGroupPrefix: 'DSH',
            mirrorInstance: 'Laptop',
            mirrorGuestMode: 'mention',
            groupChats: 'off',
        },
        lark,
        store: { get: () => state, update: async (patch) => { Object.assign(state, patch); } },
        allowlist: [],
    });
    const session = {
        id: SESSION,
        header: { createdAt: now - 20 * DAY, ...(options.header ?? {}) },
        snapshotEvents: options.unreadableLog ? () => { throw new Error('no log'); } : () => log,
    };
    return {
        mirror, calls, state, session,
        deliver(event) {
            log.push(event);
            mirror.onSessionEvent(session, event);
        },
    };
}

// --- 群名：会话对象上没有标题时，取宿主通告过的标题，再不行才是占位 ----------------
{
    const now = Date.now();
    const titled = { id: SESSION, header: {}, snapshotEvents: () => [{ type: 'session/title', time: now, data: { title: TITLE } }] };
    let x = makeMirror({ log: titled.snapshotEvents() });
    x.mirror.startedAt = now;
    await x.mirror.mirrorSession(x.session);
    assert.equal(x.calls.create[0].name, `DSH-Laptop-${TITLE}`, 'group name comes from the announced title');
    assert.equal(x.state.sessionToChat[SESSION], CHAT, 'the session is bound to the new group');

    x = makeMirror();
    await x.mirror.mirrorSession(x.session);
    assert.equal(x.calls.create[0].name, `DSH-Laptop-新会话 ${SESSION.replace('session-', '').slice(0, 8)}`, 'placeholder when nothing is known');

    const headerTitled = { ...x.session, title: '对象标题' };
    x = makeMirror();
    await x.mirror.mirrorSession({ ...headerTitled, header: { title: '头部标题' } });
    assert.equal(x.calls.create[0].name, 'DSH-Laptop-头部标题', 'a header title wins');
}

// --- 报告的缺陷：旧的空会话里开始对话，没有 session/created ----------------------
{
    const now = Date.now();
    // 11-14 建的空会话；今天第一句话和标题已经在日志里；下一句由桌面端发出。
    const x = makeMirror({ createDelay: 30, log: [userText('第一句', now - 600e3), { type: 'session/title', time: now - 590e3, data: { title: TITLE } }] });
    x.deliver(userText('第二句', now));
    assert.equal(x.calls.create.length, 0, 'group creation is in flight, nothing created synchronously');
    assert.equal(x.mirror.pendingMessages.get(SESSION).length, 1, 'the message waits for its group');
    // 群还在建的时候回答就到了
    x.deliver(assistantText('最终回复', now + 10));
    x.deliver(turnEnd(now + 20));
    await wait(90);
    assert.equal(x.calls.create.length, 1, 'exactly one group');
    assert.equal(x.calls.create[0].name, `DSH-Laptop-${TITLE}`, 'named after the title, not a placeholder');
    assert.deepEqual(x.calls.create[0].ids, ['ou_op']);
    assert.equal(x.state.sessionToChat[SESSION], CHAT, 'binding persisted');
    assert.equal(x.state.chatBindings[CHAT].title, TITLE);
    assert.deepEqual(x.calls.texts, [{ chatId: CHAT, text: '👤 用户：第二句' }], 'the waiting user message is flushed once');
    assert.equal(x.calls.cards.length, 2, 'welcome card + the held answer, exactly once');
    assert.match(x.calls.cards[0].text, /已绑定 DSH 会话/);
    assert.equal(x.calls.cards[1].text, '最终回复');
    assert.equal(x.mirror.pendingAnswers.size, 0, 'no answer left behind');
    assert.equal(x.mirror.pending.has(SESSION), false);
}

// --- 事件尚未入日志：这条消息本身就是第一句 --------------------------------------
{
    const now = Date.now();
    const x = makeMirror();
    x.deliver(userText('全新的第一句', now));
    await wait(60);
    assert.equal(x.calls.create.length, 1, 'the first message itself dates the session');
    assert.match(x.calls.create[0].name, /新会话 cacee741/);
}

// --- 不补建：第一句话早已超过窗口 -----------------------------------------------
{
    const now = Date.now();
    const x = makeMirror({ log: [userText('八天前', now - 8 * DAY)] });
    x.deliver(userText('接着聊', now));
    await wait(40);
    assert.equal(x.calls.create.length, 0, 'an old conversation is not backfilled');
    assert.equal(x.mirror.pendingMessages.get(SESSION).length, 1);
}

// --- 不补建：各类不属于「新的根会话」的情况 ---------------------------------------
{
    const now = Date.now();
    const cases = {
        'bound session': makeMirror({ sessionToChat: { [SESSION]: 'oc_old' } }),
        'subagent child': makeMirror({ header: { parentSession: 'session-lead' } }),
        'delegation child': makeMirror({ header: { origin: 'subagent' } }),
        'mirror mode off': makeMirror({ mirrorMode: 'off' }),
    };
    for (const [label, x] of Object.entries(cases)) {
        x.deliver(userText('你好', now));
        await wait(40);
        assert.equal(x.calls.create.length, 0, label);
    }
    // 来自飞书群的消息（已被群接管）不触发
    const fromFeishu = makeMirror();
    fromFeishu.deliver(userText('群消息', now, 'feishu'));
    await wait(40);
    assert.equal(fromFeishu.calls.create.length, 0, 'a message the plugin itself injected');
    // 正在为普通群铸造会话时不触发
    const adopting = makeMirror();
    adopting.mirror.adopting = { chatId: 'oc_group', seen: [] };
    adopting.deliver(userText('群消息', now, 'feishu'));
    await wait(40);
    assert.equal(adopting.calls.create.length, 0, 'group adoption in flight');
}

// --- 建群失败：不绑定、不丢消息、不留暂存回答 --------------------------------------
{
    const now = Date.now();
    const x = makeMirror({ createResult: undefined, createDelay: 10 });
    x.deliver(userText('第二句', now));
    x.deliver(assistantText('回复', now + 5));
    x.deliver(turnEnd(now + 10));
    await wait(60);
    assert.equal(x.calls.create.length, 1);
    assert.equal(x.state.sessionToChat[SESSION], undefined, 'not bound');
    assert.equal(x.calls.cards.length, 0);
    assert.equal(x.mirror.pendingAnswers.size, 0);
    assert.equal(x.mirror.pendingMessages.get(SESSION).length, 1, 'the message is kept for a later retry');
    assert.equal(x.mirror.pending.has(SESSION), false);
}

// --- 既有行为不变：session/created 路径仍按创建时间过滤 ---------------------------
{
    const now = Date.now();
    const fresh = makeMirror();
    fresh.mirror.startedAt = now - 1000;
    await fresh.mirror.onSessionCreated({ ...fresh.session, header: { createdAt: now } });
    assert.equal(fresh.calls.create.length, 1, 'a session announced as new is mirrored at once');
    const stale = makeMirror();
    stale.mirror.startedAt = now - 1000;
    await stale.mirror.onSessionCreated({ ...stale.session, header: { createdAt: now - 2000 } });
    assert.equal(stale.calls.create.length, 0, 'sessions older than the router are not backfilled');
}

console.log('mirror-late: all assertions passed');
