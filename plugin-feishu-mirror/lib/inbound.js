/**
 * Inbound Feishu event parsing — pure translation of the
 * `im.message.receive_v1` payload into the one shape the bot reasons about.
 * Kept dependency-free (structurally typed against the SDK's payload) so the
 * parsing table is unit-testable without a Lark connection.
 */
import { basename } from 'node:path';
/** The open_id of one SDK mention entry; undefined for malformed entries. */
function mentionOpenIdOf(entry) {
    if (entry === null || typeof entry !== 'object')
        return undefined;
    const id = entry.id;
    if (typeof id === 'string')
        return id === '' ? undefined : id;
    const openId = id?.open_id;
    return typeof openId === 'string' && openId !== '' ? openId : undefined;
}
/** Placeholder text (@_user_N style) the sender's text carries per mention. */
function mentionKeyOf(entry) {
    if (entry === null || typeof entry !== 'object')
        return undefined;
    const key = entry.key;
    return typeof key === 'string' && key !== '' ? key : undefined;
}
/**
 * Rich-text (`post`) content. A screenshot pasted into the composer — with or
 * without a caption — arrives this way instead of as an `image` message. The
 * body is either `{"title","content":[[…]]}` or wrapped per client locale
 * (`{"zh_cn":{"title","content":[[…]]}}`); every line is a list of elements
 * (`text`, `a`, `at`, `img`, …). Returns the concatenated text and every inline
 * image key, both in reading order.
 */
export function parseRichText(content) {
    const out = { title: '', text: '', imageKeys: [] };
    let parsed;
    try {
        parsed = JSON.parse(content);
    }
    catch {
        return out;
    }
    if (parsed === null || typeof parsed !== 'object')
        return out;
    let block = Array.isArray(parsed.content) ? parsed : undefined;
    if (block === undefined) {
        block = Object.values(parsed).find((value) => value !== null && typeof value === 'object' && Array.isArray(value.content));
    }
    if (block === undefined)
        return out;
    out.title = typeof block.title === 'string' ? block.title.trim() : '';
    const lines = [];
    for (const line of block.content) {
        if (!Array.isArray(line))
            continue;
        const parts = [];
        for (const element of line) {
            if (element === null || typeof element !== 'object')
                continue;
            if (element.tag === 'img') {
                const key = element.image_key;
                if (typeof key === 'string' && key !== '')
                    out.imageKeys.push(key);
            }
            else if (typeof element.text === 'string') {
                parts.push(element.text);
            }
        }
        if (parts.length > 0)
            lines.push(parts.join(''));
    }
    out.text = lines.join('\n').trim();
    return out;
}
/**
 * Parse one receive event. Returns undefined when the payload is structurally
 * unusable (no sender/chat/message id) — the caller drops it silently.
 *
 * Group text carries the @bot placeholder inline (`@_user_1 任务…`); every
 * mention placeholder is stripped from the text so the remaining body is the
 * actual dispatch/command. Group messages also may carry NO text at all
 * (a bare @) — text degrades to '' and the caller ignores it.
 */
export function parseReceiveEvent(payload) {
    if (payload === null || typeof payload !== 'object')
        return undefined;
    const data = payload;
    const openId = data.sender?.sender_id?.open_id;
    const message = data.message;
    const chatId = message?.chat_id;
    const messageId = message?.message_id;
    if (openId === undefined || openId === '' || chatId === undefined || chatId === '' || messageId === undefined || messageId === '') {
        return undefined;
    }
    let messageType = message?.message_type ?? '';
    const mentionEntries = message?.mentions ?? [];
    const mentions = [];
    for (const entry of mentionEntries) {
        const id = mentionOpenIdOf(entry);
        if (id !== undefined)
            mentions.push({ openId: id });
    }
    let text;
    let imageKey;
    let imageKeys;
    let fileKey;
    let fileName;
    if (messageType === 'text') {
        // Text message content is a JSON envelope: {"text":"..."} — degrade to
        // raw string when the envelope is not JSON (defensive; SDK sends JSON).
        const raw = message?.content ?? '';
        let parsedText = raw;
        try {
            const parsed = JSON.parse(raw);
            if (typeof parsed === 'object' && parsed !== null) {
                const value = parsed.text;
                parsedText = typeof value === 'string' ? value : raw;
            }
        }
        catch {
            // keep raw
        }
        // Strip every mention placeholder so group dispatches read naturally;
        // p2p text has no placeholders, so the pass is a no-op there.
        for (const entry of mentionEntries) {
            const key = mentionKeyOf(entry);
            if (key !== undefined)
                parsedText = parsedText.split(key).join(' ');
        }
        text = parsedText.trim();
    }
    else if (messageType === 'image') {
        // Image content is a JSON envelope: {"image_key":"..."}.
        try {
            const parsed = JSON.parse(message?.content ?? '');
            const key = parsed.image_key;
            if (typeof key === 'string' && key !== '')
                imageKey = key;
        }
        catch {
            // no usable key — the caller treats it as an unsupported message
        }
    }
    else if (messageType === 'file') {
        // File content: {"file_key":"…","file_name":"…"} — the name is what the
        // sender sees; it becomes the on-disk name, so strip anything path-like.
        try {
            const parsed = JSON.parse(message?.content ?? '');
            const key = parsed.file_key;
            if (typeof key === 'string' && key !== '')
                fileKey = key;
            const name = parsed.file_name;
            if (typeof name === 'string' && name !== '')
                fileName = basename(name).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '').trim() || undefined;
        }
        catch {
            // no usable key — the caller treats it as an unsupported message
        }
    }
    else if (messageType === 'post') {
        // Rich text: a pasted screenshot with a caption arrives here rather
        // than as an `image` message. Inline images turn it into an image
        // message (every key is fetched, the first drives the checks) with the
        // text as the caption; a text-only post degrades to plain text.
        const post = parseRichText(message?.content ?? '');
        // An @ inside the rich text is the same placeholder as in plain text.
        let body = post.text;
        for (const entry of mentionEntries) {
            const key = mentionKeyOf(entry);
            if (key !== undefined)
                body = body.split(key).join(' ');
        }
        body = body.trim();
        if (post.imageKeys.length > 0) {
            messageType = 'image';
            imageKey = post.imageKeys[0];
            imageKeys = post.imageKeys;
            text = body === '' ? undefined : body;
        }
        else {
            messageType = 'text';
            text = [post.title, body].filter((part) => part !== '').join('\n').trim();
        }
    }
    return {
        openId,
        chatId,
        chatType: message?.chat_type ?? '',
        messageId,
        messageType,
        text,
        imageKey,
        imageKeys,
        fileKey,
        fileName,
        mentions,
    };
}
//# sourceMappingURL=inbound.js.map