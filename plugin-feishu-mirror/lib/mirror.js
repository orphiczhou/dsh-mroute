/**
 * Session mirror — one private Feishu group per root DSH session.
 *
 * The upstream plugin binds ONE session at a time and drives it from the
 * management DM. This module adds a second, independent surface: when a root
 * session is created, the bot creates a private group containing the operator
 * and the bot, persists `sessionId <-> chatId`, and routes that group's text
 * into the session. Final assistant messages are mirrored back into the group.
 *
 * It deliberately does not touch the management DM / `/resume` flow. The
 * single Feishu WebSocket remains owned by FeishuBot (one bot per app), so the
 * mirror is a router on top of the same connection, never a second client.
 *
 * Groups the bot was added to by hand are routed the same way (config
 * `groupChats`): the first message that counts mints a session of the group's
 * own, so such a group never drives the management-DM session either.
 *
 * A group is also where people talk to each other: an operator message that
 * @-mentions a colleague (and not the bot) stays in the group. Files the group
 * sends are stored outside any project, in a dedicated area (config
 * `inboundDir`, default `<DSH home>/feishu-inbound/<session>/`).
 *
 * The desktop does not always announce a session as new: switching the
 * destination folder of a new session reuses an empty session the target
 * workspace already had. Such a session gets its group at its first user
 * message instead (see LATE_MIRROR_WINDOW_MS).
 */
import { join } from 'node:path';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { SessionId } from '@deepseek-ai/dsh-session';
import { SessionBinder } from './binder.js';
import { EMOJI_SEEN } from './lark-client.js';
import { INBOUND_FAILURE_TEXT, receiveAttachment } from './receive-files.js';
import { textOfContent, truncateBody } from './text.js';

const MAX_GROUP_NAME = 60;
/**
 * A root session normally gets its group the moment the host announces it. The
 * desktop can, however, start a conversation inside a session object created
 * long before — switching the destination folder of a new session reuses an
 * empty session the target workspace already had, without any announcement.
 * The session's first user message is the second chance: when that first
 * message is no older than this, the group is created right there. Sessions
 * whose first message is older stay unmirrored (no backfill).
 */
const LATE_MIRROR_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
/** Message types the mirror turns into session input without a text body. */
const ATTACHMENT_TYPES = new Set(['image', 'file']);
const UNSUPPORTED_NOTICE = '本群是 DSH 会话镜像，支持文本、图片和文件消息。';
const GROUP_CHAT_NOTICE = '本群已接入 DSH，使用独立会话：管理员直接发言，其他成员请 @机器人；图片、文件直接发送。命令：/new 另起会话，/stop 停止当前回合，/status 查看会话。';
const GROUP_CHAT_UNSUPPORTED_NOTICE = '本群由 DSH 会话接管，支持文本、图片和文件消息。';
const GROUP_CHAT_COMMAND_HINT = '本群使用独立会话，仅支持 /new（另起会话）、/stop（停止当前回合）、/status（查看会话）。';
/** Binding marker of a group the bot was added to by hand (as opposed to a mirror group it created). */
const GROUP_CHAT_KIND = 'group';
/**
 * Body budget per card. Feishu rejects card bodies over ~30KB (230025) and a
 * 1.0 card with CJK markdown is ~3 bytes per character, so 3500 characters —
 * the same budget the management DM uses (config.js bodySegmentChars) — leaves
 * ample headroom for the JSON envelope. Longer answers are split into several
 * cards instead of being silently dropped.
 */
const MAX_CARD_CHARS = 3500;

function sessionTitle(session) {
    const header = session?.header;
    if (typeof header?.title === 'string' && header.title.trim() !== '')
        return header.title.trim();
    if (typeof session?.title === 'string' && session.title.trim() !== '')
        return session.title.trim();
    const logged = loggedTitle(session);
    if (logged !== '')
        return logged;
    return `新会话 ${shortSessionId(session?.id ?? '')}`;
}

function shortSessionId(id) {
    return String(id).replace(/^session-/, '').slice(0, 8);
}

/** The session's event log, or an empty array when it cannot be read. */
function snapshotOf(session) {
    try {
        return typeof session?.snapshotEvents === 'function' ? session.snapshotEvents() : [];
    }
    catch {
        return [];
    }
}

/** The latest title the host announced for a session; '' when there was none. */
function loggedTitle(session) {
    const events = snapshotOf(session);
    for (let i = events.length - 1; i >= 0; i -= 1) {
        const event = events[i];
        if (event?.type !== 'session/title')
            continue;
        const title = typeof event.data?.title === 'string' ? event.data.title.trim() : '';
        if (title !== '')
            return title;
    }
    return '';
}

/** When the user first wrote to a session (ms epoch); undefined when they never did. */
function firstUserMessageTime(session) {
    let first;
    for (const event of snapshotOf(session)) {
        if (event?.type !== 'user/message' || typeof event.time !== 'number')
            continue;
        if (event.data?.source?.kind !== 'user' || event.data?.source?.surface === 'feishu')
            continue;
        if (first === undefined || event.time < first)
            first = event.time;
    }
    return first;
}

/** A conversation of the user's own — not a subagent or a delegation child. */
function isRootSession(session) {
    const header = session?.header;
    return header?.parentSession === undefined
        && header?.origin !== 'subagent'
        && (header?.delegationDepth ?? 0) === 0;
}

function buildGroupName(prefix, title, instance) {
    const tag = typeof instance === 'string' && instance.trim() !== '' ? `${instance.trim()}-` : '';
    const full = `${prefix}-${tag}${title}`;
    return full.length > MAX_GROUP_NAME ? `${full.slice(0, MAX_GROUP_NAME - 1)}…` : full;
}

/**
 * Split a markdown answer into card-sized segments on paragraph boundaries so
 * every segment fits MAX_CARD_CHARS. Falls back to a hard cut for a single
 * oversized paragraph (truncateBody appends the visible omission notice).
 */
function segmentAnswer(text, max) {
    const trimmed = text.trim();
    if (trimmed.length <= max)
        return [trimmed];
    const segments = [];
    let current = '';
    for (const block of trimmed.split(/\n{2,}/)) {
        const piece = current === '' ? block : `${current}\n\n${block}`;
        if (piece.length <= max) {
            current = piece;
            continue;
        }
        if (current !== '') {
            segments.push(current);
            current = '';
        }
        if (block.length <= max) {
            current = block;
            continue;
        }
        // One paragraph longer than the budget: hard-split it in max-sized runs.
        for (let at = 0; at < block.length; at += max)
            segments.push(block.slice(at, at + max));
    }
    if (current !== '')
        segments.push(current);
    return segments;
}

/**
 * Card schema 1.0 — the shape Proma uses for group replies
 * (`config.wide_screen_mode` + `elements[].markdown`). The management DM's
 * 2.0 cards render fine, but the mirror group is the surface where 2.0 cards
 * were reported invisible, so the mirror deliberately follows the proven
 * 1.0 shape until the 2.0 path is re-verified.
 */
function answerCard(title, text, part, total) {
    const suffix = total > 1 ? `（${part}/${total}）` : '';
    return {
        config: { wide_screen_mode: true },
        header: {
            template: 'blue',
            title: { tag: 'plain_text', content: `${title}${suffix}` },
        },
        elements: [{ tag: 'markdown', content: truncateBody(text, MAX_CARD_CHARS) }],
    };
}

function lastAssistantText(session) {
    let events = [];
    try {
        events = typeof session?.snapshotEvents === 'function' ? session.snapshotEvents() : [];
    }
    catch { /* fall through — turn/end without a readable log is harmless */ }
    for (let i = events.length - 1; i >= 0; i -= 1) {
        const event = events[i];
        if (event?.type !== 'assistant/message')
            continue;
        const text = textOfContent(event.data?.message?.content);
        if (typeof text === 'string' && text.trim() !== '')
            return text;
    }
    return '';
}

function welcomeCard(groupName, sessionId) {
    return {
        config: { wide_screen_mode: true },
        header: {
            template: 'green',
            title: { tag: 'plain_text', content: groupName },
        },
        elements: [{
            tag: 'markdown',
            content: `已绑定 DSH 会话 \`${sessionId.slice(0, 8)}\`。\n管理员直接发言即可继续该会话；其他成员请 **@机器人** 发言（图片、文件直接发送即可）。不需要 /resume。`,
        }],
    };
}

export class SessionMirror {
    ctx;
    config;
    lark;
    store;
    allowlist;
    binders = new Map();
    pending = new Set();
    pendingTitles = new Map();
    pendingMessages = new Map();
    /** sessionId → final answer that arrived while the session's group was still being created. */
    pendingAnswers = new Map();
    lastSentText = new Map();
    turnAnswered = new Map();
    /** chatId → message_id of the operator's latest inbound message (reply anchor). */
    lastUserMessage = new Map();
    /** chatId → Map<openId, displayName>, refreshed on a miss (new members). */
    memberNames = new Map();
    /** Set while a hand-added group's session is being minted: `session/created` events are collected here instead of mirrored. */
    adopting = null;
    /** chatId → in-flight adoption, so a second message waits instead of slipping past. */
    adoptingChats = new Map();
    disposers = [];
    disposed = false;
    startedAt = 0;
    /** The bot's own open_id, resolved once at start; `undefined` until then. */
    botId = undefined;
    /** Root of the dedicated area for files received from groups; '' = inside the session cwd. */
    inboundRoot = '';
    constructor(deps) {
        this.ctx = deps.ctx;
        this.config = deps.config;
        this.lark = deps.lark;
        this.store = deps.store;
        this.allowlist = deps.allowlist;
        this.inboundRoot = typeof deps.inboundRoot === 'string' ? deps.inboundRoot : '';
    }
    get logger() {
        return this.ctx?.logger;
    }
    operatorOpenId() {
        const state = this.store.get();
        const paired = Array.isArray(state.pairedOperators) ? state.pairedOperators : [];
        if (paired.length > 0)
            return paired[0];
        for (const id of this.allowlist) {
            if (typeof id === 'string' && id.trim() !== '')
                return id.trim();
        }
        return undefined;
    }
    async start() {
        if (this.config.mirrorMode !== 'group' && this.config.groupChats !== 'on')
            return;
        await this.store.ready();
        this.startedAt = Date.now();
        if (typeof this.lark?.fetchBotOpenId === 'function') {
            void this.lark.fetchBotOpenId().then((id) => {
                this.botId = typeof id === 'string' && id !== '' ? id : undefined;
            }).catch(() => undefined);
        }
        const offCreated = this.ctx.on('session/created', (session) => {
            void this.onSessionCreated(session).catch((error) => {
                this.logger?.warn('dsh-feishu: mirror create failed: %o', error);
            });
        });
        const offEvent = this.ctx.on('session/event', (session, event) => {
            try {
                this.onSessionEvent(session, event);
            }
            catch (error) {
                this.logger?.warn('dsh-feishu: mirror event fold failed: %o', error);
            }
        });
        this.disposers.push(offCreated, offEvent);
        this.logger?.info('dsh-feishu: session mirror armed (%d existing binding(s))', Object.keys(this.store.get().sessionToChat ?? {}).length);
    }
    async dispose() {
        this.disposed = true;
        for (const off of this.disposers.splice(0))
            off();
        for (const binder of this.binders.values()) {
            try {
                await binder.detach();
            }
            catch { /* teardown is best-effort */ }
        }
        this.binders.clear();
        this.lastUserMessage.clear();
        this.memberNames.clear();
        this.pendingTitles.clear();
        this.pendingMessages.clear();
        this.pendingAnswers.clear();
        this.adopting = null;
        this.adoptingChats.clear();
    }
    /** True for a group the bot was added to by hand and that now owns a session. */
    isGroupChat(chatId) {
        return this.store.get().chatBindings?.[chatId]?.kind === GROUP_CHAT_KIND;
    }
    /**
     * Resolve a speaker's display name from the group member table. A miss
     * refreshes the cache once (someone just joined); an unreachable table
     * degrades to an id fragment — attribution must never block an injection.
     */
    async displayName(chatId, openId) {
        const cached = this.memberNames.get(chatId)?.get(openId);
        if (typeof cached === 'string' && cached !== '')
            return cached;
        try {
            const members = await this.lark.listChatMembers(chatId);
            const table = new Map();
            for (const member of members) {
                if (member.name !== '')
                    table.set(member.openId, member.name);
            }
            this.memberNames.set(chatId, table);
            const fresh = table.get(openId);
            if (typeof fresh === 'string' && fresh !== '')
                return fresh;
        }
        catch (error) {
            this.logger?.warn('dsh-feishu: mirror member lookup failed: %o', error);
        }
        return `成员 ${openId.replace(/^ou_/, '').slice(-4)}`;
    }
    /** True when the sender drives the session without an @-mention. */
    isOperator(openId) {
        const state = this.store.get();
        if ((state.pairedOperators ?? []).includes(openId))
            return true;
        for (const id of this.allowlist) {
            if (typeof id === 'string' && id.trim() === openId)
                return true;
        }
        return false;
    }
    /**
     * Gate for a NON-operator speaking in a mirror group. `mention` mode lets
     * any group member in when they @-mention the bot; the bot id must be
     * resolved, otherwise an @ aimed at someone else could drive the session.
     * Images and files cannot carry an @, so they are admitted on their own.
     * Operators never take this path: their messages (attachments included)
     * go through the operator route without attribution or group echo.
     */
    guestAllowed(message, botOpenId) {
        if (this.config.mirrorGuestMode !== 'mention')
            return false;
        if (message.chatType !== 'group')
            return false;
        if (this.store.get().chatBindings?.[message.chatId] === undefined)
            return false;
        if (this.isOperator(message.openId))
            return false;
        if (ATTACHMENT_TYPES.has(message.messageType))
            return true;
        if (message.messageType !== 'text')
            return false;
        if (typeof botOpenId !== 'string' || botOpenId === '')
            return false;
        return message.mentions.some(mention => mention.openId === botOpenId);
    }
    /**
     * Would this message be taken up once the group has a session? Operators
     * always; other members with an attachment (it cannot carry an @) or with
     * an @ aimed at the bot.
     */
    groupChatAdmissible(message, botOpenId) {
        const attachment = ATTACHMENT_TYPES.has(message.messageType);
        const text = message.messageType === 'text' && typeof message.text === 'string' && message.text.trim() !== '';
        if (this.isOperator(message.openId))
            return attachment || text;
        if (attachment)
            return true;
        if (!text)
            return false;
        if (typeof botOpenId !== 'string' || botOpenId === '')
            return false;
        return message.mentions.some(mention => mention.openId === botOpenId);
    }
    /**
     * A group the bot was added to by hand gets a session of its own: the
     * first message that would be taken up mints it. From then on the group is
     * an ordinary binding — the management-DM session is never involved.
     * Resolves to true when the caller must drop the message (adoption was
     * attempted and failed).
     */
    async adoptGroupChat(message, botOpenId) {
        if (this.disposed || this.config.groupChats !== 'on' || message.chatType !== 'group')
            return false;
        const chatId = message.chatId;
        if (this.store.get().chatBindings?.[chatId] !== undefined)
            return false;
        if (!this.groupChatAdmissible(message, botOpenId))
            return false;
        const inFlight = this.adoptingChats.get(chatId);
        if (inFlight !== undefined)
            return !(await inFlight);
        const run = (async () => {
            try {
                const { sessionId } = await this.createGroupSession(chatId);
                await this.bindGroupChat(chatId, sessionId);
                await this.lark.sendText(chatId, GROUP_CHAT_NOTICE).catch(() => undefined);
                this.logger?.info('dsh-feishu: group chat %s adopted for session %s', chatId, sessionId);
                return true;
            }
            catch (error) {
                this.logger?.warn('dsh-feishu: group chat %s adoption failed: %o', chatId, error);
                await this.lark.sendText(chatId, `会话创建失败：${error instanceof Error ? error.message : String(error)}`).catch(() => undefined);
                return false;
            }
        })();
        this.adoptingChats.set(chatId, run);
        try {
            return !(await run);
        }
        finally {
            this.adoptingChats.delete(chatId);
        }
    }
    /** Working directory of a group session: configured, else the management-DM session's, else the process's. */
    groupChatCwd(previousId) {
        if (this.config.groupChatCwd !== '')
            return this.config.groupChatCwd;
        const boundCwd = previousId === undefined
            ? undefined
            : this.ctx.get('sessions')?.get(previousId)?.header?.cwd;
        return typeof boundCwd === 'string' && boundCwd !== '' ? boundCwd : process.cwd();
    }
    /**
     * Model selection for a group session. A bare `agents.create` carries no
     * provider/model and dies on the first request, so the phone's stored
     * default is used, else the settings default (same chain as the DM's /new).
     */
    groupChatSelection() {
        const phone = this.store.get().phoneModel;
        if (phone?.provider !== undefined && phone?.model !== undefined) {
            return {
                provider: phone.provider,
                model: phone.model,
                ...(phone.reasoningEffort === undefined ? {} : { reasoningEffort: phone.reasoningEffort }),
            };
        }
        const fallback = this.ctx.get('agentDefaultModel')?.currentSelection?.();
        return fallback?.provider !== undefined && fallback?.model !== undefined ? fallback : undefined;
    }
    /**
     * Mint the session a hand-added group talks to. That session must not get
     * a mirror group, so every `session/created` fired while the creation is
     * in flight is collected; once ours is known, the others are handed back
     * to the normal mirror path.
     */
    async createGroupSession(chatId) {
        const cwd = this.groupChatCwd(this.store.get().boundSessionId);
        const selection = this.groupChatSelection();
        if (selection === undefined) {
            throw new Error('没有可用的默认模型。请先在手机私聊里用 /model 选一次，或在 DSH 设置里配置默认模型。');
        }
        const binder = new SessionBinder(this.ctx);
        this.adopting = { chatId, seen: [] };
        let created;
        try {
            created = await binder.createNew(cwd, selection);
        }
        finally {
            const { seen } = this.adopting;
            this.adopting = null;
            const mine = String(created?.sessionId);
            for (const other of seen) {
                if (String(other?.id) === mine)
                    continue;
                void this.onSessionCreated(other).catch((error) => {
                    this.logger?.warn('dsh-feishu: mirror create failed: %o', error);
                });
            }
        }
        const sessionId = String(created.sessionId);
        this.binders.set(sessionId, binder);
        return { sessionId, cwd };
    }
    /** Point a hand-added group at a session; a session it held before stops posting there. */
    async bindGroupChat(chatId, sessionId) {
        const fresh = this.store.get();
        const sessionToChat = { ...(fresh.sessionToChat ?? {}), [sessionId]: chatId };
        const previous = fresh.chatBindings?.[chatId]?.sessionId;
        if (typeof previous === 'string' && previous !== sessionId)
            delete sessionToChat[previous];
        await this.store.update({
            chatBindings: {
                ...(fresh.chatBindings ?? {}),
                [chatId]: {
                    sessionId,
                    title: sessionTitle(this.ctx.get('sessions')?.get(sessionId) ?? { id: sessionId }),
                    createdAt: Date.now(),
                    kind: GROUP_CHAT_KIND,
                },
            },
            sessionToChat,
        });
    }
    /** `/new`, `/stop` and `/status` for a hand-added group's own session. */
    async groupCommand(message, sessionId, { guest }) {
        const chatId = message.chatId;
        const name = (message.text ?? '').trim().split(/\s+/)[0].toLowerCase();
        const reply = (text) => this.lark.sendText(chatId, text).catch(() => undefined);
        if (name === '/status') {
            const title = sessionTitle(this.ctx.get('sessions')?.get(sessionId) ?? { id: sessionId });
            return reply(`本群会话：\`${shortSessionId(sessionId)}\`（${title}）`);
        }
        if (name !== '/new' && name !== '/stop')
            return reply(GROUP_CHAT_COMMAND_HINT);
        if (guest)
            return reply(`仅管理员可以执行 ${name}。`);
        if (name === '/stop') {
            const agent = this.ctx.get('agents')?.get(sessionId);
            if (agent === undefined || typeof agent.cancel !== 'function')
                return reply('当前没有进行中的回合。');
            agent.cancel({ kind: 'user' }, { keepInbox: true });
            return reply('已请求停止当前回合。');
        }
        try {
            const fresh = await this.createGroupSession(chatId);
            await this.bindGroupChat(chatId, fresh.sessionId);
            await reply(`已为本群另起会话 \`${shortSessionId(fresh.sessionId)}\`。`);
        }
        catch (error) {
            this.logger?.warn('dsh-feishu: group chat %s /new failed: %o', chatId, error);
            await reply(`另起会话失败：${error instanceof Error ? error.message : String(error)}`);
        }
    }
    /**
     * Called from FeishuBot.process BEFORE the pairing gate (guest mode) or
     * right after it (operator). Returns true when consumed.
     */
    handleInbound(message, options = {}) {
        const state = this.store.get();
        const binding = state.chatBindings?.[message.chatId];
        const sessionId = binding?.sessionId;
        if (typeof sessionId !== 'string' || sessionId === '')
            return false;
        const guest = options.guest === true;
        // An operator @-mentioning a colleague is talking to that person: the
        // message stays in the group and does not reach the session.
        if (!guest && this.addressedToColleague(message))
            return true;
        if (typeof message.messageId === 'string' && message.messageId !== '')
            this.lastUserMessage.set(message.chatId, message.messageId);
        // A hand-added group keeps a handful of commands for itself; a mirror
        // group passes every text to the model (it IS the session's surface).
        if (binding.kind === GROUP_CHAT_KIND && message.messageType === 'text'
            && typeof message.text === 'string' && message.text.trim().startsWith('/')) {
            void this.groupCommand(message, sessionId, { guest }).catch((error) => {
                this.logger?.warn('dsh-feishu: group chat command failed: %o', error);
            });
            return true;
        }
        if (ATTACHMENT_TYPES.has(message.messageType)) {
            void this.receiveAttachment(message, sessionId, { guest }).catch((error) => {
                this.logger?.warn('dsh-feishu: mirror attachment failed: %o', error);
            });
            return true;
        }
        if (message.messageType !== 'text' || typeof message.text !== 'string' || message.text.trim() === '') {
            void this.lark.sendText(message.chatId, binding.kind === GROUP_CHAT_KIND ? GROUP_CHAT_UNSUPPORTED_NOTICE : UNSUPPORTED_NOTICE);
            return true;
        }
        const text = message.text.trim();
        void (async () => {
            // Operators keep the untouched text (their desktop/DM wording is
            // unchanged); guests are attributed so the model can tell voices
            // apart and the group sees whose remark was taken up.
            let outgoing = text;
            if (guest) {
                const name = await this.displayName(message.chatId, message.openId);
                const quoted = text.replace(/\s+/g, ' ').slice(0, 200);
                await this.lark.sendText(message.chatId, `👤 ${name}：${quoted}`).catch(() => undefined);
                outgoing = `[飞书群 · ${name}] ${text}`;
            }
            await this.prompt(message.chatId, sessionId, outgoing);
        })().catch(async (error) => {
            this.logger?.warn('dsh-feishu: mirror prompt failed: %o', error);
            await this.lark.sendText(message.chatId, `会话注入失败：${error instanceof Error ? error.message : String(error)}`);
        });
        return true;
    }
    /**
     * True when a text message @-mentions someone other than the bot. Only the
     * bot's own id tells a person from the bot, so while it is unresolved no
     * message is ever skipped. A message that mentions the bot alongside
     * colleagues is still for the session.
     */
    addressedToColleague(message) {
        if (message.messageType !== 'text')
            return false;
        const mentions = Array.isArray(message.mentions) ? message.mentions : [];
        if (mentions.length === 0 || typeof this.botId !== 'string' || this.botId === '')
            return false;
        return !mentions.some((entry) => entry?.openId === this.botId);
    }
    /** Where files from a session's group are stored: one folder per session. */
    inboundDirFor(sessionId) {
        return this.inboundRoot === '' ? undefined : join(this.inboundRoot, shortSessionId(sessionId));
    }
    /**
     * Download an image / file the group sent and feed it to the session: the
     * image goes through the host attachment service (inline for the model,
     * saved on disk when that is unavailable), files are saved outside any
     * project (see {@link inboundDirFor}). The group is told when something
     * failed.
     */
    async receiveAttachment(message, sessionId, { guest }) {
        let speaker;
        if (guest) {
            const name = await this.displayName(message.chatId, message.openId);
            speaker = `[飞书群 · ${name}]`;
            const label = message.messageType === 'image' ? '[图片]' : `[文件] ${message.fileName ?? ''}`.trim();
            await this.lark.sendText(message.chatId, `👤 ${name}：${label}`).catch(() => undefined);
        }
        const bound = await this.binderFor(sessionId).bind(sessionId);
        const agent = bound.agent;
        if (agent === undefined || typeof agent.followup !== 'function') {
            await this.lark.sendText(message.chatId, `附件未进入会话：会话 ${SessionId(sessionId)} 没有可用的 agent`).catch(() => undefined);
            return;
        }
        const outcome = await receiveAttachment({
            lark: this.lark,
            attachments: this.ctx.get('attachments'),
            message: { ...message, cwd: agent.session?.header?.cwd, inboundDir: this.inboundDirFor(sessionId) },
            speaker,
        });
        if (!outcome.ok) {
            const reason = INBOUND_FAILURE_TEXT[outcome.reason] ?? '附件接收失败';
            await this.lark.sendText(message.chatId, `附件未进入会话：${reason}`).catch(() => undefined);
            return;
        }
        this.promptContent(message.chatId, sessionId, outcome.blocks, agent);
        if (typeof message.messageId === 'string' && message.messageId !== '')
            await this.lark.react(message.messageId, EMOJI_SEEN).catch(() => undefined);
    }
    async onSessionCreated(session) {
        if (this.disposed)
            return;
        // A group session is being minted right now: hold whatever else gets
        // created meanwhile — createGroupSession hands it back afterwards.
        if (this.adopting !== null) {
            this.adopting.seen.push(session);
            return;
        }
        if (this.config.mirrorMode !== 'group')
            return;
        if (!isRootSession(session))
            return; // subagent / delegation child — root sessions only
        // Ignore sessions that already existed when this router started: they
        // are backfill, not new root sessions, and would create noisy groups.
        const createdAt = session?.header?.createdAt;
        if (typeof createdAt === 'number' && createdAt < this.startedAt)
            return;
        await this.mirrorSession(session);
    }
    /**
     * A session the host never announced as new can still be new to the user:
     * switching the destination folder of a new session makes the desktop reuse
     * an empty session the target workspace already had. Its first user message
     * is the moment to give it a group.
     */
    lateMirrorDue(session, event) {
        if (this.config.mirrorMode !== 'group' || this.adopting !== null)
            return false;
        if (!isRootSession(session))
            return false;
        const sessionId = String(session.id);
        if (this.chatIdOf(sessionId) !== undefined || this.pending.has(sessionId))
            return false;
        // The event being delivered may not be in the log yet: it is then the
        // first message itself.
        const first = firstUserMessageTime(session) ?? (typeof event?.time === 'number' ? event.time : undefined);
        return typeof first === 'number' && Date.now() - first <= LATE_MIRROR_WINDOW_MS;
    }
    /** Create the mirror group of an unmirrored root session and bind it. */
    async mirrorSession(session) {
        const sessionId = String(session.id);
        const state = this.store.get();
        if (typeof state.sessionToChat?.[sessionId] === 'string')
            return;
        if (this.pending.has(sessionId))
            return;
        const operator = this.operatorOpenId();
        if (operator === undefined) {
            this.logger?.warn('dsh-feishu: mirror skipped session %s — no operator open_id configured', sessionId);
            return;
        }
        this.pending.add(sessionId);
        let chatId;
        try {
            const pendingTitle = this.pendingTitles.get(sessionId);
            this.pendingTitles.delete(sessionId);
            const title = pendingTitle ?? sessionTitle(session);
            const groupName = buildGroupName(this.config.mirrorGroupPrefix, title, this.config.mirrorInstance);
            chatId = await this.lark.createChatGroup(groupName, [operator]);
            if (typeof chatId !== 'string' || chatId === '') {
                this.logger?.warn('dsh-feishu: mirror group create returned no chat_id for session %s', sessionId);
                return;
            }
            const fresh = this.store.get();
            await this.store.update({
                chatBindings: {
                    ...(fresh.chatBindings ?? {}),
                    [chatId]: { sessionId, title, createdAt: Date.now() },
                },
                sessionToChat: {
                    ...(fresh.sessionToChat ?? {}),
                    [sessionId]: chatId,
                },
            });
            await this.lark.sendCard(chatId, welcomeCard(groupName, sessionId));
            await this.flushPendingMessages(chatId, sessionId);
            this.logger?.info('dsh-feishu: mirrored session %s → chat %s (%s)', sessionId, chatId, groupName);
        }
        finally {
            this.pending.delete(sessionId);
            if (typeof chatId !== 'string' || chatId === '')
                this.pendingAnswers.delete(sessionId);
        }
        // The answer may have landed while the group was still being created.
        const answer = this.pendingAnswers.get(sessionId);
        this.pendingAnswers.delete(sessionId);
        if (typeof answer === 'string' && answer.trim() !== '')
            this.postAnswer(chatId, sessionId, answer);
    }
    binderFor(sessionId) {
        let binder = this.binders.get(sessionId);
        if (binder === undefined) {
            binder = new SessionBinder(this.ctx);
            this.binders.set(sessionId, binder);
        }
        return binder;
    }
    /** The mirror group id of a session, or undefined when the session is not mirrored. */
    chatIdOf(sessionId) {
        const chatId = this.store.get().sessionToChat?.[String(sessionId)];
        return typeof chatId === 'string' && chatId !== '' ? chatId : undefined;
    }
    async renameGroup(chatId, title) {
        const groupName = buildGroupName(this.config.mirrorGroupPrefix, title, this.config.mirrorInstance);
        const ok = await this.lark.updateChatName(chatId, groupName);
        if (!ok)
            return;
        const fresh = this.store.get();
        const current = fresh.chatBindings?.[chatId];
        if (current !== undefined) {
            await this.store.update({
                chatBindings: {
                    ...(fresh.chatBindings ?? {}),
                    [chatId]: { ...current, title },
                },
            });
        }
    }
    async flushPendingMessages(chatId, sessionId) {
        const pending = this.pendingMessages.get(sessionId);
        if (pending === undefined || pending.length === 0)
            return;
        this.pendingMessages.delete(sessionId);
        for (const text of pending) {
            await this.lark.sendText(chatId, `👤 用户：${truncateBody(text, 4000)}`).catch(() => undefined);
        }
    }
    async prompt(chatId, sessionId, text) {
        const bound = await this.binderFor(sessionId).bind(sessionId);
        this.promptContent(chatId, sessionId, [{ type: 'text', text }], bound.agent);
    }
    /** Queue ready-made user-message content (text and/or attachment blocks) on a bound session's agent. */
    promptContent(chatId, sessionId, content, agent) {
        if (agent === undefined || typeof agent.followup !== 'function')
            throw new Error(`会话 ${SessionId(sessionId)} 没有可用的 agent`);
        agent.followup(createUserMessage({
            content,
            source: { kind: 'user', surface: 'feishu' },
        }));
    }
    async sendAnswer(chatId, sessionId, text) {
        if (this.lastSentText.get(sessionId) === text)
            return true;
        // Claim before the first await: turn/end normally arrives while the
        // card is still in flight, and an unclaimed send let the turn/end
        // fallback post the same answer a second time.
        this.lastSentText.set(sessionId, text);
        let delivered = false;
        const title = this.store.get().chatBindings?.[chatId]?.title ?? `会话 ${sessionId.slice(0, 8)}`;
        const segments = segmentAnswer(text, MAX_CARD_CHARS);
        // Proma's group behaviour: anchor the reply to the user's last message.
        // A reply needs a valid parent; when there is none yet (e.g. the
        // session was driven from the desktop), fall back to a plain create.
        const anchor = this.lastUserMessage.get(chatId);
        for (let index = 0; index < segments.length; index += 1) {
            const card = answerCard(title, segments[index], index + 1, segments.length);
            let messageId;
            if (index === 0 && typeof anchor === 'string' && anchor !== '') {
                messageId = await this.lark.replyCard(anchor, card);
                if (messageId === undefined) {
                    // anchor may have been recalled / gone stale — degrade, do not lose the answer
                    this.lastUserMessage.delete(chatId);
                    messageId = await this.lark.sendCard(chatId, card);
                }
            }
            else {
                messageId = await this.lark.sendCard(chatId, card);
            }
            if (typeof messageId === 'string' && messageId !== '')
                delivered = true;
        }
        if (!delivered && this.lastSentText.get(sessionId) === text)
            this.lastSentText.delete(sessionId);
        return delivered;
    }
    /** Post a final answer to the session's group; a turn that is not delivered stays open for the turn/end fallback. */
    postAnswer(chatId, sessionId, text) {
        void this.sendAnswer(chatId, sessionId, text).then((delivered) => {
            if (delivered !== true)
                this.turnAnswered.delete(sessionId);
        }).catch((error) => {
            this.turnAnswered.delete(sessionId);
            this.logger?.warn('dsh-feishu: mirror answer card failed: %o', error);
        });
    }
    onSessionEvent(session, event) {
        if (this.disposed)
            return;
        const sessionId = String(session.id);
        const state = this.store.get();
        const chatId = state.sessionToChat?.[sessionId];
        if (event?.type === 'session/title') {
            const title = typeof event.data?.title === 'string' ? event.data.title.trim() : '';
            if (title === '')
                return;
            if (typeof chatId !== 'string' || chatId === '') {
                this.pendingTitles.set(sessionId, title);
                return;
            }
            const current = state.chatBindings?.[chatId]?.title;
            if (current === title)
                return;
            // A hand-added group keeps the name its members gave it; only the
            // stored title (card headers) follows the session.
            if (state.chatBindings?.[chatId]?.kind === GROUP_CHAT_KIND) {
                const binding = state.chatBindings[chatId];
                void this.store.update({
                    chatBindings: { ...(state.chatBindings ?? {}), [chatId]: { ...binding, title } },
                }).catch((error) => {
                    this.logger?.warn('dsh-feishu: group chat title update failed: %o', error);
                });
                return;
            }
            void this.renameGroup(chatId, title).catch((error) => {
                this.logger?.warn('dsh-feishu: mirror rename failed: %o', error);
            });
            return;
        }
        if (event?.type === 'user/message') {
            this.turnAnswered.delete(sessionId);
            // A new turn may legitimately repeat the previous answer verbatim.
            this.lastSentText.delete(sessionId);
            const source = event.data?.source;
            if (source?.kind !== 'user' || source?.surface === 'feishu')
                return;
            const unbound = typeof chatId !== 'string' || chatId === '';
            if (unbound && this.lateMirrorDue(session, event)) {
                void this.mirrorSession(session).catch((error) => {
                    this.logger?.warn('dsh-feishu: late mirror failed: %o', error);
                });
            }
            const text = textOfContent(event.data?.content);
            if (typeof text !== 'string' || text.trim() === '' || text.trim().startsWith('<system-reminder>'))
                return;
            if (unbound) {
                const pending = this.pendingMessages.get(sessionId) ?? [];
                pending.push(text);
                this.pendingMessages.set(sessionId, pending);
                return;
            }
            void this.lark.sendText(chatId, `👤 用户：${truncateBody(text, 4000)}`).catch(() => undefined);
            return;
        }
        if (event?.type === 'assistant/message') {
            const text = textOfContent(event?.data?.message?.content);
            const answer = typeof text === 'string' && text.trim() !== '' ? text : '';
            if (typeof chatId !== 'string' || chatId === '') {
                // The group may still be in the making (late mirror): keep the
                // answer until the binding lands.
                if (answer !== '' && this.pending.has(sessionId)) {
                    this.pendingAnswers.set(sessionId, answer);
                    this.turnAnswered.set(sessionId, true);
                }
                return;
            }
            if (answer === '')
                return;
            this.turnAnswered.set(sessionId, true);
            this.postAnswer(chatId, sessionId, answer);
            return;
        }
        if (event?.type === 'turn/end') {
            if (typeof chatId !== 'string' || chatId === '') {
                if (this.pending.has(sessionId) && this.turnAnswered.get(sessionId) !== true) {
                    const text = lastAssistantText(session);
                    if (text.trim() !== '') {
                        this.pendingAnswers.set(sessionId, text);
                        this.turnAnswered.set(sessionId, true);
                    }
                }
                return;
            }
            if (this.turnAnswered.get(sessionId) === true)
                return;
            const text = lastAssistantText(session);
            if (text.trim() === '')
                return;
            this.turnAnswered.set(sessionId, true);
            this.postAnswer(chatId, sessionId, text);
            return;
        }
    }
}
