/**
 * `feishu_send` — the agent-facing tool that delivers local files to the
 * calling session's Feishu mirror group.
 *
 * Assistant output carries no attachment blocks (a generated image is a file on
 * disk the reply links to), so delivery has to be an explicit call: the model
 * names the files, the tool routes them to the group that mirrors its session.
 * Images post as image messages; everything else as downloadable attachments.
 */
import { MAX_FILES_PER_SEND, planSend, sendPlanned } from './send-files.js';
export const SEND_TOOL_NAME = 'feishu_send';
const OUTPUT = {
    schema: { type: 'object', additionalProperties: true },
    render: (_args, value) => [
        { type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) },
    ],
};
/**
 * Register the tool against `ctx.tools` (absent on minimal profiles — then this
 * only warns and returns a no-op disposer). `mirror.chatIdOf(sessionId)` is the
 * session → group lookup; `lark` is the armed client.
 */
export function registerSendTool(ctx, { mirror, lark, logger }) {
    const tools = typeof ctx.get === 'function' ? ctx.get('tools') : undefined;
    if (tools === undefined || typeof tools.register !== 'function') {
        (logger ?? console).warn?.('dsh-feishu: tools service unavailable — feishu_send not registered');
        return () => { };
    }
    return tools.register({
        name: SEND_TOOL_NAME,
        description: 'Send local files to the Feishu mirror group of the current session, so people in that group can open them directly. ' +
            'Images (jpg, png, gif, webp, bmp) are posted as pictures; any other file (md, html, pdf, zip, ...) as a downloadable attachment. ' +
            'Paths are relative to the session working directory unless absolute. Use it whenever a reply produces a file or image the group should see.',
        parameters: {
            type: 'object',
            additionalProperties: false,
            properties: {
                paths: {
                    type: 'array',
                    items: { type: 'string' },
                    minItems: 1,
                    maxItems: MAX_FILES_PER_SEND,
                    description: `Files to send, up to ${MAX_FILES_PER_SEND} per call`,
                },
            },
            required: ['paths'],
        },
        output: OUTPUT,
        async execute(args, exec) {
            const sessionId = exec?.agent?.session?.id;
            const chatId = typeof sessionId === 'string' ? mirror?.chatIdOf(sessionId) : undefined;
            if (typeof chatId !== 'string' || chatId === '') {
                return { ok: false, reason: 'no-mirror-group', detail: 'this session has no Feishu mirror group' };
            }
            const cwd = exec?.agent?.session?.header?.cwd;
            const plan = await planSend({ cwd, paths: Array.isArray(args?.paths) ? args.paths : [] });
            const result = await sendPlanned(lark, chatId, plan.items);
            const ok = result.failed.length === 0 && plan.rejected.length === 0 && result.sent.length > 0;
            return { ok, sent: result.sent, failed: result.failed, rejected: plan.rejected };
        },
    });
}
