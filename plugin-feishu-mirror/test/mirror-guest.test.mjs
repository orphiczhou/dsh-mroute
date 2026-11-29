// 纯逻辑单测：多人镜像群准入闸 + 署名注入。不连飞书、不连 DSH。
// 用法：node --import ../../tmp/mirror-test-hooks.mjs test/mirror-guest.test.mjs
//   （宿主注入包 @deepseek-ai/* 与 SessionBinder 由 loader 钩子替换为最小桩）
import assert from 'node:assert/strict';
import { SessionMirror } from '../lib/mirror.js';

const ADMIN = 'ou_admin';
const GUEST = 'ou_guest';
const BOT = 'ou_bot';
const CHAT = 'oc_mirror';

function makeMirror({ guestMode = 'mention', bindings = { [CHAT]: { sessionId: 'session-1' } }, botInAllowlist = true } = {}) {
    const state = {
        pairedOperators: botInAllowlist ? [] : [ADMIN],
        chatBindings: bindings,
        sessionToChat: {},
    };
    const sent = [];
    const prompts = [];
    const mirror = new SessionMirror({
        ctx: {},
        config: { mirrorMode: 'group', mirrorGroupPrefix: 'DSH', mirrorInstance: '', mirrorGuestMode: guestMode },
        lark: {
            sendText: async (chatId, text) => { sent.push({ chatId, text }); return 'om'; },
            sendCard: async () => 'om',
            replyCard: async () => 'om',
            listChatMembers: async () => [{ openId: ADMIN, name: '周大成' }, { openId: GUEST, name: '叶晨' }],
        },
        store: { get: () => state },
        allowlist: botInAllowlist ? [ADMIN] : [],
    });
    mirror.prompt = async (chatId, sessionId, text) => { prompts.push({ chatId, sessionId, text }); };
    return { mirror, sent, prompts };
}

const msg = (over) => ({
    openId: GUEST, chatId: CHAT, chatType: 'group', messageId: 'om_1', messageType: 'text',
    text: '请问废纸回收系统有哪些？', mentions: [{ openId: BOT }], ...over,
});

// --- gate truth table -------------------------------------------------------
let m = makeMirror();
assert.equal(m.mirror.guestAllowed(msg(), BOT), true, 'guest @bot in mirror group → allowed');
assert.equal(m.mirror.guestAllowed(msg({ mentions: [] }), BOT), false, 'guest without @ → denied');
assert.equal(m.mirror.guestAllowed(msg({ mentions: [{ openId: 'ou_other' }] }), BOT), false, 'guest @someone else → denied');
assert.equal(m.mirror.guestAllowed(msg(), undefined), false, 'bot id unresolved → denied (tightened)');
assert.equal(m.mirror.guestAllowed(msg({ chatId: 'oc_not_mirror' }), BOT), false, 'non-mirror group → denied');
assert.equal(m.mirror.guestAllowed(msg({ chatType: 'p2p' }), BOT), false, 'p2p → denied');
assert.equal(m.mirror.guestAllowed(msg({ messageType: 'image', text: undefined }), BOT), false, 'image → denied');
assert.equal(m.mirror.isOperator(ADMIN), true);
assert.equal(m.mirror.isOperator(GUEST), false);

m = makeMirror({ guestMode: 'off' });
assert.equal(m.mirror.guestAllowed(msg(), BOT), false, 'mirrorGuestMode=off → denied');

m = makeMirror({ botInAllowlist: false });
assert.equal(m.mirror.isOperator(ADMIN), true, 'paired operator counts');

// --- attribution + injection ----------------------------------------------
m = makeMirror();
assert.equal(m.mirror.handleInbound(msg(), { guest: true }), true);
await new Promise((r) => setTimeout(r, 20));
assert.equal(m.prompts.length, 1);
assert.equal(m.prompts[0].text, '[飞书群 · 叶晨] 请问废纸回收系统有哪些？', 'guest text is attributed with display name');
assert.equal(m.sent[0].text, '👤 叶晨：请问废纸回收系统有哪些？', 'group sees the attributed mirror line');
assert.equal(m.mirror.lastUserMessage.get(CHAT), 'om_1', 'reply anchor recorded');

// operator: untouched text, no extra mirror line
m = makeMirror();
assert.equal(m.mirror.handleInbound(msg({ openId: ADMIN, mentions: [] }), { guest: false }), true);
await new Promise((r) => setTimeout(r, 20));
assert.equal(m.prompts[0].text, '请问废纸回收系统有哪些？', 'operator text stays verbatim');
assert.equal(m.sent.length, 0, 'operator speech is not re-echoed by the mirror');

// unknown member → id fragment, still injected
m = makeMirror();
m.mirror.lark.listChatMembers = async () => [];
assert.equal(m.mirror.handleInbound(msg(), { guest: true }), true);
await new Promise((r) => setTimeout(r, 40));
assert.match(m.prompts[0].text, /^\[飞书群 · 成员 uest\] /, 'name lookup failure degrades to id fragment');

// non-mirror chat → not consumed
m = makeMirror();
assert.equal(m.mirror.handleInbound(msg({ chatId: 'oc_other' }), { guest: true }), false);

console.log('mirror-guest: all assertions passed');
