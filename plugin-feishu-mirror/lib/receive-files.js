/**
 * Inbound attachments for mirror groups: turn an image / file message into
 * user-message content the session can consume.
 *
 * Images follow the host's own admission path (`attachments.saveImage` → an
 * image block, same as a browser upload), so the model sees the picture inline.
 * Files are written under the session's working directory — the agent's tools
 * read relative to it — and, when the attachment service stores verbatim
 * files, additionally referenced through a host file block. Without an
 * attachment service an image degrades to a saved file too: the bytes still
 * reach the session, only not inline.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { imageExtensionOf, sniffImageMediaType } from './image.js';
/** Mirrors the outbound limits: images ≤ 10 MB, files ≤ 30 MB. */
export const MAX_INBOUND_IMAGE_BYTES = 10 * 1024 * 1024;
export const MAX_INBOUND_FILE_BYTES = 30 * 1024 * 1024;
export const INBOUND_DIR_NAME = 'feishu-inbound';
/** Human-readable reason → what the group is told when an attachment cannot enter the session. */
export const INBOUND_FAILURE_TEXT = {
    'no-session-cwd': '会话没有可用的工作目录，文件无处落盘',
    'download-failed': '下载失败，请重发一次',
    'empty-file': '空文件无法接收',
    'unsupported-image-type': '不支持的图片格式（仅 png / jpeg / webp / gif）',
    'image-too-large': '图片超过 10MB 上限',
    'file-too-large': '文件超过 30MB 上限',
    'write-failed': '文件写入失败',
};
/** `yyyyMMdd-HHmmss` in local time — the per-file prefix that keeps re-sends from colliding. */
export function inboundStamp(date = new Date()) {
    const p = (n) => String(n).padStart(2, '0');
    return `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}-${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}`;
}
/**
 * A name safe to create on disk: last path segment only, control characters
 * and separators dropped, capped in length; `file.bin` when nothing is left.
 */
export function sanitizeFileName(name) {
    const base = basename(String(name ?? '')).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '').trim();
    const cleaned = base.replace(/[. ]+$/, '');
    if (cleaned === '')
        return 'file.bin';
    return cleaned.length > 120 ? cleaned.slice(0, 120) : cleaned;
}
/** Parse a file message's content envelope `{"file_key":"…","file_name":"…"}`. */
export function parseFileContent(content) {
    try {
        const parsed = JSON.parse(typeof content === 'string' ? content : '');
        const key = parsed?.file_key;
        const name = parsed?.file_name;
        return {
            fileKey: typeof key === 'string' && key !== '' ? key : undefined,
            fileName: typeof name === 'string' && name !== '' ? sanitizeFileName(name) : undefined,
        };
    }
    catch {
        return { fileKey: undefined, fileName: undefined };
    }
}
/** The directory inbound files land in: `<cwd>/feishu-inbound`, or a temp dir when the session has no cwd. */
export function inboundDir(cwd) {
    return typeof cwd === 'string' && cwd !== '' ? join(cwd, INBOUND_DIR_NAME) : join(tmpdir(), 'dsh-feishu-inbound');
}
export function inboundPath(cwd, fileName, date = new Date()) {
    return join(inboundDir(cwd), `${inboundStamp(date)}-${sanitizeFileName(fileName)}`);
}
function formatSize(bytes) {
    if (bytes < 1024)
        return `${bytes} B`;
    if (bytes < 1024 * 1024)
        return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
/**
 * The text block that tells the model what arrived, from whom and where it is
 * on disk. `speaker` is already the attributed prefix (`[飞书群 · <name>]`).
 */
export function describeInbound({ speaker, kind, fileName, bytes, savedPath }) {
    const lead = typeof speaker === 'string' && speaker !== '' ? `${speaker} ` : '';
    if (kind === 'image') {
        return savedPath === undefined
            ? `${lead}发来一张图片（见附图，${formatSize(bytes)}）。`
            : `${lead}发来一张图片（${formatSize(bytes)}），已保存到：${savedPath}`;
    }
    return `${lead}发来文件 ${fileName}（${formatSize(bytes)}），已保存到：${savedPath}`;
}
async function saveToDisk(cwd, fileName, bytes, date) {
    const target = inboundPath(cwd, fileName, date);
    await mkdir(inboundDir(cwd), { recursive: true });
    await writeFile(target, bytes);
    return target;
}
/**
 * Download and admit one image / file message.
 *
 * `lark.downloadResource(messageId, key, type)` returns the bytes (or
 * undefined on failure); `attachments` is the host attachment service when the
 * profile has one. Resolves to `{ ok: true, kind, fileName?, savedPath?,
 * blocks }` — `blocks` is ready-made user-message content — or `{ ok: false,
 * reason }` with a key of {@link INBOUND_FAILURE_TEXT}.
 */
export async function receiveAttachment({ lark, attachments, message, speaker, date = new Date() }) {
    const isImage = message.messageType === 'image';
    const key = isImage ? message.imageKey : message.fileKey;
    if (typeof key !== 'string' || key === '')
        return { ok: false, reason: 'download-failed' };
    const bytes = isImage
        ? await lark.downloadResource(message.messageId, key, 'image')
        : await lark.downloadResource(message.messageId, key, 'file');
    if (bytes === undefined || bytes.length === 0)
        return { ok: false, reason: bytes !== undefined && bytes.length === 0 ? 'empty-file' : 'download-failed' };
    if (isImage) {
        if (bytes.length > MAX_INBOUND_IMAGE_BYTES)
            return { ok: false, reason: 'image-too-large' };
        const mediaType = sniffImageMediaType(bytes);
        if (mediaType === undefined)
            return { ok: false, reason: 'unsupported-image-type' };
        const fileName = `feishu-image.${imageExtensionOf(mediaType)}`;
        let ref;
        if (attachments !== undefined && typeof attachments.saveImage === 'function') {
            const limits = attachments.imageLimits;
            if (limits !== undefined && typeof limits.maxImageBytes === 'number' && bytes.length > limits.maxImageBytes)
                return { ok: false, reason: 'image-too-large' };
            try {
                ref = await attachments.saveImage({ data: bytes, mediaType, name: fileName });
            }
            catch (error) {
                if (attachments.isAttachmentError?.(error) !== true)
                    throw error;
                ref = undefined; // admission refused — fall through to the on-disk copy
            }
        }
        if (typeof ref !== 'undefined') {
            return {
                ok: true,
                kind: 'image',
                fileName,
                bytes: bytes.length,
                blocks: [
                    { type: 'text', text: describeInbound({ speaker, kind: 'image', bytes: bytes.length }) },
                    { type: 'image', attachment: ref },
                ],
            };
        }
        const savedPath = await saveToDisk(message.cwd, fileName, bytes, date);
        return {
            ok: true,
            kind: 'image',
            fileName,
            bytes: bytes.length,
            savedPath,
            blocks: [{ type: 'text', text: describeInbound({ speaker, kind: 'image', bytes: bytes.length, savedPath }) }],
        };
    }
    if (bytes.length > MAX_INBOUND_FILE_BYTES)
        return { ok: false, reason: 'file-too-large' };
    const fileName = message.fileName ?? `file-${inboundStamp(date)}.bin`;
    let savedPath;
    try {
        savedPath = await saveToDisk(message.cwd, fileName, bytes, date);
    }
    catch {
        return { ok: false, reason: 'write-failed' };
    }
    const blocks = [{ type: 'text', text: describeInbound({ speaker, kind: 'file', fileName, bytes: bytes.length, savedPath }) }];
    if (attachments !== undefined && typeof attachments.saveFile === 'function') {
        try {
            const ref = await attachments.saveFile({ data: bytes, name: fileName });
            if (typeof ref !== 'undefined')
                blocks.push({ type: 'file', attachment: ref });
        }
        catch {
            // verbatim file storage is optional — the on-disk copy is the deliverable
        }
    }
    return { ok: true, kind: 'file', fileName, bytes: bytes.length, savedPath, blocks };
}
