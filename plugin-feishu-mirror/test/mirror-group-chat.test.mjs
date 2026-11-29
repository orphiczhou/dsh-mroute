// 纯逻辑单测：手工拉入机器人的普通群 = 独立会话（不碰管理私聊绑定会话、不建镜像群）。
// 用法：node --import ../../tmp/mirror-test-register.mjs test/mirror-group-chat.test.mjs
//   （宿主注入包 @deepseek-ai/* 与 SessionBinder 由 loader 钩子替换为最小桩）
import assert from 'node:assert/strict';
import { SessionMirror } from '../lib/mirror.js';

const ADMIN = 'ou_admin';
const GUEST = 'ou_guest';
const BOT = 'ou_bot';
const GROUP = 'oc_manual';
const MIRROR = 'oc_mirror';
const DM_SESSION = 'session-dm';
const DM_CWD = 'D:\\work';

function harness({ config = {}, bound = true, defaultModel = { provider: 'default', model: 'settings-model' } } = {}) {
    const state = {
        pairedOperators: [],
        boundSessionId: bound ? DM_SESSION : undefined,
        chatBindings: { [MIRROR]: { sessionId: 'session-m', title: '镜像会话', createdAt: 1 } },
        sessionToChat: { 'session-m': MIRROR },
    };
    const sent = [];
    const prompts = [];
    const created = [];
    const renamed = [];
    const groupsCreated = [];
    const handlers = {};
    const sessions = new Map();
    const agents = new Map();
    if (bound)
        sessions.set(DM_SESSION, { id: DM_SESSION, header: { cwd: DM_CWD } });
    const services = {
        sessions: { get: (id) => sessions.get(id) },
        agents,
        agentDefaultModel: defaultModel === null ? undefined : { currentSelection: () => defaultModel },
    };
    const ctx = {
        on: (type, fn) => { handlers[type] = fn; return () => {}; },
        get: (name) => services[name],
    };
    let seq = 0;
    globalThis.__feishuBinderCreate = async (cwd, selection) => {
        const sessionId = `session-n${++seq}`;
        created.push({ sessionId, cwd, selection });
        const session = { id: sessionId, header: { cwd, parentSession: undefined, delegationDepth: 0 }, title: '' };
        sessions.set(sessionId, session);
        handlers['session/created']?.(session);
        return { sessionId, agent: { followup() {} } };
    };
    const lark = {
        sendText: async (chatId, text) => { sent.push({ chatId, text }); return 'om'; },
        sendCard: async () => 'om',
        replyCard: async () => 'om',
        createChatGroup: async (name) => { groupsCreated.push(name); return `oc_auto${groupsCreated.length}`; },
        updateChatName: async (chatId, name) => { renamed.push({ chatId, name }); return true; },
        listChatMembers: async () => [{ openId: GUEST, name: '叶晨' }],
    };
    const store = {
        ready: async () => undefined,
        get: () => state,
        update: async (patch) => { Object.assign(state, patch); },
    };
    const mirror = new SessionMirror({
        ctx,
        config: {
            mirrorMode: 'group', mirrorGroupPrefix: 'DSH', mirrorInstance: '', mirrorGuestMode: 'mention',
            groupChats: 'on', groupChatCwd: '', ...config,
        },
        lark,
        store,
        allowlist: [ADMIN],
    });
    mirror.prompt = async (chatId, sessionId, text) => { prompts.push({ chatId, sessionId, text }); };
    return { mirror, state, sent, prompts, created, renamed, groupsCreated, handlers, sessions, agents };
}

/** A guest @-ing the bot in the hand-added group unless overridden. */
const text = (over) => ({
    openId: GUEST, chatId: GROUP, chatType: 'group', messageId: 'om_1', messageType: 'text',
    text: '大家好', mentions: [{ openId: BOT }], ...over,
});
const adminSays = (over) => text({ openId: ADMIN, mentions: [], ...over });
const tick = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));

// --- adoption -----------------------------------------------------------------
let h = harness();
assert.equal(await h.mirror.adoptGroupChat(adminSays(), BOT), false, 'adopted → the caller goes on routing');
assert.equal(h.created.length, 1);
assert.equal(h.created[0].cwd, DM_CWD, 'the group session lands in the management-DM session directory');
assert.deepEqual(h.created[0].selection, { provider: 'default', model: 'settings-model' }, 'a model selection is supplied (bare create has none)');
assert.equal(h.state.chatBindings[GROUP].kind, 'group');
assert.equal(h.state.chatBindings[GROUP].sessionId, 'session-n1');
assert.equal(h.state.sessionToChat['session-n1'], GROUP);
assert.equal(h.state.boundSessionId, DM_SESSION, 'the management-DM binding is untouched');
assert.equal(h.sent[0].chatId, GROUP);
assert.match(h.sent[0].text, /已接入 DSH/);
// the message that triggered adoption is routed like any other binding
assert.equal(h.mirror.isGroupChat(GROUP), true);
assert.equal(h.mirror.isGroupChat(MIRROR), false);
assert.equal(h.mirror.handleInbound(adminSays()), true);
await tick();
assert.equal(h.prompts[0].sessionId, 'session-n1', 'operator text goes to the group session, not the DM session');
assert.equal(h.mirror.guestAllowed(text(), BOT), true, 'guests may @ the bot once the group has a session');
assert.equal(h.mirror.chatIdOf('session-n1'), GROUP, 'answers of the group session are routed back to the group');
assert.equal(h.groupsCreated.length, 0, 'the group session gets no mirror group of its own');

// cwd / selection resolution
h = harness({ config: { groupChatCwd: 'D:\\projects\\x' } });
await h.mirror.adoptGroupChat(adminSays(), BOT);
assert.equal(h.created[0].cwd, 'D:\\projects\\x', 'a configured cwd wins');
h = harness({ bound: false });
await h.mirror.adoptGroupChat(adminSays(), BOT);
assert.equal(h.created[0].cwd, process.cwd(), 'no DM session and no config → the process directory');
h = harness();
h.state.phoneModel = { provider: 'phone', model: 'phone-model', reasoningEffort: 'high' };
await h.mirror.adoptGroupChat(adminSays(), BOT);
assert.deepEqual(h.created[0].selection, { provider: 'phone', model: 'phone-model', reasoningEffort: 'high' }, "the phone's stored default beats the settings default");

// --- what adopts and what does not --------------------------------------------
h = harness({ config: { groupChats: 'off' } });
assert.equal(await h.mirror.adoptGroupChat(adminSays(), BOT), false);
assert.equal(h.created.length, 0, 'groupChats=off keeps upstream behaviour');

h = harness();
assert.equal(await h.mirror.adoptGroupChat(text({ mentions: [] }), BOT), false, 'guest text without @ does not adopt');
assert.equal(await h.mirror.adoptGroupChat(text({ mentions: [{ openId: 'ou_other' }] }), BOT), false, '@ aimed at someone else does not adopt');
assert.equal(await h.mirror.adoptGroupChat(text({ mentions: [{ openId: BOT }] }), undefined), false, 'an unresolved bot id cannot confirm the @');
assert.equal(await h.mirror.adoptGroupChat(adminSays({ chatType: 'p2p' }), BOT), false, 'a DM is never a group chat');
assert.equal(await h.mirror.adoptGroupChat(adminSays({ chatId: MIRROR }), BOT), false, 'mirror groups are already bound');
assert.equal(await h.mirror.adoptGroupChat(text({ messageType: 'sticker', text: undefined, mentions: [] }), BOT), false, 'an unsupported type does not adopt');
assert.equal(h.created.length, 0);
assert.equal(await h.mirror.adoptGroupChat(text({ messageType: 'image', text: undefined, mentions: [] }), BOT), false);
assert.equal(h.created.length, 1, 'a guest image adopts the group (an attachment cannot carry an @)');
assert.equal(await h.mirror.adoptGroupChat(text({ chatId: 'oc_second', messageType: 'file', text: undefined, mentions: [], fileKey: 'file_v3_x', fileName: 'a.md' }), undefined), false);
assert.equal(h.created.length, 2, 'a guest file adopts even before the bot id is resolved');
assert.equal(h.state.chatBindings['oc_second'].sessionId, 'session-n2', 'each group gets its own session');

// one session per group even when two admissible messages overlap
h = harness();
const first = h.mirror.adoptGroupChat(adminSays(), BOT);
const second = h.mirror.adoptGroupChat(adminSays({ messageId: 'om_2' }), BOT);
assert.deepEqual(await Promise.all([first, second]), [false, false], 'the second message waits for the first adoption');
assert.equal(h.created.length, 1, 'one session per group');
assert.equal(h.sent.filter((one) => /已接入 DSH/.test(one.text)).length, 1, 'one notice');

// a failed mint consumes the message instead of letting it reach the DM session
h = harness();
globalThis.__feishuBinderCreate = async () => { throw new Error('boom'); };
assert.equal(await h.mirror.adoptGroupChat(adminSays(), BOT), true, 'failed adoption → drop the message');
assert.match(h.sent.at(-1).text, /会话创建失败：boom/);

// no model anywhere → refuse with the reason instead of minting a session that has no route
h = harness({ defaultModel: null });
let minted = 0;
globalThis.__feishuBinderCreate = async () => { minted += 1; throw new Error('must not get here'); };
assert.equal(await h.mirror.adoptGroupChat(adminSays(), BOT), true, 'the message is dropped, never handed to the DM session');
assert.equal(minted, 0, 'no session is created without a model selection');
assert.equal(h.state.chatBindings[GROUP], undefined, 'the group stays unbound, so a later retry is possible');
assert.match(h.sent.at(-1).text, /会话创建失败：没有可用的默认模型/);
assert.equal(h.state.chatBindings[GROUP], undefined);

// --- no mirror group for the group session ------------------------------------
h = harness();
await h.mirror.start();
const plainCreate = globalThis.__feishuBinderCreate;
globalThis.__feishuBinderCreate = async (cwd, selection) => {
    // an unrelated root session appears while the group session is being minted
    h.handlers['session/created']?.({ id: 'session-other', header: { parentSession: undefined, delegationDepth: 0 }, title: '别的会话' });
    return plainCreate(cwd, selection);
};
await h.mirror.adoptGroupChat(adminSays(), BOT);
await tick();
assert.equal(h.groupsCreated.length, 1, 'exactly one group is created — for the unrelated session');
assert.match(h.groupsCreated[0], /别的会话$/);
assert.equal(h.state.sessionToChat['session-other'], 'oc_auto1', 'the unrelated session is mirrored as usual');
assert.equal(Object.values(h.state.chatBindings).some((one) => one.sessionId === 'session-n1' && one.kind !== 'group'), false, 'the group session is never mirrored');

// --- commands of a hand-added group -------------------------------------------
h = harness();
await h.mirror.adoptGroupChat(adminSays(), BOT);
const sid = h.state.chatBindings[GROUP].sessionId;
const short = sid.replace(/^session-/, '').slice(0, 8);
h.mirror.handleInbound(text({ text: '/status', mentions: [] }), { guest: true });
await tick();
assert.equal(h.sent.at(-1).text, `本群会话：\`${short}\`（新会话 ${short}）`, 'anyone may ask for the session');
h.mirror.handleInbound(text({ text: '/stop', mentions: [{ openId: BOT }] }), { guest: true });
await tick();
assert.equal(h.sent.at(-1).text, '仅管理员可以执行 /stop。', 'guests cannot stop the session');
h.mirror.handleInbound(adminSays({ text: '/stop' }), { guest: false });
await tick();
assert.equal(h.sent.at(-1).text, '当前没有进行中的回合。', 'no agent → nothing to stop');
let cancelArgs;
h.agents.set(sid, { cancel: (...args) => { cancelArgs = args; } });
h.mirror.handleInbound(adminSays({ text: '/stop now' }), { guest: false });
await tick();
assert.equal(h.sent.at(-1).text, '已请求停止当前回合。');
assert.equal(cancelArgs[0].kind, 'user');
assert.equal(cancelArgs[1].keepInbox, true, 'a stop keeps what is already queued');
h.mirror.handleInbound(adminSays({ text: '/model opencode' }), { guest: false });
await tick();
assert.match(h.sent.at(-1).text, /仅支持 \/new/, 'other slash commands get a pointer instead of hitting the DM session');
const before = sid;
h.mirror.handleInbound(adminSays({ text: '/new' }), { guest: false });
await tick(40);
const after = h.state.chatBindings[GROUP].sessionId;
assert.notEqual(after, before, '/new mints a fresh session for the group');
assert.equal(h.state.chatBindings[GROUP].kind, 'group');
assert.equal(h.state.sessionToChat[after], GROUP);
assert.equal(h.state.sessionToChat[before], undefined, 'the previous group session stops posting here');
assert.match(h.sent.at(-1).text, /已为本群另起会话/);
assert.equal(h.groupsCreated.length, 0);
assert.equal(h.prompts.length, 0, 'commands never reach the model');
// a mirror group has no such commands: slash text is an ordinary prompt
h.mirror.handleInbound(text({ openId: ADMIN, chatId: MIRROR, text: '/new' }), { guest: false });
await tick();
assert.equal(h.prompts.at(-1).text, '/new');
assert.equal(h.prompts.at(-1).sessionId, 'session-m');
// unsupported type → the group-chat wording
h.mirror.handleInbound(text({ messageType: 'sticker', text: undefined }), { guest: true });
assert.match(h.sent.at(-1).text, /由 DSH 会话接管/);

// --- titles -------------------------------------------------------------------
h = harness();
await h.mirror.adoptGroupChat(adminSays(), BOT);
const gid = h.state.chatBindings[GROUP].sessionId;
h.mirror.onSessionEvent({ id: gid }, { type: 'session/title', data: { title: '群里的主题' } });
await tick();
assert.equal(h.state.chatBindings[GROUP].title, '群里的主题', 'card headers follow the session title');
assert.equal(h.renamed.length, 0, 'the group keeps the name its members gave it');
h.mirror.onSessionEvent({ id: 'session-m' }, { type: 'session/title', data: { title: '新标题' } });
await tick();
assert.deepEqual(h.renamed, [{ chatId: MIRROR, name: 'DSH-新标题' }], 'mirror groups are still renamed');

console.log('mirror-group-chat: all assertions passed');
