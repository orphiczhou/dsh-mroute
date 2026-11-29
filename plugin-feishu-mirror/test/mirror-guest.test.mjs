// 纯逻辑单测：多人镜像群准入闸 + 署名注入。不连飞书、不连 DSH。
// 用法：node --import ../../tmp/mirror-test-hooks.mjs test/mirror-guest.test.mjs
//   （宿主注入包 @deepseek-ai/* 与 SessionBinder 由 loader 钩子替换为最小桩）
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
assert.equal(m.mirror.guestAllowed(msg({ messageType: 'sticker', text: undefined }), BOT), false, 'sticker stays denied');
assert.equal(m.mirror.guestAllowed(msg({ messageType: 'image', text: undefined, mentions: [] }), BOT), true, 'image → allowed without @ (attachments cannot mention)');
assert.equal(m.mirror.guestAllowed(msg({ messageType: 'file', text: undefined, mentions: [] }), undefined), true, 'file → allowed without @ and without a resolved bot id');
assert.equal(m.mirror.guestAllowed(msg({ messageType: 'image', text: undefined, chatId: 'oc_not_mirror' }), BOT), false, 'image in non-mirror group → denied');
// an operator never takes the guest route — their attachments stay unattributed and un-echoed
assert.equal(m.mirror.guestAllowed(msg({ openId: ADMIN, messageType: 'image', text: undefined, mentions: [] }), BOT), false, 'operator image → not a guest message');
assert.equal(m.mirror.guestAllowed(msg({ openId: ADMIN, mentions: [BOT] }), BOT), false, 'operator @bot text → not a guest message');
// rich text (pasted screenshot) is already translated: an image with a caption needs no @, a text-only post does
assert.equal(m.mirror.guestAllowed(msg({ messageType: 'image', text: '这是个图片', mentions: [] }), BOT), true, 'pasted screenshot with caption → allowed without @');
assert.equal(m.mirror.guestAllowed(msg({ messageType: 'text', text: '周报\n请看', mentions: [] }), BOT), false, 'text-only post without @ → denied like any text');
assert.equal(m.mirror.guestAllowed(msg({ messageType: 'text', text: '请看', mentions: [{ openId: BOT }] }), BOT), true, 'text-only post with @bot → allowed');
assert.equal(m.mirror.isOperator(ADMIN), true);
assert.equal(m.mirror.isOperator(GUEST), false);

m = makeMirror({ guestMode: 'off' });
assert.equal(m.mirror.guestAllowed(msg(), BOT), false, 'mirrorGuestMode=off → denied');
assert.equal(m.mirror.guestAllowed(msg({ messageType: 'image', text: undefined }), BOT), false, 'mirrorGuestMode=off → attachments denied too');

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

// operator @-mentions a colleague → the message is for that person, not for the session
m = makeMirror();
m.mirror.botId = BOT;
assert.equal(m.mirror.handleInbound(msg({ openId: ADMIN, text: '叶工，请对AI的工作做评价。', mentions: [{ openId: GUEST }] }), { guest: false }), true);
await new Promise((r) => setTimeout(r, 20));
assert.equal(m.prompts.length, 0, 'operator @colleague is not injected');
assert.equal(m.sent.length, 0, 'and the group is not told anything');
assert.equal(m.mirror.lastUserMessage.has(CHAT), false, 'such a message is not a reply anchor either');
assert.equal(m.mirror.handleInbound(msg({ openId: ADMIN, text: '叶工你看，请解释', mentions: [{ openId: GUEST }, { openId: BOT }] }), { guest: false }), true);
await new Promise((r) => setTimeout(r, 20));
assert.equal(m.prompts.length, 1, 'operator @bot alongside a colleague is still for the session');
m = makeMirror(); // bot id not resolved yet
assert.equal(m.mirror.handleInbound(msg({ openId: ADMIN, text: '叶工，请评价。', mentions: [{ openId: GUEST }] }), { guest: false }), true);
await new Promise((r) => setTimeout(r, 20));
assert.equal(m.prompts.length, 1, 'an unresolved bot id never skips a message');
// start() resolves the bot id once
m = makeMirror();
m.mirror.ctx = { on: () => () => {} };
m.mirror.store.ready = async () => {};
m.mirror.lark.fetchBotOpenId = async () => BOT;
await m.mirror.start();
await new Promise((r) => setTimeout(r, 20));
assert.equal(m.mirror.botId, BOT, 'the bot id comes from the lark client');
m = makeMirror();
m.mirror.ctx = { on: () => () => {} };
m.mirror.store.ready = async () => {};
m.mirror.lark.fetchBotOpenId = async () => { throw new Error('offline'); };
await m.mirror.start();
await new Promise((r) => setTimeout(r, 20));
assert.equal(m.mirror.botId, undefined, 'a failed lookup leaves the bot id unresolved');

// unknown member → id fragment, still injected
m = makeMirror();
m.mirror.lark.listChatMembers = async () => [];
assert.equal(m.mirror.handleInbound(msg(), { guest: true }), true);
await new Promise((r) => setTimeout(r, 40));
assert.match(m.prompts[0].text, /^\[飞书群 · 成员 uest\] /, 'name lookup failure degrades to id fragment');

// non-mirror chat → not consumed
m = makeMirror();
assert.equal(m.mirror.handleInbound(msg({ chatId: 'oc_other' }), { guest: true }), false);

// unsupported type → one notice, consumed
m = makeMirror();
assert.equal(m.mirror.handleInbound(msg({ messageType: 'sticker', text: undefined }), { guest: false }), true);
assert.match(m.sent[0].text, /支持文本、图片和文件消息/);
assert.equal(m.prompts.length, 0);

// --- inbound attachments (guest image, operator file) ----------------------
const PNG = Uint8Array.from(Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64'));
const MARKDOWN = Uint8Array.from(Buffer.from('# hi\n', 'utf8'));
async function attachmentMirror({ guest }) {
    const x = makeMirror();
    const queued = [];
    const reacted = [];
    const saved = [];
    const cwd = join(tmpdir(), `mirror-attach-${process.pid}`);
    x.mirror.ctx = { get: (name) => (name === 'attachments' ? { saveImage: async (i) => { saved.push(i); return { id: 'att_img' }; } } : undefined) };
    x.mirror.binders.set('session-1', {
        bind: async () => ({ agent: { followup: (u) => queued.push(u), session: { header: { cwd } } } }),
    });
    x.mirror.lark.downloadResource = async (messageId, key, type) => (type === 'image' ? PNG : MARKDOWN);
    x.mirror.lark.react = async (messageId, emoji) => { reacted.push({ messageId, emoji }); return true; };
    const consumed = x.mirror.handleInbound(msg({
        messageType: guest ? 'image' : 'file', text: undefined, mentions: [], messageId: 'om_att',
        ...(guest ? { imageKey: 'img_v3_x' } : { fileKey: 'file_v3_y', fileName: 'notes.md' }),
        openId: guest ? GUEST : ADMIN,
    }), { guest });
    await new Promise((r) => setTimeout(r, 40));
    return { ...x, queued, reacted, saved, consumed };
}
let a = await attachmentMirror({ guest: true });
assert.equal(a.consumed, true);
assert.equal(a.sent[0].text, '👤 叶晨：[图片]', 'group sees who sent the image');
assert.match(a.queued[0].content[0].text, /^\[飞书群 · 叶晨\] 发来一张图片（见附图，70 B）。$/, 'model is told the sender');
assert.deepEqual(a.queued[0].content[1], { type: 'image', attachment: { id: 'att_img' } }, 'image goes through the attachment service as an image block');
assert.equal(a.queued[0].source.surface, 'feishu', 'injected message is marked as feishu-sourced (no re-echo)');
assert.equal(a.saved[0].mediaType, 'image/png');
assert.deepEqual(a.reacted, [{ messageId: 'om_att', emoji: 'Get' }], 'a valid emoji reaction marks the attachment as taken up');
assert.equal(a.mirror.lastUserMessage.get(CHAT), 'om_att', 'attachment message becomes the reply anchor');

// pasted screenshot with a caption (already translated to an image message with text)
a = await attachmentMirror({ guest: true });
a.mirror.handleInbound(msg({
    messageType: 'image', text: '这是个图片', mentions: [], imageKey: 'img_1', imageKeys: ['img_1', 'img_2'], messageId: 'om_shot',
}), { guest: true });
await new Promise((r) => setTimeout(r, 40));
assert.equal(a.sent.at(-1).text, '👤 叶晨：[图片]', 'the echo stays short even with a caption');
assert.deepEqual(a.queued.at(-1).content.map((b) => b.type), ['text', 'image', 'image', 'text'], 'description, both images, then the caption');
assert.equal(a.queued.at(-1).content.at(-1).text, '[飞书群 · 叶晨] 附言：这是个图片');
assert.equal(a.reacted.at(-1).emoji, 'Get');

a = await attachmentMirror({ guest: false });
assert.equal(a.sent.length, 0, 'operator attachments are not re-echoed');
assert.match(a.queued[0].content[0].text, /发来文件 notes\.md（5 B），已保存到：.*feishu-inbound.*notes\.md$/, 'file lands under the session cwd');
assert.equal(a.queued[0].content.length, 1, 'no file block without a verbatim file store');

// a configured dedicated area keeps received files out of the session's project
a = await attachmentMirror({ guest: false });
a.mirror.inboundRoot = join(tmpdir(), `mirror-inbound-root-${process.pid}`);
a.mirror.handleInbound(msg({ messageType: 'file', text: undefined, mentions: [], fileKey: 'file_v3_z', fileName: 'plan.md', messageId: 'om_file2' }), { guest: false });
await new Promise((r) => setTimeout(r, 40));
const told = a.queued.at(-1).content[0].text;
assert.ok(told.includes(join(a.mirror.inboundRoot, '1')), `path is under the dedicated area, one folder per session: ${told}`);
assert.ok(!told.includes('mirror-attach-'), 'path is not under the session cwd');
assert.equal(a.mirror.inboundDirFor('session-1'), join(a.mirror.inboundRoot, '1'));
a.mirror.inboundRoot = '';
assert.equal(a.mirror.inboundDirFor('session-1'), undefined, 'without an area the cwd fallback applies');

// download failure → the group is told, nothing is queued
a = await attachmentMirror({ guest: true });
a.mirror.lark.downloadResource = async () => undefined;
const before = a.queued.length;
a.mirror.handleInbound(msg({ messageType: 'image', text: undefined, mentions: [], imageKey: 'img_v3_z', messageId: 'om_bad' }), { guest: true });
await new Promise((r) => setTimeout(r, 40));
assert.equal(a.queued.length, before);
assert.match(a.sent.at(-1).text, /附件未进入会话：下载失败/);

console.log('mirror-guest: all assertions passed');
