// 纯逻辑单测：助手回复卡只发一次。不连飞书、不连 DSH。
// assistant/message 与 turn/end 通常相邻到达：上一张卡还在途时，turn/end 兜底不得再发同一内容。
// 用法：node --import ../../tmp/mirror-test-hooks.mjs test/mirror-answer.test.mjs
//   （宿主注入包 @deepseek-ai/* 与 SessionBinder 由 loader 钩子替换为最小桩）
import assert from 'node:assert/strict';
import { SessionMirror } from '../lib/mirror.js';

const CHAT = 'oc_mirror';
const SESSION = 'session-1';
const FINAL = '这是最终回复。';
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const assistant = (text) => ({
    type: 'assistant/message',
    data: { message: { content: text === undefined ? [{ type: 'tool-call', id: 'c1', name: 'read', args: {} }] : [{ type: 'text', text }] } },
});
const turnEnd = { type: 'turn/end', data: { reason: { kind: 'completed' } } };
const userTurn = { type: 'user/message', data: { source: { kind: 'user', surface: 'feishu' }, content: [{ type: 'text', text: '问题' }] } };

// 发送桩：像真实网络调用一样晚一个时钟周期才返回，才能复现「在途时兜底又发一张」。
// replyResult / sendResults 为 undefined 表示该次发送失败（真实 LarkClient 失败时同样返回 undefined）。
function makeMirror(options = {}) {
    // “传了 undefined”表示失败，“没传”才是默认成功——解构默认值分不清这两者，所以显式判断。
    const replyResult = Object.hasOwn(options, 'replyResult') ? options.replyResult : 'om_card';
    const sendResults = options.sendResults ?? [];
    const state = {
        pairedOperators: [],
        chatBindings: { [CHAT]: { sessionId: SESSION, title: '标题' } },
        sessionToChat: { [SESSION]: CHAT },
    };
    const cards = [];
    const sendQueue = [...sendResults];
    const lark = {
        replyCard: async (anchor, card) => {
            await wait(15);
            if (replyResult !== undefined)
                cards.push({ via: 'reply', anchor, text: card.elements[0].content });
            return replyResult;
        },
        sendCard: async (chatId, card) => {
            await wait(15);
            const id = sendQueue.length > 0 ? sendQueue.shift() : 'om_card';
            if (id !== undefined)
                cards.push({ via: 'send', chatId, text: card.elements[0].content });
            return id;
        },
        sendText: async () => 'om',
    };
    const mirror = new SessionMirror({
        ctx: {},
        config: { mirrorMode: 'group', mirrorGroupPrefix: 'DSH', mirrorInstance: '', mirrorGuestMode: 'mention' },
        lark,
        store: { get: () => state },
        allowlist: [],
    });
    const session = { id: SESSION, snapshotEvents: () => [assistant(FINAL)] };
    return { mirror, cards, session };
}

// --- the reported defect: one short answer showed up twice --------------------
let x = makeMirror();
x.mirror.lastUserMessage.set(CHAT, 'om_user');
x.mirror.onSessionEvent(x.session, assistant(FINAL));
x.mirror.onSessionEvent(x.session, turnEnd); // arrives while the first card is still in flight
await wait(60);
assert.equal(x.cards.length, 1, 'adjacent assistant/message + turn/end → exactly one card');
assert.equal(x.cards[0].via, 'reply', 'the card is anchored to the user message');

// --- fallback still covers a turn whose final text event was not seen --------
x = makeMirror();
x.mirror.onSessionEvent(x.session, turnEnd);
await wait(60);
assert.equal(x.cards.length, 1, 'turn/end alone → one card from the session log');
assert.equal(x.cards[0].via, 'send');
assert.equal(x.cards[0].text, FINAL);

// --- a failed send releases the claim, so turn/end can retry ------------------
x = makeMirror({ replyResult: undefined, sendResults: [undefined] });
x.mirror.lastUserMessage.set(CHAT, 'om_user');
x.mirror.onSessionEvent(x.session, assistant(FINAL));
x.mirror.onSessionEvent(x.session, turnEnd);
await wait(60);
assert.equal(x.cards.length, 0, 'both sends failed → nothing delivered');
x.mirror.onSessionEvent(x.session, turnEnd);
await wait(60);
assert.equal(x.cards.length, 1, 'a later turn/end retries the answer once');
assert.equal(x.cards[0].via, 'send', 'the stale anchor was dropped');

// --- stale anchor degrades inside one call ----------------------------------
x = makeMirror({ replyResult: undefined });
x.mirror.lastUserMessage.set(CHAT, 'om_user');
x.mirror.onSessionEvent(x.session, assistant(FINAL));
await wait(60);
assert.equal(x.cards.length, 1, 'reply failed → plain send, still one card');
assert.equal(x.cards[0].via, 'send');

// --- distinct texts in one turn are separate cards ---------------------------
x = makeMirror();
x.mirror.lastUserMessage.set(CHAT, 'om_user');
x.mirror.onSessionEvent(x.session, assistant('收到，先做图。'));
x.mirror.onSessionEvent(x.session, assistant(FINAL));
x.mirror.onSessionEvent(x.session, turnEnd);
await wait(80);
assert.equal(x.cards.length, 2, 'a progress note and the final answer are two different cards');
assert.deepEqual(x.cards.map((card) => card.text), ['收到，先做图。', FINAL]);

// --- the same answer in a later turn is not swallowed ------------------------
x = makeMirror();
for (let turn = 0; turn < 2; turn += 1) {
    x.mirror.onSessionEvent(x.session, userTurn);
    x.mirror.onSessionEvent(x.session, assistant(FINAL));
    x.mirror.onSessionEvent(x.session, turnEnd);
    await wait(60);
}
assert.equal(x.cards.length, 2, 'an identical answer in a new turn is delivered again');

console.log('mirror-answer: all assertions passed');
