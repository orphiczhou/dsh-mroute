/**
 * Outbound attachments for mirror groups: turn local files into Feishu image /
 * file messages.
 *
 * The planning half (path resolution, boundary and size checks, image-vs-file
 * classification) is pure `node:fs` work so it is unit-tested without the Lark
 * SDK; the sending half only drives the `LarkClient` upload + send calls.
 *
 * Boundary: a send is driven by the model, and mirror groups can contain
 * colleagues, so only files inside the calling session's working directory are
 * eligible, and nothing under the DSH home (credential store) ever is.
 */
import { readFile, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, extname, isAbsolute, join, relative, resolve } from 'node:path';
export const IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp', '.ico', '.tif', '.tiff', '.heic']);
/**
 * The upload API only accepts these `file_type` values (anything else is
 * rejected with 234001 Invalid request param); other extensions ride on
 * `stream`. The real extension stays on `file_name`, which is what the
 * recipient sees.
 */
export const FILE_TYPE_EXTENSIONS = new Map([
    ['.opus', 'opus'], ['.mp4', 'mp4'], ['.pdf', 'pdf'],
    ['.doc', 'doc'], ['.xls', 'xls'], ['.ppt', 'ppt'],
]);
/** Feishu hard limits: images ≤ 10 MB, files ≤ 30 MB, zero-byte uploads refused. */
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const MAX_FILE_BYTES = 30 * 1024 * 1024;
export const MAX_FILES_PER_SEND = 10;
/** `true` when `target` is `root` itself or lies underneath it (same-volume paths only). */
export function isInside(root, target) {
    const rel = relative(root, target);
    return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}
/** Image vs. file routing keyed off the extension; `fileType` is what the upload API is told. */
export function classifyFile(filePath) {
    const ext = extname(filePath).toLowerCase();
    if (IMAGE_EXTENSIONS.has(ext))
        return { kind: 'image', fileType: ext.slice(1) };
    return { kind: 'file', fileType: FILE_TYPE_EXTENSIONS.get(ext) ?? 'stream' };
}
/**
 * Resolve and validate every requested path without uploading anything.
 * Relative paths resolve against `cwd`; every accepted item carries its bytes.
 */
export async function planSend({ cwd, paths }) {
    const items = [];
    const rejected = [];
    if (typeof cwd !== 'string' || cwd.trim() === '' || !isAbsolute(cwd)) {
        for (const path of paths)
            rejected.push({ path, reason: 'no-session-cwd' });
        return { items, rejected };
    }
    let root;
    let protectedRoot;
    try {
        root = await realpath(cwd);
    }
    catch {
        for (const path of paths)
            rejected.push({ path, reason: 'session-cwd-missing' });
        return { items, rejected };
    }
    try {
        protectedRoot = await realpath(join(homedir(), '.dsh'));
    }
    catch {
        protectedRoot = undefined; // no DSH home on this machine — nothing to protect
    }
    for (const requested of paths.slice(0, MAX_FILES_PER_SEND)) {
        const path = typeof requested === 'string' ? requested.trim() : '';
        if (path === '') {
            rejected.push({ path: String(requested), reason: 'empty-path' });
            continue;
        }
        const candidate = resolve(isAbsolute(path) ? path : join(root, path));
        let actual;
        try {
            actual = await realpath(candidate);
        }
        catch {
            rejected.push({ path, reason: 'not-found' });
            continue;
        }
        if (!isInside(root, actual)) {
            rejected.push({ path, reason: 'outside-session-cwd' });
            continue;
        }
        if (protectedRoot !== undefined && isInside(protectedRoot, actual)) {
            rejected.push({ path, reason: 'protected-dsh-home' });
            continue;
        }
        let stats;
        try {
            stats = await stat(actual);
        }
        catch {
            rejected.push({ path, reason: 'not-readable' });
            continue;
        }
        if (!stats.isFile()) {
            rejected.push({ path, reason: 'not-a-regular-file' });
            continue;
        }
        if (stats.size === 0) {
            rejected.push({ path, reason: 'empty-file' });
            continue;
        }
        const { kind, fileType } = classifyFile(actual);
        if (kind === 'image' && stats.size > MAX_IMAGE_BYTES) {
            rejected.push({ path, reason: 'image-too-large', bytes: stats.size });
            continue;
        }
        if (kind === 'file' && stats.size > MAX_FILE_BYTES) {
            rejected.push({ path, reason: 'file-too-large', bytes: stats.size });
            continue;
        }
        let bytes;
        try {
            bytes = await readFile(actual);
        }
        catch {
            rejected.push({ path, reason: 'not-readable' });
            continue;
        }
        items.push({
            path: actual,
            display: relative(root, actual).split('\\').join('/'),
            fileName: basename(actual),
            kind,
            fileType,
            bytes: new Uint8Array(bytes),
        });
    }
    for (const path of paths.slice(MAX_FILES_PER_SEND))
        rejected.push({ path: String(path), reason: 'too-many-files' });
    return { items, rejected };
}
/**
 * Upload and send planned items to one chat, image and file messages each over
 * their own Feishu resource type. One failure never stops the remaining items.
 */
export async function sendPlanned(lark, chatId, items) {
    const sent = [];
    const failed = [];
    for (const item of items) {
        const key = item.kind === 'image'
            ? await lark.uploadImage(item.bytes)
            : await lark.uploadFile(item.bytes, item.fileName, item.fileType);
        const messageId = typeof key === 'string' && key !== ''
            ? (item.kind === 'image' ? await lark.sendImage(chatId, key) : await lark.sendFile(chatId, key))
            : undefined;
        if (typeof messageId === 'string' && messageId !== '')
            sent.push({ path: item.display, kind: item.kind, messageId });
        else
            failed.push({ path: item.display, reason: key === undefined ? 'upload-failed' : 'send-failed' });
    }
    return { sent, failed };
}
