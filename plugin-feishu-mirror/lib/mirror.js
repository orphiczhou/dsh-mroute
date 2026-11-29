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
 */
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { SessionId } from '@deepseek-ai/dsh-session';
import { SessionBinder } from './binder.js';
import { EMOJI_SEEN } from './lark-client.js';
import { INBOUND_FAILURE_TEXT, receiveAttachment } from './receive-files.js';
import { textOfContent, truncateBody } from './text.js';

const MAX_GROUP_NAME = 60;
/** Message types the mirror turns into session input without a text body. */
const ATTACHMENT_TYPES = new Set(['image', 'file']);
const UNSUPPORTED_NOTICE = '本群是 DSH 会话镜像，支持文本、图片和文件消息。';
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
    const raw = typeof header?.title === 'string' && header.title.trim() !== ''
        ? header.title
        : typeof session?.title === 'string' && session.title.trim() !== ''
            ? session.title
            : `新会话 ${String(session?.id ?? '').replace(/^session-/, '').slice(0, 8)}`;
    return raw.trim();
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
    lastSentText = new Map();
    turnAnswered = new Map();
    /** chatId → message_id of the operator's latest inbound message (reply anchor). */
    lastUserMessage = new Map();
    /** chatId → Map<openId, displayName>, refreshed on a miss (new members). */
    memberNames = new Map();
    disposers = [];
    disposed = false;
    startedAt = 0;
    constructor(deps) {
        this.ctx = deps.ctx;
        this.config = deps.config;
        this.lark = deps.lark;
        this.store = deps.store;
        this.allowlist = deps.allowlist;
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
        if (this.config.mirrorMode !== 'group')
            return;
        await this.store.ready();
        this.startedAt = Date.now();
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
     * Called from FeishuBot.process BEFORE the pairing gate (guest mode) or
     * right after it (operator). Returns true when consumed.
     */
    handleInbound(message, options = {}) {
        const state = this.store.get();
        const binding = state.chatBindings?.[message.chatId];
        const sessionId = binding?.sessionId;
        if (typeof sessionId !== 'string' || sessionId === '')
            return false;
        if (typeof message.messageId === 'string' && message.messageId !== '')
            this.lastUserMessage.set(message.chatId, message.messageId);
        if (ATTACHMENT_TYPES.has(message.messageType)) {
            void this.receiveAttachment(message, sessionId, { guest: options.guest === true }).catch((error) => {
                this.logger?.warn('dsh-feishu: mirror attachment failed: %o', error);
            });
            return true;
        }
        if (message.messageType !== 'text' || typeof message.text !== 'string' || message.text.trim() === '') {
            void this.lark.sendText(message.chatId, UNSUPPORTED_NOTICE);
            return true;
        }
        const text = message.text.trim();
        const guest = options.guest === true;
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
     * Download an image / file the group sent and feed it to the session: the
     * image goes through the host attachment service (inline for the model,
     * saved on disk when that is unavailable), files are saved under the
     * session's working directory. The group is told when something failed.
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
            message: { ...message, cwd: agent.session?.header?.cwd },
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
        if (this.disposed || this.config.mirrorMode !== 'group')
            return;
        const header = session?.header;
        if (header?.parentSession !== undefined)
            return; // subagent / delegation child — root sessions only
        if (header?.origin === 'subagent')
            return;
        if ((header?.delegationDepth ?? 0) !== 0)
            return;
        // Ignore sessions that already existed when this router started: they
        // are backfill, not new root sessions, and would create noisy groups.
        if (typeof header?.createdAt === 'number' && header.createdAt < this.startedAt)
            return;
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
        try {
            const pendingTitle = this.pendingTitles.get(sessionId);
            this.pendingTitles.delete(sessionId);
            const title = pendingTitle ?? sessionTitle(session);
            const groupName = buildGroupName(this.config.mirrorGroupPrefix, title, this.config.mirrorInstance);
            const chatId = await this.lark.createChatGroup(groupName, [operator]);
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
        }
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
            return;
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
                this.lastSentText.set(sessionId, text);
        }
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
            void this.renameGroup(chatId, title).catch((error) => {
                this.logger?.warn('dsh-feishu: mirror rename failed: %o', error);
            });
            return;
        }
        if (event?.type === 'user/message') {
            this.turnAnswered.delete(sessionId);
            const source = event.data?.source;
            if (source?.kind !== 'user' || source?.surface === 'feishu')
                return;
            const text = textOfContent(event.data?.content);
            if (typeof text !== 'string' || text.trim() === '' || text.trim().startsWith('<system-reminder>'))
                return;
            if (typeof chatId !== 'string' || chatId === '') {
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
            if (typeof chatId !== 'string' || chatId === '')
                return;
            if (typeof text !== 'string' || text.trim() === '')
                return;
            void this.sendAnswer(chatId, sessionId, text).then(() => {
                this.turnAnswered.set(sessionId, true);
            }).catch((error) => {
                this.logger?.warn('dsh-feishu: mirror answer card failed: %o', error);
            });
            return;
        }
        if (event?.type === 'turn/end') {
            if (typeof chatId !== 'string' || chatId === '')
                return;
            if (this.turnAnswered.get(sessionId) === true)
                return;
            const text = lastAssistantText(session);
            if (text.trim() === '')
                return;
            void this.sendAnswer(chatId, sessionId, text).then(() => {
                this.turnAnswered.set(sessionId, true);
            }).catch((error) => {
                this.logger?.warn('dsh-feishu: mirror turn-end card failed: %o', error);
            });
            return;
        }
    }
}
