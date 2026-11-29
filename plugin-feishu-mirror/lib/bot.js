/**
 * The bot orchestrator: inbound queue → command routing → session binding →
 * status-card lifecycle.
 *
 * Lifecycle rules (design doc §2/§5 定稿):
 * - silent startup — the bot never sends anything unprompted;
 * - pairing mode: with a COMPLETELY empty operator list (config ∪ persisted
 *   paired), the first p2p DM is offered a pairing confirmation card whose
 *   tap claims admin (persisted, effective in-process immediately); groups
 *   never pair, and once any admin exists strangers are silent again;
 * - binding only through /resume; unbound input gets one hint line;
 * - prompts inject via `agent.steer` while a turn runs (join the CURRENT
 *   turn's next round — the operator's mid-course corrections land
 *   immediately) and `agent.followup` when idle (open the next turn);
 * - one card per ROUND: opened when the round starts (turn/start, or right
 *   after the previous round settled), patched in place on the 5s status
 *   beat ONLY when content changed (pseudo-streaming: in-flight text grows
 *   a ✍️ tail between beats), settled to "Round N · 💬 回复" when its
 *   assistant/message lands — the round's text ships verbatim as a body
 *   card right after — and the turn's last card carries the end state;
 * - card operations serialize on a chain so settle-patch → body → next-open
 *   never interleave with the beat or turn/end;
 * - no replay of session history on bind (live events from bind time on).
 */
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { SessionId } from '@deepseek-ai/dsh-session';
import { randomUUID } from 'node:crypto';
import { UserQuestionError } from '@deepseek-ai/dsh-user-questions';
import { isOperator } from "./allowlist.js";
import { buildAskAnsweredCard, buildAskCard, buildAskDismissedCard, parseAskAction, parseAskFormValue, } from "./ask-card.js";
import { SessionAlreadyOwnedError } from '@deepseek-ai/dsh-session-persistence';
import { defaultRepairBackend } from "./log-repair.js";
import { buildModelPickCard, buildModelProviderCard, buildModelProviderSettledCard, buildModelSettledCard, parseModelProviderAction, parseModelSubmitAction, } from "./model-card.js";
import { SelectorManager } from "./selector.js";
import { parseSelectorAction } from "./selector-card.js";
import { DEFAULT_EFFORT, runPermissionCommand, runProfileSwitchCommand, runSelectSkillCommand, runThinkCommand, } from "./interactive.js";
import { buildResumePickerCard, buildResumePickedCard, parseResumeAction } from "./card.js";
import { buildBodyCard, buildPushCard, buildSessionListAsMarkdown, buildSessionListCard, buildStatusCard, parseRoundCardAction } from "./card.js";
import { classifyInbound, helpText, refusedReply } from "./commands.js";
import { buildNewSessionCard, buildNewSessionCreatedCard, buildNewSessionFailedCard, parseNewSessionAction } from "./new-card.js";
import { NewSessionFlowManager } from "./new-flow.js";
import { buildBtwSnapshot } from "./btw.js";
import { BtwManager } from "./btw-bot.js";
import { raceSurfaces } from "./race.js";
import { parseReceiveEvent } from "./inbound.js";
import { EMOJI_DONE, EMOJI_SEEN } from "./lark-client.js";
import { buildPairingOfferCard, buildPairingRejectedCard, buildPairingSuccessCard, decidePairing, PAIRING_PERSIST_NOTE, pairingActionContextOf, parsePairingAction, } from "./pairing.js";
import { buildResumeRows, loadSessionLastUpdates, pickResumeRow, readPersistedSession } from "./resume-table.js";
import { applyChildBackfill, applyRouteBackfill, backfillFromChildLog, backfillRouteFromLog, beginRound, foldBoundEvent, foldBoundStreamChunk, foldChildEvent, foldChildStreamChunk, foldRequestError, foldTurnStopping, initialRunState, subagentRows, } from "./run-state.js";
import { clipLine, segmentText } from "./text.js";
import { imageExtensionOf, sniffImageMediaType } from "./image.js";
import { foldPushEvent, initialPushTrack, pushCauseLabel, shouldPush } from "./push.js";
/** The operator open_id a card.action payload carries, when well-formed. */
function cardOperatorOf(data) {
    const operator = data.operator?.open_id;
    return typeof operator === 'string' ? operator : undefined;
}
/**
 * Decide whether a settled round's body embeds into its settle card (the
 * `💬 Round 回复` section) instead of shipping as standalone body-card
 * message(s). Empty bodies never embed (nothing to render); a body longer
 * than one body segment keeps the segmented body-card path — embedding would
 * duplicate segmentation inside the card for no gain.
 */
export function shouldEmbedRoundText(roundText, bodySegmentChars) {
    return roundText !== '' && roundText.length <= bodySegmentChars;
}
const PICKER_TTL_MS = 5 * 60 * 1000;
/** Pairing-offer card cache cap (chatId → messageId); over this, drop the oldest. */
const PAIRING_CARD_CACHE_LIMIT = 32;
export class FeishuBot {
    ctx;
    config;
    lark;
    binder;
    store;
    allowlist;
    now;
    repair;
    runState = initialRunState();
    /** Serializes card operations (open/patch/settle/finalize) in event order. */
    cardChain = Promise.resolve();
    pendingPicker;
    cardMessageId;
    cardHash;
    /** Session id whose route facts were already backfilled from its log. */
    routeBackfilledFor;
    /** Live ask-user questions keyed by the card's question id. */
    pendingAsks = new Map();
    /** ask() request object → question id (router settled() arrives per-request). */
    askRequestIds = new WeakMap();
    /** The interactive /resume picker card awaiting a form submit. */
    resumeCardMessageId;
    /** Bot-created sessions' agent-owned model selection surfaces (/model live-switch). */
    selectionRefs = new Map();
    /** Session id → agent-preset id learned at bind/create time (footer display). */
    presetBySession = new Map();
    /** /btw side-question manager (phone surface; per-surface by design). */
    btw;
    /** The in-flight /model two-step flow. */
    modelFlow;
    /** Generic selection-card flows (selector FW; driven via presentSelection). */
    selectors;
    newFlow;
    /** Session ids with a corrupt-repair confirmation card currently out. */
    repairFlows = new Set();
    /** A /stop confirmation card is currently out (single slot). */
    stopConfirmInFlight = false;
    /** Bot-side surfaces the interactive adapters drive (selector-FW commands). */
    host;
    /** Inbound message that triggered the current turn (for the done reaction). */
    turnOriginMessageId;
    /** The bot's own open_id — group mention routing (resolved at start; optional). */
    botOpenId;
    /**
     * Pairing-offer cards currently out (chatId → messageId), so a repeated DM
     * in the same chat PATCHES the existing card instead of stacking a new one.
     * Bounded: over the cap the oldest chat's entry is dropped (a fresh card is
     * simply sent next time — self-healing, no correctness impact).
     */
    pairingCards = new Map();
    /** Per-session background-push scratch (firehose fold; bounded). */
    pushTracks = new Map();
    ticker;
    disposed = false;
    /** Inbound queue — the WS handler only pushes; a serial drain processes. */
    queue = [];
    draining = false;
    /** Optional per-root-session Feishu group mirror (fork addition). */
    mirror;
    constructor(deps) {
        this.ctx = deps.ctx;
        this.config = deps.config;
        this.runState.toolDetail = deps.config.toolDetail;
        this.lark = deps.lark;
        this.binder = deps.binder;
        this.store = deps.store;
        this.allowlist = deps.allowlist;
        this.mirror = deps.mirror;
        this.now = deps.now ?? Date.now;
        this.repair = deps.repair ?? defaultRepairBackend;
        this.selectors = new SelectorManager({
            // Card ops ride the same serial chain as every other card lifecycle
            // step so selector sends/patches never interleave with a settle.
            sendCard: (chatId, card) => this.chain(() => this.lark.sendCard(chatId, card)),
            patchCard: (messageId, card) => this.chain(() => this.lark.patchCard(messageId, card)),
            allowlisted: openId => this.mayOperate(openId),
            logger: this.ctx.logger,
        });
        this.newFlow = new NewSessionFlowManager({
            sendCard: (chatId, card) => this.chain(() => this.lark.sendCard(chatId, card)),
            patchCard: (messageId, card) => this.chain(() => this.lark.patchCard(messageId, card)),
            logger: this.ctx.logger,
        });
        this.host = {
            ctx: this.ctx,
            store: this.store,
            binder: this.binder,
            reply: text => this.reply(text),
            presentSelection: (chatId, spec) => this.presentSelection(chatId, spec),
            applyModelSelection: selection => this.applyModelSelection(selection),
            injectPrompt: text => this.injectPrompt(text),
            executeCommand: (name, line) => this.handlePassthrough(name, line),
            currentSelection: () => this.currentModelSelection(),
            boundAgent: () => this.ensureBoundAgent(),
        };
        // /btw — by-the-way side questions (phone copy of dsh-tui-pi's engine,
        // docs/adr/0001-btw-duplicated-not-shared.md). Per-surface by design:
        // this queue/slot/cancellation is independent of the TUI's overlay.
        this.btw = new BtwManager({
            stream: options => {
                const llm = this.ctx.get('llm');
                if (llm === undefined)
                    throw new Error('LLM 服务不可用。');
                return llm.stream({
                    provider: options.provider,
                    model: options.model,
                    ...(options.reasoningEffort === undefined
                        ? {}
                        : { reasoningEffort: options.reasoningEffort }),
                    messages: options.messages,
                    system: options.system,
                    ...(options.signal === undefined ? {} : { signal: options.signal }),
                });
            },
            sendCard: (chatId, card) => this.chain(() => this.lark.sendCard(chatId, card)),
            patchCard: (messageId, card) => this.chain(() => this.lark.patchCard(messageId, card)),
            notify: text => { void this.reply(text).catch(() => undefined); },
            resolveSelection: () => {
                // Sync projection only: a running main line always has a live route
                // (selection surface / runState) — the persistence fallback is irrelevant
                // for a btw, which requires the main line to be running.
                const bound = this.binder.getSessionId();
                const ref = bound === undefined ? undefined : this.selectionRefs.get(bound)?.current();
                if (ref !== undefined && ref.provider !== undefined && ref.model !== undefined) {
                    return {
                        provider: ref.provider,
                        model: ref.model,
                        ...(ref.reasoningEffort === undefined ? {} : { reasoningEffort: ref.reasoningEffort }),
                    };
                }
                if (this.runState.provider !== undefined && this.runState.model !== undefined) {
                    return {
                        provider: this.runState.provider,
                        model: this.runState.model,
                        ...(this.runState.reasoningEffort === undefined ? {} : { reasoningEffort: this.runState.reasoningEffort }),
                    };
                }
                return undefined;
            },
            buildSnapshot: () => {
                const agent = this.binder.getAgent();
                // dsh 0.1.7: the surface-driven derived history replaces the
                // soft-deprecated raw `snapshotEvents()` scan — compaction-replaced
                // turns drop off, so the side call sees the history the main agent
                // actually holds (see buildBtwSnapshot for the role/source filter).
                return agent === undefined
                    ? []
                    : buildBtwSnapshot(agent.session.deriveMessages(), this.config.btwContextMessages);
            },
            isMainRunning: () => this.binder.getAgent()?.status === 'running',
            isReadOnlyView: () => this.binder.isReadOnlyView(),
            beatMs: this.config.statusIntervalMs,
            logger: this.ctx.logger,
        });
    }
    /** Wire subscriptions, start the beat, open the Lark connection. */
    async start() {
        await this.store.ready();
        const offFirehose = this.ctx.on('session/event', (session, event) => {
            try {
                this.onSessionEvent(session, event);
            }
            catch (error) {
                this.ctx.logger.warn('dsh-feishu: firehose fold failed: %o', error);
            }
        });
        // dsh 0.1.5-rc.1: incremental streaming left the `session/event` firehose
        // (settlements only) and moved to per-agent `agent/assistant-stream`
        // frames. Root-scope listening sees every agent; frames are routed by the
        // agent's session id exactly like the firehose above.
        const offStream = this.ctx.on('agent/assistant-stream', (payload) => {
            try {
                this.onStreamFrame(payload.agent, payload.frame);
            }
            catch (error) {
                this.ctx.logger.warn('dsh-feishu: stream frame fold failed: %o', error);
            }
        });
        // dsh 0.1.5 agent lifecycle notifications: `agent/turn-stopping` fires the
        // moment a cancel/stop starts being honored (the phone sees "⛔ 停止中"
        // instead of the stale live phase), `agent/request-error` surfaces a model
        // failure immediately (the card shows the one-line summary even while a
        // retry is still scheduled). Both are routed by the agent's session id
        // exactly like the stream frames; children are ignored (their failures
        // settle through the parent's own request cycle). Neither event is part of
        // the cordis type surface this plugin imports — structural casts, same as
        // the ask/approval waterfalls.
        const onStopping = this.ctx.on;
        const offStopping = onStopping('agent/turn-stopping', payload => {
            try {
                const boundId = this.binder.getSessionId();
                if (boundId !== undefined && String(payload.agent.id) === boundId) {
                    foldTurnStopping(this.runState);
                    this.patchCurrentCard();
                }
            }
            catch (error) {
                this.ctx.logger.warn('dsh-feishu: turn-stopping fold failed: %o', error);
            }
        });
        const onRequestError = this.ctx.on;
        const offRequestError = onRequestError('agent/request-error', async (payload) => {
            try {
                const boundId = this.binder.getSessionId();
                if (boundId !== undefined && String(payload.agent.id) === boundId) {
                    const message = typeof payload.failure?.message === 'string' ? payload.failure.message : undefined;
                    foldRequestError(this.runState, message);
                    this.patchCurrentCard();
                }
            }
            catch (error) {
                this.ctx.logger.warn('dsh-feishu: request-error fold failed: %o', error);
            }
            return undefined; // observe-only: never owns the request recovery
        });
        const interval = setInterval(() => {
            try {
                this.beat();
            }
            catch {
                // A throwing beat must never take the process down.
            }
        }, this.config.statusIntervalMs);
        interval.unref?.();
        this.ticker = interval;
        this.cleanupFns.push(offFirehose, offStream, offStopping, offRequestError, () => clearInterval(interval));
        this.registerAskSurface();
        this.registerApprovalSurface();
        await this.mirror?.start();
        await this.lark.start(data => this.enqueue(data));
        // The bot's own open_id gates group mentions (only @bot dispatches).
        // Best-effort: a failure only degrades the gate to "any mention counts",
        // never blocks the p2p path.
        this.botOpenId = await this.lark.fetchBotOpenId();
        if (this.botOpenId === undefined) {
            this.ctx.logger.warn('dsh-feishu: bot open_id unresolvable — group mention gate accepts any mention');
        }
        // Restore the binding WITHOUT resuming: if the persisted session happens
        // to be live in this process, attach to it (no side effects). A stored
        // but cold id stays in the store only — the lazy resume happens on the
        // operator's first interaction, because an eager resume at startup would
        // occupy the registry and could block the TUI from resuming that session.
        const storedId = this.store.get().boundSessionId;
        if (storedId !== undefined && this.binder.getAgentFor(storedId) === undefined) {
            this.ctx.logger.info('dsh-feishu: stored binding %s is not live — will resume on first use', storedId);
        }
        await this.attachStoredBindingIfLive('startup');
    }
    /**
     * Attach the stored binding when its session is ALREADY live — never resume.
     *
     * Runs at startup and again from the firehose. A session the desktop opens
     * after this plugin started is not live at startup time, so the attach was
     * skipped and the phone went silent: `binder.getSessionId()` stays undefined,
     * which drops every card (`onSessionEvent` returns early) and makes every
     * claim false. `session/event` is a global subscription, so the stored
     * session's first event is a reliable second chance to finish the attach.
     *
     * @param reason - what triggered the attempt (log only).
     * @returns whether a live agent was found and bound.
     */
    async attachStoredBindingIfLive(reason) {
        if (this.storedAttachInFlight)
            return false;
        if (this.binder.getSessionId() !== undefined)
            return false;
        const bound = this.store.get().boundSessionId;
        if (bound === undefined || this.binder.getAgentFor(bound) === undefined)
            return false;
        this.storedAttachInFlight = true;
        try {
            await this.binder.bind(bound);
            void this.learnPreset(bound);
            this.backfillRoute();
            this.maybeOpenCardForRunningAgent();
            if (reason !== 'startup') {
                this.ctx.logger.info('dsh-feishu: attached the stored binding %s (%s)', bound, reason);
            }
            return true;
        }
        catch (error) {
            this.ctx.logger.warn('dsh-feishu: stored binding %s attach failed (%s): %o', bound, reason, error);
            return false;
        }
        finally {
            this.storedAttachInFlight = false;
        }
    }
    /** One stored-binding attach in flight; the firehose may fire many events. */
    storedAttachInFlight = false;
    cleanupFns = [];
    async dispose() {
        if (this.disposed)
            return;
        this.disposed = true;
        for (const fn of this.cleanupFns.splice(0)) {
            try {
                fn();
            }
            catch { /* contained */ }
        }
        if (this.ticker !== undefined)
            clearInterval(this.ticker);
        this.btw.dispose();
        // Clear every phone-side interactive flow before the WS dies: the cards
        // get a terminal patch instead of surviving as submittable zombies aimed
        // at a disposed bot. In race mode this only kills the CARD path — the
        // downstream/GUI route belongs to the host and stays alive, so the
        // arbiter must NOT fail the whole ask with ASK_ABORTED here (R-E, B2):
        // a dispose with an un-aborted request.signal is a card-path death, and
        // the race promise is allowed to settle later from downstream.
        for (const [questionId, entry] of [...this.pendingAsks]) {
            this.pendingAsks.delete(questionId);
            this.patchAskCard(entry, buildAskDismissedCard(entry.questions, 'cancelled', ''));
            entry.reject(new UserQuestionError('dsh-feishu is unloading — the ask was discarded', 'ASK_ABORTED'));
        }
        this.selectors.cancelAll('dsh-feishu disposed');
        // Let the terminal card patches flush while the WS is still open.
        await this.cardChain.catch(() => undefined);
        await this.mirror?.dispose().catch(() => undefined);
        this.lark.close();
        await this.binder.dispose().catch(() => undefined);
    }
    // ------------------------------------------------------------- inbound --
    /** WS receive callback — enqueue-only (3s ack window; no business logic). */
    enqueue(data) {
        const message = parseReceiveEvent(data);
        if (message === undefined)
            return;
        this.queue.push(message);
        if (this.queue.length > 50)
            this.queue.splice(0, this.queue.length - 50);
        void this.drain();
    }
    /** Run a card operation after every previously queued one completes. */
    chain(op) {
        const run = this.cardChain.then(op, op);
        this.cardChain = run.catch(() => undefined);
        return run;
    }
    async drain() {
        if (this.draining || this.disposed)
            return;
        this.draining = true;
        try {
            while (this.queue.length > 0 && !this.disposed) {
                const message = this.queue.shift();
                try {
                    await this.process(message);
                }
                catch (error) {
                    this.ctx.logger.warn('dsh-feishu: inbound processing failed: %o', error);
                }
            }
        }
        finally {
            this.draining = false;
        }
    }
    /** Reply with a body card — markdown renders in lark_md, not in msg_type=text. */
    async reply(text) {
        const chatId = this.store.get().lastChatId;
        if (chatId === undefined)
            return;
        await this.lark.sendCard(chatId, buildBodyCard(text));
    }
    /** Reply with a long body, segmented at the configured size; each segment ships as its own card. */
    async replyLong(text) {
        const chatId = this.store.get().lastChatId;
        if (chatId === undefined)
            return;
        for (const segment of segmentText(text, this.config.bodySegmentChars)) {
            await this.lark.sendCard(chatId, buildBodyCard(segment));
        }
    }
    /**
     * Group gate: only @-mentions of the bot are dispatched — group traffic
     * delivers EVERY message to the bot, and replying to all of them would
     * spam the chat. Without a resolvable bot open_id any mention counts (a
     * gate that dropped everything forever would be worse than a loose one).
     *
     * Images are the one exception to the mention rule: an image message cannot
     * carry @mentions, so a group image counts as addressed when THIS chat is
     * the bot's current dispatch surface (the operator has been driving from
     * here) and a session is bound. A group that never touched the bot never
     * receives image injection.
     */
    groupGate(message) {
        if (message.mentions.length === 0) {
            return message.messageType === 'image'
                && this.store.get().lastChatId === message.chatId
                && this.boundId() !== undefined;
        }
        return this.botOpenId === undefined || message.mentions.some(mention => mention.openId === this.botOpenId);
    }
    async process(message) {
        // A group the bot was added to by hand talks to a session of its own
        // (config groupChats): mint it on the first message that counts, then
        // route like any other binding below. A failed mint consumes the
        // message — it must not fall through to the management-DM session.
        if (await this.mirror?.adoptGroupChat(message, this.botOpenId) === true)
            return;
        // Guest mode (multi-user mirror groups): a NON-operator may drive a
        // mirrored session by @-mentioning the bot. This runs BEFORE the
        // pairing gate because that gate drops unknown senders outright —
        // exactly the people a meeting-style group is meant to admit. Scope is
        // tight: only groups this plugin mirrored itself, only text, and only
        // an @ aimed at the bot. Guests never reach the command flow below
        // (/stop, /resume, … stay operator-only) and never gain card rights.
        if (this.mirror?.guestAllowed(message, this.botOpenId) === true) {
            if (this.mirror.handleInbound(message, { guest: true }) === true)
                return;
        }
        // Pairing gate (replaces the plain allowlist check): the operator lists
        // are unioned with the PERSISTED pairing admins, re-read on every message
        // so a just-confirmed pairing takes effect in this very process. When the
        // union is empty, the first p2p DM is offered the pairing card instead of
        // being dropped; groups and configured-away senders stay silent.
        const decision = decidePairing({
            chatType: message.chatType,
            senderOpenId: message.openId,
            configOperators: [...this.allowlist],
            pairedOperators: this.store.get().pairedOperators ?? [],
        });
        if (decision.kind === 'ignore')
            return; // silent — non-operator
        if (decision.kind === 'offer-pairing') {
            await this.offerPairing(message.chatId);
            return;
        }
        // Mirror groups are session-scoped and intentionally exempt from the
        // group @ gate for the OPERATOR: the operator speaks freely, the group
        // maps to exactly one session. (Guests were handled above.)
        if (this.mirror?.handleInbound(message) === true)
            return;
        if (message.chatType === 'group' && !this.groupGate(message))
            return;
        if (this.store.get().lastChatId !== message.chatId) {
            await this.store.update({ lastChatId: message.chatId });
        }
        if (message.messageType === 'image') {
            await this.handleImage(message);
            return;
        }
        if (message.messageType !== 'text' || message.text === undefined || message.text === '') {
            // Silence policy: a bare @ in a group (the common empty mention) and a
            // whitespace-only p2p text (parsed to '') were always no-ops — keep it
            // that way; only a genuinely unsupported p2p TYPE earns the pointer.
            if (message.chatType === 'group' || message.messageType === 'text')
                return;
            await this.reply('目前仅支持文本和图片消息。');
            return;
        }
        const intent = classifyInbound(message.text);
        switch (intent.kind) {
            case 'help':
                await this.reply(helpText(this.boundId() !== undefined));
                break;
            case 'resume':
                await this.handleResumeList();
                break;
            case 'resume-pick':
                await this.handleResumePick(intent.n);
                break;
            case 'new':
                await this.handleNew();
                break;
            case 'status':
                await this.reply(this.statusText());
                break;
            case 'stop':
                await this.handleStop();
                break;
            case 'sub':
                await this.handleSub(intent.n);
                break;
            case 'model':
                await this.handleModel();
                break;
            case 'think':
                await this.interactiveCommand(runThinkCommand);
                break;
            case 'permission':
                await this.interactiveCommand(runPermissionCommand);
                break;
            case 'select-skill':
                await this.interactiveCommand(runSelectSkillCommand);
                break;
            case 'profile-switch':
                await this.interactiveCommand(runProfileSwitchCommand);
                break;
            case 'btw':
                await this.handleBtw(message, intent.line);
                break;
            case 'onboard':
                // Desktop-only one-shot config — never let it reach the model as a
                // prompt from the phone.
                await this.reply('「/feishu-onboard」是桌面端首次配置命令，请在电脑端 dsh 的 TUI 里运行；手机端完成配置后即可用 /help 开始。');
                break;
            case 'display':
                await this.store.update({ displayThink: intent.value === 'on' });
                await this.reply(intent.value === 'on' ? '已开启思考尾行显示。' : '已关闭思考尾行显示（/feishu-plugin think on 重新开启）。');
                break;
            case 'rejected':
                await this.reply(refusedReply(intent.name));
                break;
            case 'passthrough':
                await this.handlePassthrough(intent.name, intent.line);
                break;
            case 'prompt':
                await this.handlePrompt(message, intent.text);
                break;
        }
    }
    // ----------------------------------------------------------- pairing --
    /**
     * Effective operator gate: the configured allowlist OR a persisted pairing
     * admin (read fresh — a claim must take effect in-process immediately).
     * Every interactive surface (card callbacks, selector FW) funnels through
     * here so a paired admin is a first-class operator everywhere, not only on
     * the message path.
     */
    mayOperate(openId) {
        if (isOperator(openId, this.allowlist))
            return true;
        if (openId === undefined || openId === '')
            return false;
        const paired = this.store.get().pairedOperators;
        return Array.isArray(paired) && paired.includes(openId);
    }
    /**
     * Whether an admin exists at all (config ∪ paired, freshly read) — the
     * pairing card's claim window is open only while this is false.
     */
    hasAnyOperator() {
        if (this.allowlist.size > 0)
            return true;
        const paired = this.store.get().pairedOperators;
        return Array.isArray(paired) && paired.length > 0;
    }
    /**
     * Offer the pairing confirmation card in a p2p chat. A repeated DM in the
     * same chat patches the already-out card (no stacking); a patch failure
     * (card deleted/too old) falls back to a fresh send. Both sends swallow
     * API errors — `undefined` messageId simply means the offer never landed
     * and the next DM retries.
     */
    async offerPairing(chatId) {
        const existing = this.pairingCards.get(chatId);
        if (existing !== undefined) {
            const patched = await this.chain(() => this.lark.patchCard(existing, buildPairingOfferCard()));
            if (patched)
                return;
            this.pairingCards.delete(chatId);
        }
        const messageId = await this.chain(() => this.lark.sendCard(chatId, buildPairingOfferCard()));
        if (messageId === undefined)
            return;
        this.pairingCards.set(chatId, messageId);
        if (this.pairingCards.size > PAIRING_CARD_CACHE_LIMIT) {
            const oldest = this.pairingCards.keys().next().value;
            if (oldest !== undefined)
                this.pairingCards.delete(oldest);
        }
    }
    /**
     * A pairing-card tap arrived: claim admin for the TAPPER (the open_id in
     * the event, never the card's original target). The claim window is
     * re-checked at tap time against the CURRENT config ∪ paired union — a
     * stale card tapped after an operator was configured resolves to the
     * "已有管理员" terminal state instead of a second admin. Never throws:
     * a failed claim degrades to a log line, the card callback contract
     * forbids leaking errors into the SDK dispatcher.
     */
    async handlePairingClaim(openId, context) {
        try {
            const chatId = context.chatId ?? this.pairingChatIdOf(context.messageId);
            const messageId = context.messageId ?? (chatId === undefined ? undefined : this.pairingCards.get(chatId));
            if (this.hasAnyOperator()) {
                if (messageId !== undefined)
                    await this.lark.patchCard(messageId, buildPairingRejectedCard());
                if (chatId !== undefined)
                    this.pairingCards.delete(chatId);
                return;
            }
            await this.store.addPairedOperator(openId);
            if (messageId !== undefined)
                await this.lark.patchCard(messageId, buildPairingSuccessCard());
            if (chatId !== undefined) {
                this.pairingCards.delete(chatId);
                await this.lark.sendText(chatId, PAIRING_PERSIST_NOTE);
            }
        }
        catch (error) {
            this.ctx.logger.warn('dsh-feishu: pairing claim for %s failed: %o', openId, error);
        }
    }
    /** Reverse lookup: which chat a tracked pairing card was sent to. */
    pairingChatIdOf(messageId) {
        if (messageId === undefined)
            return undefined;
        for (const [chatId, tracked] of this.pairingCards) {
            if (tracked === messageId)
                return chatId;
        }
        return undefined;
    }
    // ------------------------------------------------------------ commands --
    async handleResumeList() {
        const persistence = this.ctx.get('sessionPersistence');
        if (persistence === undefined) {
            await this.reply('当前 profile 没有 session 持久化服务，无法列出会话。');
            return;
        }
        let rows;
        try {
            // Same last-update ordering as the TUI picker (jsonl mtimes; the walk
            // is best-effort and never throws — an unknown store root degrades to
            // createdAt ordering).
            rows = await buildResumeRows(persistence, await loadSessionLastUpdates());
        }
        catch (error) {
            this.ctx.logger.warn('dsh-feishu: /resume list failed: %o', error);
            await this.reply('读取会话列表失败，请稍后再试。');
            return;
        }
        const pickerId = randomUUID();
        this.pendingPicker = { id: pickerId, rows, expiresAt: this.now() + PICKER_TTL_MS };
        await this.store.update({ picker: this.pendingPicker });
        const chatId = this.store.get().lastChatId;
        if (chatId === undefined)
            return;
        const style = this.config.resumeListStyle ?? 'auto';
        if (style === 'list') {
            await this.lark.sendCard(chatId, buildSessionListAsMarkdown(rows, this.now()));
            return;
        }
        // sendCard swallows API errors and resolves undefined — that is the only
        // failure signal we get at send time: server rejection, rate-limit retries
        // exhausted, or a transport error. An old client that receives the card but
        // silently renders the table element blank fails AFTER delivery, which is
        // undetectable here — that scenario needs `resumeListStyle: 'list'` to
        // force the markdown list outright. In `auto` mode degrade exactly once on
        // a send-time failure; a second failure falls through to the existing
        // onError sink.
        const messageId = await this.lark.sendCard(chatId, buildResumePickerCard(rows, pickerId, this.now()));
        if (messageId === undefined && style === 'auto') {
            this.ctx.logger.warn('dsh-feishu: /resume picker card failed to send — falling back to markdown list');
            await this.lark.sendCard(chatId, buildSessionListAsMarkdown(rows, this.now()));
            return;
        }
        this.resumeCardMessageId = messageId;
    }
    /**
     * The effective picker: the in-memory one wins, the PERSISTED one is the
     * fallback after a restart (bot state survives reboots; the raw picker
     * previously died with the process, stranding `/resume N` replies).
     */
    currentPicker() {
        return this.pendingPicker ?? this.store.get().picker;
    }
    async handleResumePick(n) {
        await this.resumePickCore(n);
    }
    /** Interactive picker submit (card.action.trigger) → same core as /resume N. */
    async handleResumeAction(parsed) {
        const picker = this.currentPicker();
        if (picker === undefined || picker.id !== parsed.pickerId) {
            // A stale card from an earlier list — its picker id no longer matches.
            this.reply('选择已过期（旧列表的卡片）。先发 /resume 刷新。').catch(() => undefined);
            return;
        }
        await this.resumePickCore(parsed.index);
    }
    /** Shared bind flow for the text path (/resume N) and the card submit. */
    async resumePickCore(n) {
        const picker = this.currentPicker();
        if (picker === undefined || picker.expiresAt < this.now()) {
            this.pendingPicker = undefined;
            await this.store.update({ picker: undefined });
            this.resumeCardMessageId = undefined;
            await this.reply('选择已过期。先发 /resume 查看会话列表。');
            return;
        }
        const row = pickResumeRow(picker.rows, n);
        if (row === undefined) {
            await this.reply(`序号超出范围（1–${picker.rows.length}）。重新发 /resume 刷新列表。`);
            return;
        }
        try {
            await this.bindAndAnnounce(row);
        }
        catch (error) {
            this.ctx.logger.warn('dsh-feishu: bind %s failed: %o', row.sessionId, error);
            if (error instanceof SessionAlreadyOwnedError) {
                await this.degradeToRemoteWatch(row);
                return;
            }
            // The reason rides along (clipped): a bare "failed" on the phone gave
            // nothing to debug from — the whole /resume investigation stalled on it.
            const reason = clipLine(String(error instanceof Error ? error.message : error), 200);
            if (/corrupt .*(session|zstandard) log/i.test(reason)) {
                // Torn record inside a complete zstd frame — historical double-writer
                // damage. The phone can repair it in place (vendored tool + backup);
                // without a locatable log dir, keep pointing at the desktop tool.
                await this.offerCorruptRepair(row);
                return;
            }
            await this.reply(`进入会话失败：${reason === '' ? '未知错误' : reason}`);
        }
    }
    /**
     * The host's single-writer guard fired on a bind (SessionAlreadyOwnedError):
     * another dsh process drives the session under its kernel write lease.
     * Degrade to a READ-ONLY view over its persisted log instead of a dead end
     * — the same fold pipeline paints round cards, so every turn's final reply
     * lands on the phone (poll-delayed). Queued follow-ups drive an automatic
     * takeover once the other process releases the session. Shared by the
     * /resume failure path and the post-repair re-entry (a racer can take the
     * session in the gap between the repair and the bind).
     */
    async degradeToRemoteWatch(row) {
        // Read-only watching is not a live main line — btw has nothing to run
        // alongside; cancel any in-flight side call on the switch.
        this.btw.cancelAll();
        try {
            await this.binder.watchRemote(row.sessionId, async (events) => {
                for (const event of events) {
                    // Stub session header matching the bound id — turn cards,
                    // tool rows and todo updates reuse the live pipeline verbatim.
                    this.onSessionEvent({ id: row.sessionId }, event);
                }
            });
            // Queued follow-ups drive an automatic takeover at the next idle.
            this.binder.setOnPromotable(async () => {
                await this.store.update({ boundSessionId: row.sessionId });
                this.resetRunView();
                this.backfillRoute();
                this.binder.drainOutboxIntoAgent();
                await this.reply('已自动接管该会话，排队消息已发送；本轮起由此端驱动。');
            });
            await this.store.update({ boundSessionId: row.sessionId });
            void this.learnPreset(row.sessionId);
            await this.reply(`已进入只读旁观：${row.preview}\n`
                + '该会话正由另一个进程驱动，为避免日志分叉不能从这里派活；\n'
                + '对面的最终回复会同步到这里，此时发消息会先排队，对面释放后自动接管并发出。/resume 或 /new 可切换。');
        }
        catch (watchError) {
            this.ctx.logger.warn('dsh-feishu: watch remote %s failed: %o', row.sessionId, watchError);
            // Watching is best-effort — its own failure gets a plain refusal.
            const reason = clipLine(String(watchError instanceof Error ? watchError.message : watchError), 200);
            await this.reply(`只读旁观失败：${reason === '' ? '未知错误' : reason}`);
        }
    }
    /**
     * The bind + first-reply + picker-settle half of a successful /resume —
     * shared by the picker path and the post-repair re-entry (whose picker is
     * long gone; the row alone is enough). `notice`, when given, prefixes the
     * announcement so a repair lands as ONE message after the bind succeeded.
     */
    async bindAndAnnounce(row, notice) {
        // Switching sessions strands the btw context snapshot — cancel first.
        this.btw.cancelAll();
        const bound = await this.binder.bind(row.sessionId, await this.resolveResumeRoute(row.sessionId));
        void this.learnPreset(row.sessionId);
        // An explicit resume can itself be the takeover the promote poll waits
        // for (0.16.1 made bind clear the view) — drain what the operator queued
        // while spectating. Switching to a DIFFERENT session drops their queue.
        let queueNote = '';
        if (bound.tookOverWatch === true) {
            const queued = this.binder.outboxSize();
            this.binder.drainOutboxIntoAgent();
            if (queued > 0)
                queueNote = `\n（排队 ${queued} 条已随接管发送）`;
        }
        else if (typeof bound.droppedQueued === 'number' && bound.droppedQueued > 0) {
            queueNote = `\n（已丢弃 ${bound.droppedQueued} 条排队消息——它们属于之前被旁观的会话）`;
        }
        await this.store.update({ boundSessionId: row.sessionId, picker: undefined });
        this.pendingPicker = undefined;
        this.resetRunView();
        this.backfillRoute();
        await this.reply((notice === undefined ? '' : `${notice}\n`)
            + `已进入会话：${row.preview}\n`
            + `（${bound.mode === 'attached' ? '附着正在运行的会话' : '已从持久化恢复'} · ${row.sessionId.slice(0, 8)}）`
            + `${queueNote}\n`
            + '直接发消息即可派活；/help 查看全部命令。');
        // Settle the interactive picker card (best-effort; absent after restart).
        if (this.resumeCardMessageId !== undefined) {
            const cardId = this.resumeCardMessageId;
            this.resumeCardMessageId = undefined;
            void this.chain(() => this.lark.patchCard(cardId, buildResumePickedCard(row)));
        }
        this.maybeOpenCardForRunningAgent();
        return bound;
    }
    // -------------------------------------------------------- corrupt repair --
    /**
     * A /resume died on a corrupt log: resolve the session's storage dir and
     * put up a repair confirmation card. The interactive part runs DETACHED —
     * resumePickCore can be executing inside a card-chain task (card submit
     * path), and presentSelection dead-locks when awaited from that chain
     * (its sends enqueue on the very same chain).
     */
    async offerCorruptRepair(row) {
        const dir = await this.binder.sessionDirOf(row.sessionId);
        const chatId = this.store.get().lastChatId;
        if (dir === undefined || chatId === undefined) {
            await this.reply(this.corruptPointerText());
            return;
        }
        if (this.repairFlows.has(row.sessionId)) {
            await this.reply('修复确认卡已在上面，请在原卡片上操作。');
            return;
        }
        this.repairFlows.add(row.sessionId);
        // Detached — see the invariant above. The catch mirrors the interactive
        // command wrapper: log, then ONE best-effort reply (itself allowed to
        // fail), so a flaky Lark send never surfaces as an unhandled rejection
        // in this long-lived process.
        void this.repairFlow(row, dir, chatId)
            .catch(async (error) => {
            this.ctx.logger.warn('dsh-feishu: repair flow for %s failed: %o', row.sessionId, error);
            await this.reply('修复流程异常中断，原文件未动。').catch(() => undefined);
        })
            .finally(() => {
            this.repairFlows.delete(row.sessionId);
        });
    }
    /** The desktop-tool pointer (degrade path when no log dir is resolvable). */
    corruptPointerText() {
        return '该会话日志已损坏（多为历史双写者写入所致），无法从这里进入。\n'
            + '修复要在电脑端做：关闭使用该会话的 dsh 进程后，运行 dsh-tui-pi 的\n'
            + 'scripts/repair-session-log.mjs <session.jsonl.zstd> --apply，\n'
            + '按提示把 *.repaired 换回原位，再重试 /resume。';
    }
    /** Confirmation card → one-shot repair → re-enter the session. */
    async repairFlow(row, dir, chatId) {
        let outcome;
        try {
            outcome = await this.presentSelection(chatId, {
                title: '会话日志已损坏',
                description: '（多为历史双写者写入所致）修复会重建日志并保留备份，原文件不会删除。',
                options: [
                    { value: 'repair', label: '🛠 修复并进入' },
                    { value: 'skip', label: '先不修' },
                ],
                mode: 'buttons',
            });
        }
        catch (error) {
            // The card never went out — degrade to the desktop-tool pointer.
            this.ctx.logger.warn('dsh-feishu: repair card for %s failed: %o', row.sessionId, error);
            await this.reply(this.corruptPointerText());
            return;
        }
        // Expired stays silent: the framework already patched the card grey, and
        // the operator who left it to expire should not get pinged afterwards.
        if (outcome.status === 'expired')
            return;
        if (outcome.status !== 'picked' || outcome.value !== 'repair') {
            await this.reply('好的，未做修改。');
            return;
        }
        await this.repairAndEnter(row, dir);
    }
    /**
     * The guarded repair: rebuild the corrupt log, verify the result, then swap
     * and re-enter. Every failure path leaves the original byte-identical.
     *
     * Cross-process arbitration note (0.1.5): a corrupt log cannot be DRIVEN —
     * any process that tries to open it for write fails at log validation and
     * the host's kernel write lease is released with that failure, so there is
     * no live writer to exclude during the rebuild window (the pre-0.1.5
     * pid-file guard here was deleted with the host lease taking over
     * arbitration). A racer that takes the session after the swap degrades the
     * re-entry below to the same read-only watch a refused /resume gets.
     */
    async repairAndEnter(row, dir) {
        // Compressed or raw — sessions written without zstd exist on disk.
        const logPath = await this.repair.locateSessionLog(dir);
        if (logPath === undefined) {
            await this.reply('修复失败：会话目录下没有日志文件，原文件未动。');
            return;
        }
        try {
            const applied = await this.repair.runRepair(logPath, { apply: true });
            if (applied.status === 'failed') {
                await this.reply(`修复失败：${applied.detail ?? '未知原因'}，原文件未动。`);
                return;
            }
            if (applied.status !== 'repaired' || applied.repairedPath === undefined) {
                // The tool found no seq violations — the bind failure had another
                // shape; touching nothing is the only safe answer.
                await this.reply('修复检查未发现可修的损坏，原文件未动；请重新 /resume 看具体报错。');
                return;
            }
            if (!(await this.repair.verifyClean(applied.repairedPath))) {
                await this.reply('修复失败：重建的日志未通过完整性校验，未换入，原文件未动。');
                return;
            }
            await this.repair.swapRepaired(logPath, applied.repairedPath);
        }
        catch (error) {
            this.ctx.logger.warn('dsh-feishu: repair %s failed: %o', logPath, error);
            await this.reply(`修复失败：${clipLine(String(error instanceof Error ? error.message : error), 200) || '未知原因'}，原文件未动。`);
            return;
        }
        // Bind FIRST, announce after: replying (a network round-trip) before the
        // bind would only widen the window for a racer — and the bind's own
        // SessionAlreadyOwnedError has a degrade path below.
        try {
            await this.bindAndAnnounce(row, '✅ 已修复并换入（原件备份为 .corrupt-bak）。');
        }
        catch (error) {
            if (error instanceof SessionAlreadyOwnedError) {
                await this.degradeToRemoteWatch(row);
                return;
            }
            const reason = clipLine(String(error instanceof Error ? error.message : error), 200);
            if (/corrupt .*(session|zstandard) log/i.test(reason)) {
                await this.reply(`换入后仍报日志损坏（${reason}）——请改用电脑端工具核查。`);
                return;
            }
            await this.reply(`进入会话失败：${reason === '' ? '未知错误' : reason}`);
        }
    }
    /**
     * /new: close the current binding and start a FRESH session bound to the
     * bot. The old stream gets its visual boundary — the last card greys out
     * (已解绑), then a 🆕 header card marks where the new session begins; the
     * chat history itself is never deleted (round cards are the operator's
     * record). The new session inherits the previous one's cwd when readable,
     * else the process cwd.
     */
    async handleBtw(message, rawInput) {
        const text = await this.btw.handleBtw(rawInput, message.chatId);
        await this.reply(text);
    }
    async handleNew() {
        // A fresh session strands the btw context snapshot — cancel first.
        this.btw.cancelAll();
        const previousId = this.binder.getSessionId() ?? this.store.get().boundSessionId;
        const cwd = this.newSessionCwd(previousId);
        const selection = this.newSessionDefaultSelection(previousId);
        const chatId = this.store.get().lastChatId;
        if (chatId === undefined) {
            await this.reply('还没有可用的飞书会话，先在手机上给机器人发条消息。');
            return;
        }
        const spec = await this.buildNewSessionSpec(cwd, selection);
        // No workspace to land in → /new is impossible (NA). The registry is the
        // authoritative source; a profile WITHOUT the service keeps the legacy
        // fallback cwd behavior instead of blocking.
        if (spec.workspaces !== undefined && spec.workspaces.length === 0) {
            await this.reply('当前环境没有任何已注册的 workspace（NA），无法创建新会话。请先在桌面端或 Web UI 打开一个工作目录后再试 /new。');
            return;
        }
        // The config card goes out; the session is minted ONLY on submit
        // (handleNewOutcome). Cancel/expiry patch the grey terminal card inside
        // the flow manager and land here as no-ops. present() resolves
        // undefined when the CARD SEND itself failed (sendCard swallows API
        // errors) — never stay silent there, the operator tapped /new and got
        // nothing otherwise.
        void this.newFlow.present(chatId, spec)
            .then(outcome => {
            if (outcome === undefined)
                return this.reply('新会话配置卡发送失败，请重试 /new。');
            return this.handleNewOutcome(outcome, { cwd, selection });
        })
            .catch(error => {
            this.ctx.logger.warn('dsh-feishu: /new config flow failed: %o', error);
            void this.reply('新会话配置流程出错，请重试 /new。').catch(() => undefined);
        });
    }
    /** The cwd a fresh session starts in: the bound session's cwd, else here. */
    newSessionCwd(previousId) {
        let cwd = process.cwd();
        if (previousId !== undefined) {
            const sessions = this.ctx.get('sessions');
            const headerCwd = sessions?.get(previousId)?.header?.cwd;
            if (typeof headerCwd === 'string' && headerCwd !== '')
                cwd = headerCwd;
        }
        return cwd;
    }
    /**
     * Model selection the /new card PRE-FILLS (a bare agents.create has NO
     * provider/model — the first request dies with "agent has no
     * provider/model", Round 0 ❌ in live use). Resolution order:
     * 1. the previous session's own selection incl. reasoning effort
     *    (continuity: same model + effort, fresh context) from its log;
     * 2. the phone's own stored default (provider/model/effort saved by
     *    /model, /think or /profile-switch on the phone) — the operator's
     *    explicit pick beats the settings default;
     * 3. the settings' default model via ctx.agentDefaultModel — the same
     *    fallback the TUI seeds from before creating.
     */
    newSessionDefaultSelection(previousId) {
        let selection;
        if (previousId !== undefined) {
            const sessions = this.ctx.get('sessions');
            const events = sessions?.get(previousId)?.events;
            if (Array.isArray(events) && events.length > 0) {
                const backfill = backfillRouteFromLog(events);
                if (backfill.provider !== undefined && backfill.model !== undefined) {
                    selection = {
                        provider: backfill.provider,
                        model: backfill.model,
                        ...(backfill.reasoningEffort === undefined ? {} : { reasoningEffort: backfill.reasoningEffort }),
                    };
                }
            }
        }
        if (selection === undefined) {
            const phone = this.store.get().phoneModel;
            if (phone?.provider !== undefined && phone?.model !== undefined) {
                selection = {
                    provider: phone.provider,
                    model: phone.model,
                    ...(phone.reasoningEffort === undefined ? {} : { reasoningEffort: phone.reasoningEffort }),
                };
            }
        }
        if (selection === undefined) {
            const defaultModel = this.ctx.get('agentDefaultModel');
            const fallback = defaultModel?.currentSelection?.();
            if (fallback?.provider !== undefined && fallback?.model !== undefined) {
                selection = fallback;
            }
        }
        return selection;
    }
    /**
     * Dropdown sources for the /new config card — every field is best-effort:
     * a source that is absent (no presets service on this profile), fails, or
     * answers nothing just omits its dropdown, and the submit falls back to
     * the default-resolution chain for that key.
     */
    async buildNewSessionSpec(cwd, selection) {
        // Mutable build view of the readonly card spec.
        const spec = {};
        // Workspaces FIRST: the new session lands in an EXISTING workspace the
        // operator picks — never an invented path. An empty registry means /new
        // is impossible (NA) and no card goes out at all.
        try {
            const registry = this.ctx.get('workspaceRegistry');
            if (registry?.list !== undefined) {
                const entities = registry.list();
                const choices = entities
                    .filter(workspace => typeof workspace.path === 'string' && workspace.path !== '')
                    .map(workspace => ({
                    value: workspace.path,
                    label: clipLine(typeof workspace.title === 'string' && workspace.title !== ''
                        ? workspace.title
                        : workspace.path.split('/').pop() || workspace.path, 48),
                }));
                // Set even when EMPTY — an empty list from a PRESENT registry is the
                // NA signal (no workspace to land in); only an ABSENT registry leaves
                // the field undefined (legacy fallback cwd).
                spec.workspaces = choices;
                if (choices.length > 0) {
                    spec.defaultWorkspace = choices.some(choice => choice.value === cwd) ? cwd : choices[0]?.value;
                }
            }
        }
        catch {
            // Registry unavailable — the dropdown is omitted, cwd falls back.
        }
        try {
            // dsh 0.1.7 reimplements the presets service as agent-preset-registry
            // under the SAME context key with a compatible in-process surface —
            // remoteExportList() still answers the roster (id/name/isDefault),
            // minus the removed `trust` dimension (user-authored rows no longer
            // distinguishable, so the label shows the shipped roster only).
            const presets = this.ctx.get('agentPresets');
            if (presets?.remoteExportList !== undefined) {
                const roster = await presets.remoteExportList();
                const choices = roster.presets
                    .filter(preset => preset.broken !== true)
                    .map(preset => ({
                    value: preset.id,
                    label: `${preset.name ?? preset.id}${preset.isDefault === true ? ' ★' : ''}`,
                }));
                if (choices.length > 0) {
                    spec.presets = choices;
                    spec.defaultPreset = roster.presets.find(preset => preset.isDefault === true)?.id ?? choices[0]?.value;
                }
            }
        }
        catch {
            // Preset roster unavailable — the dropdown is omitted.
        }
        const llm = this.ctx.get('llm');
        const provider = selection?.provider;
        if (llm?.listModels !== undefined && provider !== undefined) {
            try {
                const models = await llm.listModels(provider);
                const choices = models.map(model => ({
                    value: model.id,
                    label: model.name === undefined || model.name === model.id ? model.id : `${model.name} (${model.id})`,
                }));
                if (choices.length > 0) {
                    spec.models = choices;
                    spec.defaultModel = selection?.model;
                }
            }
            catch {
                // Model metadata unavailable — the dropdown is omitted.
            }
        }
        if (llm?.resolveModelInfo !== undefined && provider !== undefined && selection?.model !== undefined) {
            try {
                const info = await llm.resolveModelInfo(provider, selection.model);
                const efforts = info.reasoning?.efforts;
                if (efforts !== undefined && efforts.length > 0) {
                    spec.efforts = [{ value: DEFAULT_EFFORT, label: '默认' }, ...efforts.map(effort => ({ value: effort.id, label: effort.name }))];
                    spec.defaultEffort = selection.reasoningEffort ?? DEFAULT_EFFORT;
                }
            }
            catch {
                // Effort metadata unavailable — the dropdown is omitted.
            }
        }
        const contextParts = [];
        if (provider !== undefined)
            contextParts.push(`provider：${provider}（换 provider 用 /model）`);
        contextParts.push(`cwd：${cwd.split('/').pop() || cwd}`);
        spec.contextLine = contextParts.join(' · ');
        return spec;
    }
    /**
     * The operator submitted (or closed) the /new config card. Only a submit
     * mints a session: the picks overlay the resolved defaults, each absent
     * key keeping the default. The preset id goes to the binder verbatim —
     * omitted resolves the deployment default (issue #2 parity).
     */
    async handleNewOutcome(outcome, base) {
        if (outcome.status !== 'submitted')
            return;
        const picks = outcome.picks;
        // The picked workspace path IS the new session's cwd; absent (card
        // without the dropdown) falls back to the resolved cwd.
        const cwd = picks.workspace ?? base.cwd;
        const provider = base.selection?.provider;
        const model = picks.model ?? base.selection?.model;
        let selection;
        if (provider !== undefined && model !== undefined) {
            let reasoningEffort;
            if (picks.effort === undefined)
                reasoningEffort = base.selection?.reasoningEffort;
            else if (picks.effort === DEFAULT_EFFORT)
                reasoningEffort = undefined;
            else
                reasoningEffort = picks.effort;
            selection = { provider, model, ...(reasoningEffort === undefined ? {} : { reasoningEffort }) };
        }
        // Grey out the live card BEFORE resetRunView clears cardMessageId —
        // the original ordering made this patch dead code.
        await this.closeCardAsDetached();
        this.resetRunView();
        try {
            const created = await this.binder.createNew(cwd, selection, picks.preset);
            if (created.model !== undefined) {
                this.selectionRefs.set(created.sessionId, created.model);
            }
            void this.learnPreset(created.sessionId, picks.preset);
            await this.store.update({ boundSessionId: created.sessionId, picker: undefined });
            const rows = [
                { field: 'Workspace', value: cwd.split('/').pop() || cwd },
                { field: 'Preset', value: picks.preset ?? '环境默认' },
                { field: 'Model', value: provider !== undefined || model !== undefined ? [provider, model].filter(Boolean).join(' / ') : '环境默认' },
                { field: 'Think', value: picks.effort ?? base.selection?.reasoningEffort ?? DEFAULT_EFFORT },
                { field: 'Session', value: created.sessionId.slice(0, 8) },
            ];
            await this.lark.patchCard(outcome.messageId, buildNewSessionCreatedCard(rows, created.sessionId));
        }
        catch (error) {
            // Creation failed — ensure we stay cleanly unbound and say why.
            await this.binder.detach();
            await this.store.update({ boundSessionId: undefined });
            this.ctx.logger.warn('dsh-feishu: /new create failed: %o', error);
            const reason = clipLine(String(error instanceof Error ? error.message : error), 200);
            await this.lark.patchCard(outcome.messageId, buildNewSessionFailedCard(reason === '' ? '未知错误' : reason)).catch(() => undefined);
            await this.reply(`新会话创建失败：${reason === '' ? '未知错误' : reason}`);
        }
    }
    async handleStop() {
        const agent = this.binder.getAgent();
        if (agent === undefined) {
            await this.reply('当前未绑定会话。');
            return;
        }
        if (agent.status !== 'running') {
            await this.reply('当前没有正在运行的 turn。');
            return;
        }
        // Second-tap guard: one pending confirmation at a time. The flow runs
        // DETACHED — handleStop fires from the inbound drain (fine to await) but
        // also from card-action taps, and presentSelection dead-locks when
        // awaited from inside the card chain.
        if (this.stopConfirmInFlight) {
            await this.reply('停止确认卡已在上面，请在原卡片上操作。');
            return;
        }
        const chatId = this.store.get().lastChatId;
        if (chatId === undefined)
            return;
        this.stopConfirmInFlight = true;
        void this.stopConfirmFlow(chatId)
            .catch(async (error) => {
            this.ctx.logger.warn('dsh-feishu: stop confirm flow failed: %o', error);
            await this.reply('停止确认流程异常中断。').catch(() => undefined);
        })
            .finally(() => {
            this.stopConfirmInFlight = false;
        });
    }
    /** Confirmation card → the actual everything-stop on 确认停止 only. */
    async stopConfirmFlow(chatId) {
        // 60s lifetime via the spec signal: an abort settles the flow cancelled,
        // exactly like the framework's own TTL expiry (silent, card greyed).
        let outcome;
        try {
            outcome = await this.presentSelection(chatId, {
                title: '⛔ 确认停止当前 turn？',
                description: '停止会打断正在运行的 agent（排队中的消息保留）。60 秒内未操作自动取消。',
                options: [
                    { value: 'stop', label: '⛔ 确认停止' },
                    { value: 'back', label: '返回' },
                ],
                mode: 'buttons',
                signal: AbortSignal.timeout(60_000),
            });
        }
        catch (error) {
            this.ctx.logger.warn('dsh-feishu: stop confirm card failed: %o', error);
            await this.reply('停止确认卡发送失败。');
            return;
        }
        if (outcome.status !== 'picked' || outcome.value !== 'stop')
            return;
        await this.stopNow();
    }
    /** The everything-stop: phone-side btw calls die too. */
    async stopNow() {
        this.btw.cancelAll();
        const agent = this.binder.getAgent();
        if (agent === undefined || agent.status !== 'running')
            return;
        try {
            agent.cancel({ kind: 'user' }, { keepInbox: true });
            // Background/continuable children survive the parent cancel (they do
            // not ride the tool call's abort signal) — sweep every live child the
            // run state tracks, the same everything-stop leg the TUI's bridge
            // provides (dsh-tui-pi 2.10.0). keepInbox preserves a continuable
            // child's queued work; this stops the running turn, not the child.
            let stoppedChildren = 0;
            const agents = this.ctx.agents;
            for (const row of subagentRows(this.runState)) {
                if (row.outcome !== undefined)
                    continue;
                try {
                    agents?.get(row.childId)?.cancel({ kind: 'user' }, { keepInbox: true });
                    stoppedChildren += 1;
                }
                catch {
                    // Child not live in this process — nothing to stop.
                }
            }
            await this.reply(stoppedChildren > 0
                ? `已发送停止指令（含 ${stoppedChildren} 个子代理；排队中的消息保留）。`
                : '已发送停止指令（排队中的消息保留）。');
        }
        catch (error) {
            this.ctx.logger.warn('dsh-feishu: stop failed: %o', error);
            await this.reply('停止指令发送失败。');
        }
    }
    /**
     * Round-card quick action: ⛔ 停止 is exactly the /stop path (btw calls die
     * too); ▶️ 继续 nudges the agent with the literal word — a turn that ended
     * mid-work (or an unattended question in text) picks up from there. The
     * injected prompt IS the feedback when it lands (the new turn opens its own
     * card); only the refused paths need a reply.
     */
    async handleRoundAction(op) {
        if (op === 'stop') {
            await this.handleStop();
            return;
        }
        const outcome = await this.injectPrompt('继续');
        if (outcome === 'refused') {
            await this.reply(this.binder.isReadOnlyView()
                ? '当前为只读旁观（该会话正由另一进程驱动），无法从这里派活。'
                : '尚未绑定会话。发 /resume 进入一个会话。');
        }
    }
    async handleSub(n) {
        const rows = subagentRows(this.runState);
        if (rows.length === 0) {
            await this.reply('当前 turn 没有子代理活动。');
            return;
        }
        if (n < 1 || n > rows.length) {
            await this.reply(`序号超出范围（1–${rows.length}）。`);
            return;
        }
        const row = rows[n - 1];
        const status = row.outcome === undefined ? '运行中' : `已结束（${row.outcome}）`;
        const lines = [
            `🧵 ${row.label} · ${status}`,
            `round ${row.rounds}${row.lastTool !== undefined ? ` · 最近工具 ${row.lastTool}` : ''}`,
        ];
        if (row.tail !== undefined)
            lines.push(`最新输出：${clipLine(row.tail, 500)}`);
        else
            lines.push('（暂无输出）');
        await this.reply(lines.join('\n'));
    }
    async handlePassthrough(name, line) {
        const agent = await this.ensureBoundAgent();
        if (agent === undefined) {
            await this.reply('尚未绑定会话。先发 /resume 进入一个会话。');
            return;
        }
        const commands = this.ctx.get('commands');
        if (commands === undefined) {
            await this.reply('当前 profile 没有命令服务，无法透传。');
            return;
        }
        if (commands.find?.(agent, name) === undefined) {
            await this.reply(`命令 /${name} 在当前环境不可用。`);
            return;
        }
        try {
            // alpha.3 signature: execute(agent, line, images, signal) — the images
            // array is mandatory (pass empty for text-only passthrough).
            const execution = commands.execute(agent, line, [], AbortSignal.timeout(30_000));
            const outcome = await execution;
            const text = outcome?.result?.text;
            if (outcome?.result?.kind === 'error') {
                await this.reply(`/${name} 执行失败：${clipLine(text ?? '未知错误', 500)}`);
            }
            else if (text !== undefined && text !== '') {
                await this.replyLong(text);
            }
            else {
                await this.reply(`/${name} 已执行。`);
            }
        }
        catch (error) {
            this.ctx.logger.warn('dsh-feishu: passthrough /%s failed: %o', name, error);
            await this.reply(`/${name} 执行出错。`);
        }
    }
    /**
     * Shared prompt-injection channel (operator messages AND the interactive
     * adapters' skill activation): running turns get steered (join the CURRENT
     * turn's next round), idle sessions open the next turn. 'refused' covers
     * the read-only view and the missing binding — callers word their replies.
     * Content is a block array: text for prompts, text+image for pictures.
     */
    async injectContent(content) {
        if (content.length === 0)
            return 'refused';
        if (this.binder.isReadOnlyView())
            return 'refused';
        const agent = await this.ensureBoundAgent();
        if (agent === undefined)
            return 'refused';
        const userMessage = createUserMessage({
            content: [...content],
            source: { kind: 'user' },
        });
        if (agent.status === 'running') {
            // Default steer: mid-turn messages join the CURRENT turn's next round
            // (dsh inbox target next-step) so course corrections land immediately,
            // instead of waiting out the turn as a queued followup.
            agent.steer(userMessage);
            return 'steered';
        }
        agent.followup(userMessage);
        return 'opened';
    }
    async injectPrompt(text) {
        if (text === '')
            return 'refused';
        return this.injectContent([{ type: 'text', text }]);
    }
    async handlePrompt(message, text) {
        if (text === '')
            return;
        if (this.binder.isReadOnlyView()) {
            // Lockless viewer: never bounce — QUEUE. The promote poll re-binds the
            // moment the other driver releases the lease and fires the registered
            // takeover hook (drain + announce), completing the queue-and-take-over
            // contract the degrade announce promises.
            this.binder.queueRemoteFollowup(text);
            await this.lark.react(message.messageId, EMOJI_SEEN);
            await this.reply(`已排队（第 ${this.binder.outboxSize()} 条）：该会话正由另一进程驱动，`
                + '对面释放后自动接管并发出；/resume 或 /new 可切换。');
            return;
        }
        const outcome = await this.injectPrompt(text);
        if (outcome === 'refused') {
            // Watching can no longer reach here (queued above); refusal means no
            // live binding.
            await this.reply('尚未绑定会话。发 /resume 查看并进入一个会话；/help 查看命令。');
            return;
        }
        if (outcome === 'opened') {
            // Tie the done-reaction to this message only when OUR prompt opens the
            // next turn; a steered message belongs to a turn we do not own.
            this.turnOriginMessageId = message.messageId;
        }
        await this.lark.react(message.messageId, EMOJI_SEEN);
    }
    /**
     * An image message from an operator: download the resource bytes, sniff the
     * media type (Feishu declares none), commit a durable attachment ref, and
     * inject an image-block user message through the shared steer/followup
     * channel. The model route must accept image input (inputModalities) —
     * a route that does not fails the turn visibly, same as the desktop.
     */
    async handleImage(message) {
        if (this.binder.isReadOnlyView()) {
            await this.reply('当前为只读旁观（该会话正由另一进程驱动），图片无法注入；发 /resume 切换会话。');
            return;
        }
        if (message.imageKey === undefined) {
            await this.reply('图片消息缺少可下载的资源，无法注入。');
            return;
        }
        const attachments = this.ctx.get('attachments');
        if (attachments === undefined || typeof attachments.saveImage !== 'function') {
            await this.reply('当前 profile 没有附件服务，图片无法进会话。');
            return;
        }
        const bytes = await this.lark.downloadImage(message.messageId, message.imageKey);
        if (bytes === undefined || bytes.length === 0) {
            await this.reply('图片下载失败，请重发一次。');
            return;
        }
        const mediaType = sniffImageMediaType(bytes);
        if (mediaType === undefined) {
            await this.reply('不支持的图片格式（仅 png / jpeg / webp / gif 可进会话）。');
            return;
        }
        const limits = attachments.imageLimits;
        if (limits !== undefined && typeof limits.maxImageBytes === 'number' && bytes.length > limits.maxImageBytes) {
            await this.reply(`图片超过大小上限（约 ${Math.max(1, Math.round(limits.maxImageBytes / 1024 / 1024))}MB），无法注入。`);
            return;
        }
        let ref;
        try {
            ref = await attachments.saveImage({
                data: bytes,
                mediaType,
                name: `feishu-image.${imageExtensionOf(mediaType)}`,
            });
        }
        catch (error) {
            const reason = clipLine(String(error instanceof Error ? error.message : error), 200);
            await this.reply(`图片入库失败：${reason === '' ? '未知错误' : reason}`);
            return;
        }
        const block = { type: 'image', attachment: ref };
        const outcome = await this.injectContent([block]);
        if (outcome === 'refused') {
            await this.reply('尚未绑定会话。发 /resume 进入一个会话后再发图。');
            return;
        }
        if (outcome === 'opened') {
            // Same reaction tie-in as a text prompt: the picture opened the turn.
            this.turnOriginMessageId = message.messageId;
        }
        await this.lark.react(message.messageId, EMOJI_SEEN);
    }
    /**
     * Model route for a COLD resume: the target session's own log route first
     * (sessions created before the route fix have none), then the settings'
     * default model. Without it a resumed agent can come back route-less and
     * every message dies with "agent has no provider/model".
     */
    async resolveResumeRoute(sessionId) {
        const persistence = this.ctx.get('sessionPersistence');
        if (persistence !== undefined) {
            try {
                const { events } = await readPersistedSession(persistence, SessionId(sessionId));
                const backfill = backfillRouteFromLog(events);
                if (backfill.provider !== undefined && backfill.model !== undefined) {
                    return { provider: backfill.provider, model: backfill.model };
                }
            }
            catch {
                // unreadable log — fall through to the default model
            }
        }
        const defaultModel = this.ctx.get('agentDefaultModel');
        const fallback = defaultModel?.currentSelection?.();
        if (fallback?.provider !== undefined && fallback?.model !== undefined) {
            return { provider: fallback.provider, model: fallback.model };
        }
        return undefined;
    }
    /** Resolve the bound session to a live agent, resuming it if needed. */
    async ensureBoundAgent() {
        const id = this.binder.getSessionId() ?? this.store.get().boundSessionId;
        if (id === undefined)
            return undefined;
        const live = this.binder.getAgent();
        if (live !== undefined)
            return live;
        try {
            const bound = await this.binder.bind(id, await this.resolveResumeRoute(id));
            await this.store.update({ boundSessionId: id });
            void this.learnPreset(id);
            this.backfillRoute();
            this.maybeOpenCardForRunningAgent();
            return bound.agent;
        }
        catch {
            return undefined;
        }
    }
    // ------------------------------------------------------------ firehose --
    /** Route one live stream frame to the bound-session or child fold. */
    onStreamFrame(agent, frame) {
        if (this.disposed || frame.type !== 'chunk')
            return;
        const sessionId = String(agent.id);
        const boundId = this.binder.getSessionId();
        if (boundId === undefined)
            return;
        if (sessionId === boundId) {
            foldBoundStreamChunk(this.runState, frame.chunk, frame.time ?? 0);
            return;
        }
        // Children: frames only refine tails of rows the firehose already
        // discovered; unknown ids would race the descriptor and are ignored —
        // the settlement (`assistant/message`) builds the tail authoritatively.
        if (this.runState.subagents.has(sessionId)) {
            foldChildStreamChunk(this.runState, sessionId, frame.chunk);
        }
    }
    onSessionEvent(session, event) {
        if (this.disposed)
            return;
        const sessionId = String(session.id);
        // The stored session may have become live only now (the desktop opened it
        // after this plugin started). Finish the attach before the pipeline reads
        // the binding below — while unbound this event is otherwise dropped and the
        // phone stays silent until the operator happens to touch the bot.
        if (this.binder.getSessionId() === undefined && this.store.get().boundSessionId === sessionId) {
            void this.attachStoredBindingIfLive('session became live');
        }
        const boundId = this.binder.getSessionId();
        if (boundId !== undefined && sessionId === boundId) {
            foldBoundEvent(this.runState, event);
            if (event.type === 'turn/start') {
                void this.chain(() => this.openCard());
            }
            else if (event.type === 'assistant/message') {
                void this.chain(() => this.settleRound());
            }
            else if (event.type === 'turn/end') {
                void this.chain(() => this.finalizeTurn());
            }
            return;
        }
        const header = session.header;
        if (boundId !== undefined
            && header?.parentSession !== undefined && String(header.parentSession) === boundId
            && (header.origin === 'subagent' || (header.delegationDepth ?? 0) > 0)) {
            const known = this.runState.subagents.has(sessionId);
            foldChildEvent(this.runState, sessionId, event);
            if (!known)
                this.backfillChild(sessionId);
            return;
        }
        // Every other session in the process is background-push territory (the
        // profile-level firehose delivers them all).
        this.trackBackgroundPush(session, sessionId, event);
    }
    /**
     * Background completion push: fold non-bound ROOT sessions' events into a
     * per-session scratch and, at turn/end, push a compact card when the config
     * mode covers the cause. Bound sessions never double-push (their live round
     * cards already flow); subagent children are skipped (their settlement
     * reaches the parent as a subagent-settled notice, which IS pushed).
     */
    trackBackgroundPush(session, sessionId, event) {
        if (this.config.backgroundPush === 'off')
            return;
        const header = session.header;
        if (header?.parentSession !== undefined)
            return;
        let track = this.pushTracks.get(sessionId);
        if (track === undefined) {
            track = initialPushTrack();
            this.pushTracks.set(sessionId, track);
            // Bound the scratch: drop the oldest id in insertion order.
            if (this.pushTracks.size > 64) {
                const oldest = this.pushTracks.keys().next().value;
                if (oldest !== undefined)
                    this.pushTracks.delete(oldest);
            }
        }
        const cause = foldPushEvent(track, event);
        if (cause === undefined || !shouldPush(this.config.backgroundPush, cause))
            return;
        const chatId = this.store.get().lastChatId;
        this.pushTracks.delete(sessionId);
        if (chatId === undefined)
            return;
        const durationMs = track.turnStartedAt !== undefined && typeof event.time === 'number'
            ? Math.max(0, event.time - track.turnStartedAt)
            : undefined;
        const card = buildPushCard({
            cause: pushCauseLabel(cause),
            reason: track.endReason,
            sessionLabel: sessionId.slice(0, 8),
            lastAssistant: track.lastAssistant,
            durationMs,
        });
        void this.chain(() => this.lark.sendCard(chatId, card)).catch(() => undefined);
    }
    /**
     * Backfill the route facts (provider/model/think level/context window and
     * the cache-hit segment) from the BOUND session's own log. The route events
     * are appended only at session start or on a route change, so a mid-run
     * bind never sees them live — without this the footer shows no model, no
     * think level and a windowless ctx. Runs once per bound session; best-effort.
     */
    backfillRoute() {
        const id = this.binder.getSessionId();
        if (id === undefined || this.routeBackfilledFor === id)
            return;
        // ctx.get (NOT property access): a service not declared in `inject`
        // throws "cannot get property ... without inject" on property access —
        // this bug turned successful binds into failure replies in live use.
        const sessions = this.ctx.get('sessions');
        if (sessions === undefined)
            return;
        try {
            const events = sessions.get(id)?.events;
            if (!Array.isArray(events) || events.length === 0)
                return;
            applyRouteBackfill(this.runState, backfillRouteFromLog(events));
            this.routeBackfilledFor = id;
        }
        catch (error) {
            this.ctx.logger.warn('dsh-feishu: route backfill for %s failed: %o', id, error);
        }
    }
    /**
     * Backfill a newly discovered child row from the child's OWN session log.
     * Discovery can happen long after spawn (mid-turn attach) or with the
     * child's events beating the parent's agent-start — either way the naming
     * events never reach the live firehose, and without this the card shows the
     * bare hash prefix instead of the agent name. Best-effort: no sessions
     * service or an unreadable log just keeps the fallback label.
     */
    backfillChild(childId) {
        // ctx.get (NOT property access): a service not declared in `inject`
        // throws "cannot get property ... without inject" on property access —
        // this bug turned successful binds into failure replies in live use.
        const sessions = this.ctx.get('sessions');
        if (sessions === undefined)
            return;
        try {
            const events = sessions.get(childId)?.events;
            if (!Array.isArray(events) || events.length === 0)
                return;
            applyChildBackfill(this.runState, childId, backfillFromChildLog(events));
        }
        catch (error) {
            this.ctx.logger.warn('dsh-feishu: child backfill for %s failed: %o', childId, error);
        }
    }
    // ---------------------------------------------------------- status card --
    sessionLabel() {
        const id = this.binder.getSessionId();
        return id === undefined ? '—' : id.slice(0, 8);
    }
    /**
     * Preset id of the bound session for the stats footer — sync lookup of the
     * cache populated at bind/create time. undefined = never learned (sessions
     * predating preset tracking, query-less profiles); the footer omits it.
     */
    sessionPreset() {
        const id = this.binder.getSessionId();
        return id === undefined ? undefined : this.presetBySession.get(id);
    }
    /**
     * Learn a session's preset: the operator's explicit /new pick when given,
     * else the host's sessionQuery projection of `agent-preset/selected` (the
     * same record binder.presetOfSession reads for resume rejoins). Best-effort
     * — a missing/failed query leaves the cache untouched, the footer omits
     * the field, and nothing else depends on it.
     */
    async learnPreset(sessionId, picked) {
        if (picked !== undefined) {
            this.presetBySession.set(sessionId, picked);
            return;
        }
        try {
            const query = this.ctx.get('sessionQuery');
            const observation = await query?.observeSession(SessionId(sessionId));
            const preset = observation?.projections?.values?.agentPreset;
            if (typeof preset === 'string' && preset !== '')
                this.presetBySession.set(sessionId, preset);
        }
        catch {
            // Best-effort — footer simply stays without the field.
        }
    }
    /**
     * Round-card quick actions, config-gated: `roundButtons: 'off'` (default)
     * keeps the card inert — no ⛔ 停止 / ▶️ 继续 at all; `/stop` is the stop
     * path either way. Read-only views never get buttons even when enabled.
     */
    roundActions(op) {
        if (this.config.roundButtons !== 'on')
            return undefined;
        if (this.binder.isReadOnlyView())
            return undefined;
        return op === 'stop' ? { stop: true } : { continue: true };
    }
    /** Open the per-turn card (bound session's agent is mid-turn). */
    async openCard() {
        const chatId = this.store.get().lastChatId;
        if (chatId === undefined)
            return; // silent-start rule: nowhere to send yet
        const { card, hash } = buildStatusCard(this.runState, {
            sessionLabel: this.sessionLabel(),
            displayThink: this.store.get().displayThink,
            now: this.now(),
            actions: this.roundActions('stop'),
            preset: this.sessionPreset(),
        });
        const messageId = await this.lark.sendCard(chatId, card);
        if (messageId !== undefined) {
            this.cardMessageId = messageId;
            this.cardHash = hash;
        }
        else {
            // sendCard swallows the API error; without this warn an open failure is
            // invisible (no card, no beat, finalize skips) — exactly how a rejected
            // card JSON went unnoticed in live use.
            this.ctx.logger.warn('dsh-feishu: turn card send failed — no live card this turn');
        }
    }
    /** A bind landed while the agent is already running — open the card late. */
    maybeOpenCardForRunningAgent() {
        if (this.cardMessageId !== undefined)
            return;
        const agent = this.binder.getAgent();
        if (agent === undefined || agent.status !== 'running')
            return;
        // Mid-turn attach: no turn/start was observed. Synthesize the running
        // baseline so the card opens and the beat patches it; per-turn counters
        // count from the attach moment (no history replay by design).
        if (!this.runState.running) {
            this.runState.running = true;
            this.runState.turnStartedAt = this.now();
            this.runState.roundStartedAt = this.now();
        }
        void this.chain(() => this.openCard());
    }
    /** Status beat: patch the open card only when rendered content changed. */
    beat() {
        if (this.cardMessageId === undefined || !this.runState.running)
            return;
        const { card, hash } = buildStatusCard(this.runState, {
            sessionLabel: this.sessionLabel(),
            displayThink: this.store.get().displayThink,
            now: this.now(),
            actions: this.roundActions('stop'),
            preset: this.sessionPreset(),
        });
        if (hash === this.cardHash)
            return;
        this.cardHash = hash;
        void this.chain(() => this.lark.patchCard(this.cardMessageId, card));
    }
    /**
     * Immediate (off-beat) patch of the live round card — the turn-stopping /
     * request-error handlers call this so the phone reflects the lifecycle
     * change without waiting for the 30s beat. Hash-gated like the beat; a
     * change lands only when the rendered content actually differs.
     */
    patchCurrentCard() {
        if (this.cardMessageId === undefined)
            return;
        const { card, hash } = buildStatusCard(this.runState, {
            sessionLabel: this.sessionLabel(),
            displayThink: this.store.get().displayThink,
            now: this.now(),
            actions: this.roundActions('stop'),
            preset: this.sessionPreset(),
        });
        if (hash === this.cardHash)
            return;
        this.cardHash = hash;
        void this.chain(() => this.lark.patchCard(this.cardMessageId, card));
    }
    /**
     * One assistant/message landed = one round settled (the fold already
     * incremented rounds and captured the round's duration/text). Settle the
     * round's card to "Round N · 💬 回复" — a body that fits a single segment
     * embeds into that very card (`💬 Round 回复` section), oversized bodies
     * ship verbatim as their own cards — then open the next round's card. Runs
     * serialized on the card chain.
     */
    async settleRound() {
        if (this.disposed)
            return;
        const chatId = this.store.get().lastChatId;
        const roundText = this.runState.lastRoundText;
        const embed = shouldEmbedRoundText(roundText, this.config.bodySegmentChars);
        if (chatId !== undefined) {
            const { card } = buildStatusCard(this.runState, {
                sessionLabel: this.sessionLabel(),
                displayThink: this.store.get().displayThink,
                now: this.now(),
                settledRoundMs: this.runState.lastRoundDurationMs,
                // The embed rides the SAME card build through the patch and the
                // patch-failed fallback send alike — one build, both paths covered.
                ...(embed ? { settledRoundText: roundText } : {}),
                actions: this.roundActions('stop'),
                preset: this.sessionPreset(),
            });
            // sendCard swallows API errors and resolves undefined on failure — an
            // embedded body rides the settle card, so a card lost in flight would
            // take the answer with it. Track which delivery path actually landed.
            let settleCardLost = false;
            if (this.cardMessageId !== undefined) {
                const ok = await this.lark.patchCard(this.cardMessageId, card);
                if (!ok)
                    settleCardLost = (await this.lark.sendCard(chatId, card)) === undefined;
            }
            else {
                settleCardLost = (await this.lark.sendCard(chatId, card)) === undefined;
            }
            // A body too big for the embed still ships verbatim (code blocks,
            // tables) — the card's activity line is only a clipped preview of it.
            // An embedded body whose settle card was lost falls back to that same
            // verbatim path (replyLong segments internally), restoring the pre-embed
            // delivery guarantee: the round's answer must stay visible even when its
            // card is not.
            if ((!embed || settleCardLost) && roundText !== '') {
                await this.replyLong(roundText);
            }
        }
        this.cardMessageId = undefined;
        this.cardHash = undefined;
        beginRound(this.runState);
        if (chatId !== undefined) {
            await this.openCard();
        }
    }
    /** turn/end: finalize the current card into the turn's end state. */
    async finalizeTurn() {
        const chatId = this.store.get().lastChatId;
        if (chatId === undefined) {
            this.cardMessageId = undefined;
            return;
        }
        const { card } = buildStatusCard(this.runState, {
            sessionLabel: this.sessionLabel(),
            displayThink: this.store.get().displayThink,
            now: this.now(),
            actions: this.roundActions('continue'),
            preset: this.sessionPreset(),
        });
        if (this.cardMessageId !== undefined) {
            const ok = await this.lark.patchCard(this.cardMessageId, card);
            if (!ok) {
                // Patch failed (card too old / deleted) — the summary still matters:
                // fall back to sending the finalized card as a fresh message.
                await this.lark.sendCard(chatId, card);
            }
        }
        else {
            // No live card (turn opened before binding, or the open send failed) —
            // the finalized summary still ships as a fresh message instead of
            // vanishing entirely. Round bodies already went out per round.
            await this.lark.sendCard(chatId, card);
        }
        this.cardMessageId = undefined;
        this.cardHash = undefined;
        if (this.turnOriginMessageId !== undefined) {
            const origin = this.turnOriginMessageId;
            this.turnOriginMessageId = undefined;
            await this.lark.react(origin, this.runState.turnEndReason === 'error' ? 'ThumbsDown' : EMOJI_DONE);
        }
    }
    /** Patch the open card into a detached state and forget it (/new). */
    async closeCardAsDetached() {
        const messageId = this.cardMessageId;
        this.cardMessageId = undefined;
        this.cardHash = undefined;
        if (messageId === undefined)
            return;
        const card = {
            schema: '2.0',
            config: { width_mode: 'fill' },
            header: {
                title: { tag: 'plain_text', content: `dsh · ${this.sessionLabel()} · 已解绑` },
                template: 'grey',
            },
            body: { elements: [{ tag: 'markdown', content: '⏏️ 会话已解绑（/resume 可重新进入）' }] },
        };
        await this.lark.patchCard(messageId, card);
    }
    /** Clear the run view (new binding / detach) — no history replay. */
    resetRunView() {
        const fresh = initialRunState(this.config.toolDetail);
        Object.assign(this.runState, fresh);
        this.runState.subagents = fresh.subagents;
        this.runState.runSeqToChild = fresh.runSeqToChild;
        this.cardMessageId = undefined;
        this.cardHash = undefined;
        this.resumeCardMessageId = undefined;
        this.modelFlow = undefined;
        this.turnOriginMessageId = undefined;
        this.routeBackfilledFor = undefined;
        // Pending selection cards die with the old view — the new binding must
        // not inherit submits meant for it.
        this.selectors.cancelAll('run view reset');
    }
    // ------------------------------------------------------------- /model --
    /** The llm service surface the model cards need (structural). */
    llm() {
        return this.ctx.get('llm');
    }
    /**
     * Enrich a provider's model list with each model's context window, resolved
     * in bounded-parallel and fail-open (a resolution failure leaves the model
     * without a window rather than failing the picker). The catalog entries from
     * `listModels` carry no context — only `resolveModelInfo` knows it.
     */
    async enrichModelsWithContext(llm, provider, models) {
        if (typeof llm.resolveModelInfo !== 'function')
            return models;
        const CONCURRENCY = 6;
        const out = new Array(models.length);
        let cursor = 0;
        const worker = async () => {
            while (cursor < models.length) {
                const index = cursor;
                cursor += 1;
                const model = models[index];
                try {
                    const info = await llm.resolveModelInfo(provider, model.id);
                    const window = info.context?.contextWindow;
                    out[index] = typeof window === 'number' && Number.isFinite(window) && window > 0
                        ? { ...model, contextWindow: window }
                        : model;
                }
                catch {
                    out[index] = model;
                }
            }
        };
        await Promise.all(Array.from({ length: Math.min(CONCURRENCY, models.length) }, worker));
        return out;
    }
    /**
     * /model step 1: list the registered providers (grouped classification —
     * the next step lists the chosen provider's models).
     */
    async handleModel() {
        const chatId = this.store.get().lastChatId;
        const llm = this.llm();
        if (chatId === undefined || llm === undefined || typeof llm.listProviders !== 'function') {
            await this.reply('当前 profile 没有 llm 服务，无法列出模型。');
            return;
        }
        const providers = [...llm.listProviders()].sort((a, b) => a.name.localeCompare(b.name));
        if (providers.length === 0) {
            await this.reply('没有已注册的 provider。');
            return;
        }
        const flowId = randomUUID();
        this.modelFlow = { id: flowId, provider: undefined, providerCardMessageId: undefined, cardMessageId: undefined };
        const current = this.runState.provider !== undefined && this.runState.model !== undefined
            ? { provider: this.runState.provider, model: this.runState.model }
            : undefined;
        const messageId = await this.lark.sendCard(chatId, buildModelProviderCard(providers, flowId, current));
        if (messageId !== undefined)
            this.modelFlow.providerCardMessageId = messageId;
    }
    /** /model step 2: list the chosen provider's models. */
    async handleModelProviderPicked(parsed) {
        if (this.modelFlow === undefined || this.modelFlow.id !== parsed.flowId)
            return;
        const llm = this.llm();
        if (llm === undefined || typeof llm.listModels !== 'function')
            return;
        let models;
        try {
            models = await llm.listModels(parsed.provider);
        }
        catch (error) {
            await this.reply(`列出模型失败：${clipLine(String(error instanceof Error ? error.message : error), 200)}`);
            return;
        }
        if (models.length === 0) {
            await this.reply(`provider ${parsed.provider} 没有可用模型。`);
            return;
        }
        // Context windows come from resolveModelInfo, not the catalog — enrich
        // best-effort so the picker shows `· 128k ctx` per model when known.
        let enriched = models;
        try {
            enriched = await this.enrichModelsWithContext(llm, parsed.provider, models);
        }
        catch {
            // Enrichment is cosmetic — a failure degrades to the plain catalog.
        }
        this.modelFlow.provider = parsed.provider;
        const chatId = this.store.get().lastChatId;
        if (chatId === undefined)
            return;
        const messageId = await this.lark.sendCard(chatId, buildModelPickCard(parsed.provider, enriched, parsed.flowId));
        if (this.modelFlow === undefined)
            return;
        // Grey out the provider card — the flow moved on; a stale submit there
        // would otherwise be a silent no-op.
        if (this.modelFlow.providerCardMessageId !== undefined) {
            const providerCardId = this.modelFlow.providerCardMessageId;
            void this.chain(() => this.lark.patchCard(providerCardId, buildModelProviderSettledCard(parsed.provider)));
            this.modelFlow.providerCardMessageId = undefined;
        }
        if (messageId !== undefined)
            this.modelFlow.cardMessageId = messageId;
    }
    /**
     * Shared model-selection apply core — /model submits AND the interactive
     * adapters (/think, /profile-switch) land here so the live-switch and
     * phone-default branches cannot drift apart. Live-switches bot-created
     * sessions through their agent-owned selection surface (an absent effort
     * follows adapter defaults without inheriting a previous one —
     * Model.select's contract, same clear semantics the old mutable ref had);
     * otherwise remembers the pick as the phone default (used by /new,
     * honored on the next live bind).
     */
    async applyModelSelection(selection) {
        const bound = this.binder.getSessionId();
        const surface = bound === undefined ? undefined : this.selectionRefs.get(bound);
        if (surface !== undefined) {
            surface.select({
                provider: selection.provider,
                model: selection.model,
                ...(selection.reasoningEffort === undefined
                    ? {}
                    : { reasoningEffort: selection.reasoningEffort }),
            });
            return 'live';
        }
        await this.store.update({
            phoneModel: selection.reasoningEffort === undefined
                ? { provider: selection.provider, model: selection.model }
                : { provider: selection.provider, model: selection.model, reasoningEffort: selection.reasoningEffort },
        });
        return 'phone-default';
    }
    /**
     * Best-effort current model selection of the BOUND session — the data
     * source for the interactive /think adapter. Chain (mirrors the /model
     * and cold-resume routes): the bot-owned selection ref, the run view
     * (live route folds + the bind-time log backfill), the persisted log
     * itself, then the settings' default model. Undefined = nothing known.
     */
    async currentModelSelection() {
        const bound = this.binder.getSessionId() ?? this.store.get().boundSessionId;
        if (bound !== undefined) {
            const refSelection = this.selectionRefs.get(bound)?.current();
            if (refSelection?.provider !== undefined && refSelection.model !== undefined) {
                return {
                    provider: refSelection.provider,
                    model: refSelection.model,
                    ...(refSelection.reasoningEffort === undefined ? {} : { reasoningEffort: refSelection.reasoningEffort }),
                };
            }
        }
        if (this.runState.provider !== undefined && this.runState.model !== undefined) {
            return {
                provider: this.runState.provider,
                model: this.runState.model,
                ...(this.runState.reasoningEffort === undefined ? {} : { reasoningEffort: this.runState.reasoningEffort }),
            };
        }
        if (bound !== undefined) {
            const persistence = this.ctx.get('sessionPersistence');
            if (persistence !== undefined) {
                try {
                    const { events } = await readPersistedSession(persistence, SessionId(bound));
                    const backfill = backfillRouteFromLog(events);
                    if (backfill.provider !== undefined && backfill.model !== undefined) {
                        return {
                            provider: backfill.provider,
                            model: backfill.model,
                            ...(backfill.reasoningEffort === undefined ? {} : { reasoningEffort: backfill.reasoningEffort }),
                        };
                    }
                }
                catch {
                    // unreadable log — fall through to the default model
                }
            }
            const defaultModel = this.ctx.get('agentDefaultModel');
            const fallback = defaultModel?.currentSelection?.();
            if (fallback?.provider !== undefined && fallback?.model !== undefined) {
                return { provider: fallback.provider, model: fallback.model };
            }
        }
        return undefined;
    }
    /**
     * /model submit: live-switch bot-created sessions through their selection
     * ref; otherwise remember the pick as the phone default (used by /new)
     * and point desktop-driven sessions at the desktop switcher.
     */
    async handleModelSubmitted(parsed) {
        const flow = this.modelFlow;
        if (flow === undefined || flow.id !== parsed.flowId || flow.provider === undefined)
            return;
        this.modelFlow = undefined;
        const selection = { provider: flow.provider, model: parsed.model };
        const target = await this.applyModelSelection(selection);
        const bound = this.binder.getSessionId();
        const chatId = this.store.get().lastChatId;
        if (chatId !== undefined) {
            const note = target === 'live'
                ? undefined
                : bound === undefined
                    ? '已存为手机默认模型（/new 的新会话将使用它）。'
                    : '已存为手机默认模型；当前会话由桌面驱动，请在电脑端 /model 切换。';
            const cardId = flow.cardMessageId;
            if (cardId !== undefined) {
                void this.chain(() => this.lark.patchCard(cardId, buildModelSettledCard(selection.provider, selection.model, note)));
            }
            else {
                await this.reply(`✅ ${selection.provider} / ${selection.model}${note === undefined ? '' : '\n' + note}`);
            }
        }
    }
    // ---------------------------------------------------------- ask surface --
    /**
     * Register the phone as an ask-user surface. With dsh-ask-router present
     * this registers as one surface among several (first answer wins across
     * surfaces). Without it: a claim-scoped 'user-questions/request' cordis
     * waterfall answerer — answer by returning, delegate unclaimed asks via
     * next(). (alpha.3 removed the rc-era registerProvider slot along with its
     * DUPLICATE_PROVIDER yield protocol; the waterfall is the host's single
     * dispatch.)
     */
    registerAskSurface() {
        const ask = (request) => this.askViaCard(request);
        const router = this.ctx.get('askSurfaces');
        const race = this.config.askRace === true;
        // askRouterTakeover is an escape hatch for an UNPATCHED router: only with
        // race on, skip router.register and race ourselves. Never both — the
        // router would send a second card (design doc §4).
        if (router !== undefined && typeof router.register === 'function'
            && !(race && this.config.askRouterTakeover === true)) {
            const dispose = router.register({
                name: 'feishu',
                claim: request => this.claimsAskSession(request),
                ask,
                settled: (request, by) => this.dismissAsk(request, by),
            });
            this.cleanupFns.push(dispose);
            return;
        }
        // Standalone path: answerers compose on the Agent-scoped
        // 'user-questions/request' cordis waterfall. The event is not part of the
        // dsh-user-questions type surface this plugin imports, hence the
        // structural cast. `prepend` puts us ahead of the host client bridge
        // answerer that otherwise claims-and-consumes GUI-opened sessions (F2/F5);
        // with askRace off we register exactly as before (no options argument).
        const registerWaterfall = this.ctx.on;
        if (race) {
            this.cleanupFns.push(registerWaterfall('user-questions/request', (request, next) => (this.raceAsk(request, next)), { prepend: true }));
            return;
        }
        this.cleanupFns.push(registerWaterfall('user-questions/request', (request, next) => (this.claimsAskSession(request) ? ask(request) : next())));
    }
    /**
     * Bound-session race (design doc §3.2). Unclaimed requests still delegate
     * verbatim via next() (C4). For claimed ones we fork next() and the card in
     * the same tick and let the arbiter pick the first settle.
     */
    raceAsk(request, next) {
        if (!this.claimsAskSession(request))
            return next();
        // next() starts the downstream chain synchronously; a synchronous throw
        // becomes a rejection via the Promise executor (§3.4.3).
        const downstream = new Promise(resolve => resolve(next()));
        let entry;
        let downstreamWon = false;
        const onDownstreamWin = () => {
            downstreamWon = true;
            if (entry !== undefined)
                this.dismissAskEntry(entry, 'GUI');
        };
        const card = Promise.resolve().then(() => this.askViaCard(request, created => {
            entry = created;
            created.downstream = downstream;
            // Guard the narrow window where downstream won before the card was
            // created (the arbiter settle gate also covers the normal ordering).
            if (downstreamWon)
                this.dismissAskEntry(created, 'GUI');
        }));
        return raceSurfaces(card, downstream, {
            signal: request.signal,
            onDownstreamWin,
            cardDeathCodes: ['NO_CHAT', 'CARD_SEND_FAILED'],
        });
    }
    /** Whether the bound session is the one asking (claim routing). The read
     * is structural on purpose — ask requests and approval requests share the
     * `agent.session.id` identity but nothing else. */
    claimsAskSession(request) {
        const bound = this.binder.getSessionId();
        if (bound === undefined)
            return false;
        const asking = request.agent?.session?.id;
        return asking === undefined ? true : String(asking) === bound;
    }
    /**
     * Send the interactive ask card and resolve when the operator submits
     * (or reject when the owning turn aborts). The card stays submittable
     * until answered or aborted — no TTL: expiring would fail the agent's
     * tool call just because the phone sat in a pocket.
     */
    askViaCard(request, onEntry) {
        return new Promise((resolve, reject) => {
            const chatId = this.store.get().lastChatId;
            if (chatId === undefined) {
                reject(new UserQuestionError('ask_user_question has no operator chat on the phone', 'NO_CHAT'));
                return;
            }
            const questionId = randomUUID();
            const entry = {
                questionId,
                questions: [...request.questions],
                messageId: undefined,
                resolve,
                reject,
                settled: false,
            };
            this.pendingAsks.set(questionId, entry);
            // Race mode uses the entry handle to dismiss the card when downstream
            // wins (R-B); legacy callers omit it.
            onEntry?.(entry);
            this.askRequestIds.set(request, questionId);
            request.signal?.addEventListener('abort', () => {
                if (!this.pendingAsks.delete(questionId))
                    return;
                this.patchAskCard(entry, buildAskDismissedCard(entry.questions, 'cancelled', ''));
                entry.reject(new UserQuestionError('ask_user_question was aborted before the user answered', 'ASK_ABORTED'));
            }, { once: true });
            void this.chain(async () => {
                const messageId = await this.lark.sendCard(chatId, buildAskCard(entry.questions, questionId));
                if (!this.pendingAsks.has(questionId)) {
                    // Aborted while the send was in flight — dismiss the stray card.
                    if (messageId !== undefined)
                        await this.lark.patchCard(messageId, buildAskDismissedCard(entry.questions, 'cancelled', ''));
                    return;
                }
                if (messageId === undefined) {
                    this.pendingAsks.delete(questionId);
                    entry.reject(new UserQuestionError('the ask card could not be delivered', 'CARD_SEND_FAILED'));
                    return;
                }
                entry.messageId = messageId;
            });
        });
    }
    /** Router notification: another surface answered — settle and dismiss. */
    dismissAsk(request, by) {
        const questionId = this.askRequestIds.get(request);
        if (questionId === undefined)
            return;
        const entry = this.pendingAsks.get(questionId);
        if (entry !== undefined)
            this.dismissAskEntry(entry, by);
    }
    /** Entry-handle form — shared by router settled() and the race's R-B. */
    dismissAskEntry(entry, by) {
        if (entry.settled || !this.pendingAsks.delete(entry.questionId))
            return;
        entry.settled = true;
        this.patchAskCard(entry, buildAskDismissedCard(entry.questions, 'elsewhere', by));
        entry.reject(new UserQuestionError(`answered on ${by} before the phone submitted`, 'ANSWERED_ELSEWHERE'));
    }
    /** Best-effort terminal patch of an ask card. */
    patchAskCard(entry, card) {
        if (entry.messageId === undefined)
            return;
        void this.chain(() => this.lark.patchCard(entry.messageId, card));
    }
    // ------------------------------------------------------- approval surface --
    /**
     * Register the phone as an approval answerer on the host's
     * 'approval/request' cordis waterfall — the same dispatch shape as the ask
     * waterfall (dsh-acp is the host's own reference answerer; the TUI plugin
     * registers none, so the phone is the sole interactive approver). Claiming
     * means the requesting session is the bound one and a delivery chat exists;
     * anything else delegates via next(), which the host treats as
     * 'unavailable' (fail-closed) when no other answerer takes it.
     */
    registerApprovalSurface() {
        const registerWaterfall = this.ctx.on;
        if (this.config.askRace === true) {
            // Same fix as ask: head registration beats the bridge's claim-and-consume
            // answerer on GUI-opened sessions (design doc §12).
            this.cleanupFns.push(registerWaterfall('approval/request', (request, next) => (this.raceApproval(request, next)), { prepend: true }));
            return;
        }
        this.cleanupFns.push(registerWaterfall('approval/request', async (request, next) => {
            const chatId = this.store.get().lastChatId;
            if (chatId === undefined || !this.claimsAskSession(request))
                return next();
            return this.approvalViaCard(chatId, request);
        }));
    }
    /**
     * Approval race (design doc §3.2, mapped onto the selector-FW card path).
     * Unclaimed requests delegate via next() verbatim (C4). Claimed ones fork
     * next() and the phone card in the same tick.
     *
     * Approval has no typed error vocabulary: the card settles with an outcome
     * ('allowed-once' / 'rejected' / 'cancelled' / 'unavailable') rather than a
     * UserQuestionError. Mapping to R-A..R-F:
     * - R-A card outcome wins; R-B downstream wins → dismiss the selector flow;
     * - R-D/R-E a dead card (send failure / cancelAll via dispose or rebind),
     *   with signal NOT aborted, is swallowed while downstream is pending;
     * - R-C a request signal abort settles as 'cancelled' (approval's terminal
     *   abort answer, the analogue of ask's ASK_ABORTED);
     * - R-F a dead card followed by a downstream outcome returns downstream.
     * The listener never rejects (fail-closed 'unavailable'), as in legacy.
     */
    raceApproval(request, next) {
        const chatId = this.store.get().lastChatId;
        if (chatId === undefined || !this.claimsAskSession(request))
            return next();
        const downstream = new Promise(resolve => resolve(next()));
        let dismiss;
        let downstreamWon = false;
        const onDownstreamWin = () => {
            downstreamWon = true;
            dismiss?.();
        };
        const card = Promise.resolve().then(async () => {
            const result = await this.approvalViaCardTracked(chatId, request, handle => {
                dismiss = handle;
                if (downstreamWon)
                    handle();
            });
            if (result.cardDead) {
                throw new UserQuestionError('the approval card could not be delivered', 'CARD_SEND_FAILED');
            }
            return result.outcome;
        });
        return raceSurfaces(card, downstream, {
            signal: request.signal,
            onDownstreamWin,
            cardDeathCodes: ['CARD_SEND_FAILED'],
        }).catch(() => (request.signal?.aborted === true ? 'cancelled' : 'unavailable'));
    }
    /** Shared card spec so legacy and race paths render byte-identical cards. */
    buildApprovalSpec(request) {
        const detail = request.reason === undefined || request.reason === ''
            ? ''
            : `：${clipLine(request.reason, 200)}`;
        return {
            title: '🔐 权限审批',
            description: `工具 \`${request.toolName}\`${detail}`,
            mode: 'buttons',
            // 拒绝 = 拒绝一次工具执行，误触成本高 — 取消（拒绝）按钮要求二次确认。
            confirmCancel: true,
            ...(request.signal !== undefined ? { signal: request.signal } : {}),
            options: [
                { value: 'allow', label: '✅ 允许一次' },
                { value: 'deny', label: '❌ 拒绝' },
            ],
        };
    }
    /**
     * Send the approval card and resolve with the operator's decision. The
     * request's own abort signal cancels the card mid-wait (turn aborted →
     * 'cancelled'); the selector's standard 10-minute TTL bounds an ignored
     * card, whose expiry fails closed as 'unavailable' — never an implicit
     * allow.
     */
    async approvalViaCard(chatId, request) {
        try {
            const outcome = await this.presentSelection(chatId, this.buildApprovalSpec(request));
            if (outcome.status === 'picked' && outcome.value === 'allow')
                return 'allowed-once';
            if (outcome.status === 'picked')
                return 'rejected';
            if (outcome.status === 'cancelled')
                return 'cancelled';
            return 'unavailable'; // expired — fail closed, never an implicit allow
        }
        catch {
            // The card never went out (send rejected) — a hung turn would be worse
            // than a denied escalation; the host's own audit logs record it.
            return 'unavailable';
        }
    }
    /** Race-mode card path: same card, plus a dismiss handle and card-death flag. */
    async approvalViaCardTracked(chatId, request, onPending) {
        try {
            const tracked = this.selectors.presentWithDismiss(chatId, this.buildApprovalSpec(request));
            onPending(tracked.dismiss);
            const outcome = await tracked.outcome;
            // dispose()/rebind cancelAll() ends our card without an abort of the
            // request — R-E: treat as card death, let downstream decide.
            const cardDead = tracked.cancelledByManager() && request.signal?.aborted !== true;
            if (outcome.status === 'picked' && outcome.value === 'allow')
                return { outcome: 'allowed-once', cardDead };
            if (outcome.status === 'picked')
                return { outcome: 'rejected', cardDead };
            if (outcome.status === 'cancelled')
                return { outcome: 'cancelled', cardDead };
            return { outcome: 'unavailable', cardDead };
        }
        catch {
            return { outcome: 'unavailable', cardDead: true };
        }
    }
    /**
     * card.action.trigger entry (ask-card submits, selector FW submits).
     * Unknown actions and foreign cards are ignored; only allowlisted
     * operators may answer.
     */
    onCardAction(data) {
        // Resume / model callbacks gate on the operator allowlist too — same
        // contract as the ask and selector branches below: non-operators (and
        // payloads without an operator) are silent no-ops, never errors.
        const operator = cardOperatorOf(data);
        // Pairing-card taps run BEFORE the operator gate: the tapper is by
        // definition not on the allowlist yet — claiming is the whole point.
        // The event's own open_id (the tapper) becomes the claimed admin.
        if (parsePairingAction(data) !== undefined) {
            if (operator === undefined || operator === '')
                return;
            void this.chain(() => this.handlePairingClaim(operator, pairingActionContextOf(data)));
            return;
        }
        const resume = parseResumeAction(data);
        if (resume !== undefined) {
            if (!this.mayOperate(operator))
                return;
            void this.chain(() => this.handleResumeAction(resume));
            return;
        }
        const modelProvider = parseModelProviderAction(data);
        if (modelProvider !== undefined) {
            if (!this.mayOperate(operator))
                return;
            void this.chain(() => this.handleModelProviderPicked(modelProvider));
            return;
        }
        const modelSubmit = parseModelSubmitAction(data);
        if (modelSubmit !== undefined) {
            if (!this.mayOperate(operator))
                return;
            void this.chain(() => this.handleModelSubmitted(modelSubmit));
            return;
        }
        // /new config card: submit mints the session (handleNewOutcome), cancel
        // patches the grey card — both settle the awaiting present() promise.
        const newSession = parseNewSessionAction(data);
        if (newSession !== undefined) {
            if (!this.mayOperate(operator))
                return;
            this.newFlow.handleAction(newSession);
            return;
        }
        // Round-card quick actions (⛔ 停止 / ▶️ 继续) — same operator gate as
        // every interactive surface; taps on stale cards degrade to the /stop
        // path's own "no running turn" reply.
        const roundOp = parseRoundCardAction(data);
        if (roundOp !== undefined) {
            if (!this.mayOperate(operator))
                return;
            void this.handleRoundAction(roundOp).catch(() => undefined);
            return;
        }
        const parsed = parseAskAction(data);
        if (parsed === undefined) {
            // Selector FW submits ride LAST in the parser chain — the marker is
            // mutually exclusive with every parser above (ask included), so this
            // branch is only reachable for payloads none of them claimed.
            const selector = parseSelectorAction(data);
            if (selector === undefined)
                return;
            this.selectors.handleAction(selector, operator);
            return;
        }
        const entry = this.pendingAsks.get(parsed.questionId);
        if (entry === undefined)
            return;
        if (!this.mayOperate(operator))
            return;
        const result = parseAskFormValue(entry.questions, parsed.formValue);
        if (result.kind === 'missing') {
            void this.reply(`还有未回答的问题：${result.missing.join('、')}`);
            return;
        }
        this.pendingAsks.delete(parsed.questionId);
        void this.chain(async () => {
            if (entry.messageId !== undefined) {
                await this.lark.patchCard(entry.messageId, buildAskAnsweredCard(entry.questions, result.answers));
            }
            entry.resolve({ answers: result.answers });
        });
    }
    // ---------------------------------------------------- selector framework --
    /**
     * Present a generic selection card in a chat and resolve with the
     * operator's outcome (picked / cancelled / expired). Submits arrive via
     * onCardAction → SelectorManager, and resetRunView cancels flows pending
     * on a rebind.
     *
     * INVARIANT: never call from inside a card-chain task (a chain(() => …)
     * callback) — sendCard enqueues a NEW task on that same chain, so awaiting
     * the outcome from within the chain dead-locks. Callers must run at the
     * top level (command dispatch) or on their own async context.
     */
    presentSelection(chatId, spec) {
        return this.selectors.present(chatId, spec);
    }
    // -------------------------------------------------- interactive commands --
    /**
     * Run one interactive command adapter (selector-FW consumer). The adapters
     * own their degraded replies; this wrapper only contains an unexpected
     * throw (e.g. a rejected selection card) so the dispatch loop survives.
     */
    async interactiveCommand(run) {
        try {
            await run(this.host);
        }
        catch (error) {
            this.ctx.logger.warn('dsh-feishu: interactive command failed: %o', error);
            await this.reply('交互选择失败，请稍后再试。');
        }
    }
    // --------------------------------------------------------------- /status --
    /** Effective bound id: live binding first, then the stored (not-yet-resumed) one. */
    boundId() {
        return this.binder.getSessionId() ?? this.store.get().boundSessionId;
    }
    statusText() {
        const id = this.binder.getSessionId() ?? this.store.get().boundSessionId;
        if (id === undefined) {
            return ['🧷 未绑定会话。发 /resume 查看可进入的会话。', '', helpText(false)].join('\n');
        }
        const agent = this.binder.getAgent();
        const state = this.runState;
        const lines = [`🧷 绑定：${id.slice(0, 8)}（${agent === undefined ? '未激活' : agent.status === 'running' ? '运行中' : '空闲'}）`];
        if (state.running || state.turnEndedAt !== undefined) {
            const parts = [`rounds ${state.rounds}`];
            if (state.toolsDone > 0 || state.toolsFailed > 0)
                parts.push(`tools ✔${state.toolsDone} ✘${state.toolsFailed}`);
            if (state.retries > 0)
                parts.push(`↻${state.retries}`);
            const live = subagentRows(state).filter(row => row.outcome === undefined).length;
            if (live > 0)
                parts.push(`🧵 ×${live}`);
            lines.push(`▶ 本轮：${parts.join(' · ')}`);
            if (state.lastAssistantLine !== undefined)
                lines.push(`最后输出：${clipLine(state.lastAssistantLine, 80)}`);
        }
        lines.push(`🖥 think 尾行：${this.store.get().displayThink ? 'on' : 'off'}（/display think on|off）`);
        return lines.join('\n');
    }
}
//# sourceMappingURL=bot.js.map