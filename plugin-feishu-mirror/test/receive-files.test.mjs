// 纯逻辑单测：镜像群入站附件（图片走私聊同款附件服务，文件落盘到会话 cwd）。不连飞书、不连 DSH。
// 用法：node --test test/receive-files.test.mjs
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
    INBOUND_FAILURE_TEXT,
    MAX_INBOUND_IMAGE_BYTES,
    MAX_INBOUND_IMAGES,
    describeImages,
    inboundDir,
    inboundPath,
    inboundStamp,
    parseFileContent,
    receiveAttachment,
    sanitizeFileName,
} from '../lib/receive-files.js';

// 1x1 PNG (70 bytes).
const PNG = Uint8Array.from(Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64'));
const KEY = 'img_v3_x';

function larkReturning(bytes) {
    const calls = [];
    return {
        calls,
        downloadResource: async (messageId, key, type) => { calls.push({ messageId, key, type }); return bytes; },
    };
}

test('sanitizeFileName keeps the last segment, drops illegal characters, caps length', () => {
    assert.equal(sanitizeFileName('..\\..\\etc\\passwd'), 'passwd');
    assert.equal(sanitizeFileName('ab:c*d?"e.md'), 'abcde.md');
    assert.equal(sanitizeFileName('   '), 'file.bin');
    assert.equal(sanitizeFileName(undefined), 'file.bin');
    assert.equal(sanitizeFileName('报告 v2.md'), '报告 v2.md');
    assert.equal(sanitizeFileName('x'.repeat(200)).length, 120);
    assert.equal(sanitizeFileName('trailing... '), 'trailing');
});

test('inboundStamp / inboundPath are collision-free per second and cwd-scoped', () => {
    const at = new Date(2026, 10, 29, 19, 15, 0);
    assert.equal(inboundStamp(at), '20261129-191500');
    assert.equal(inboundPath('D:\\work', 'notes.md', at), join('D:\\work', 'feishu-inbound', '20261129-191500-notes.md'));
    assert.equal(inboundPath(undefined, 'a.txt', at), join(tmpdir(), 'dsh-feishu-inbound', '20261129-191500-a.txt'));
});

test('parseFileContent reads key and sanitized name, tolerates junk', () => {
    assert.deepEqual(parseFileContent('{"file_key":"file_v3_1","file_name":"../../report.md"}'), { fileKey: 'file_v3_1', fileName: 'report.md' });
    assert.deepEqual(parseFileContent('{"file_key":"file_v3_1"}'), { fileKey: 'file_v3_1', fileName: undefined });
    assert.deepEqual(parseFileContent('not json'), { fileKey: undefined, fileName: undefined });
});

test('image with an attachment service becomes an inline image block', async () => {
    const saved = [];
    const attachments = {
        imageLimits: { maxImageBytes: 1024 * 1024 },
        saveImage: async (input) => { saved.push(input); return { id: 'att_1' }; },
        isAttachmentError: () => true,
    };
    const lark = larkReturning(PNG);
    const out = await receiveAttachment({
        lark, attachments, speaker: '[飞书群 · 叶晨]',
        message: { messageId: 'om_1', messageType: 'image', imageKey: KEY, cwd: 'D:\\work' },
    });
    assert.equal(out.ok, true);
    assert.equal(out.kind, 'image');
    assert.equal(out.savedPath, undefined, 'nothing on disk when admitted by the service');
    assert.equal(saved[0].mediaType, 'image/png', 'media type is sniffed from the bytes');
    assert.equal(saved[0].name, 'feishu-image.png');
    assert.deepEqual(out.blocks[1], { type: 'image', attachment: { id: 'att_1' } });
    assert.match(out.blocks[0].text, /^\[飞书群 · 叶晨\] 发来一张图片（见附图，70 B）。$/);
    assert.deepEqual(lark.calls, [{ messageId: 'om_1', key: KEY, type: 'image' }]);
});

test('image without an attachment service is saved under the session cwd and described by path', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'feishu-inbound-'));
    try {
        const lark = larkReturning(PNG);
        const out = await receiveAttachment({
            lark, attachments: undefined, speaker: '',
            message: { messageId: 'om_1', messageType: 'image', imageKey: KEY, cwd },
            date: new Date(2026, 10, 29, 19, 15, 0),
        });
        assert.equal(out.ok, true);
        assert.equal(out.savedPath, join(cwd, 'feishu-inbound', '20261129-191500-feishu-image.png'));
        assert.equal(out.blocks.length, 1);
        assert.match(out.blocks[0].text, /^发来一张图片（70 B），已保存到：.*feishu-image\.png$/);
        assert.deepEqual(new Uint8Array(await readFile(out.savedPath)), PNG, 'bytes on disk are verbatim');
    }
    finally {
        await rm(cwd, { recursive: true, force: true });
    }
});

test('image refused by the attachment service degrades to disk; other service errors propagate', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'feishu-inbound-'));
    try {
        const refusing = { saveImage: async () => { throw new Error('too many images'); }, isAttachmentError: () => true };
        const out = await receiveAttachment({
            lark: larkReturning(PNG), attachments: refusing, speaker: '',
            message: { messageId: 'om_1', messageType: 'image', imageKey: KEY, cwd },
        });
        assert.equal(out.ok, true);
        assert.match(out.savedPath, /feishu-image\.png$/);
        const broken = { saveImage: async () => { throw new Error('disk full'); }, isAttachmentError: () => false };
        await assert.rejects(receiveAttachment({
            lark: larkReturning(PNG), attachments: broken, speaker: '',
            message: { messageId: 'om_1', messageType: 'image', imageKey: KEY, cwd },
        }), /disk full/);
    }
    finally {
        await rm(cwd, { recursive: true, force: true });
    }
});

test('image over the service limit is refused before admission', async () => {
    const saved = [];
    const attachments = { imageLimits: { maxImageBytes: 32 }, saveImage: async (i) => { saved.push(i); } };
    const out = await receiveAttachment({
        lark: larkReturning(PNG), attachments, speaker: '', message: { messageId: 'om_1', messageType: 'image', imageKey: KEY, cwd: '.' },
    });
    assert.deepEqual(out, { ok: false, reason: 'image-too-large' });
    assert.equal(saved.length, 0);
});

test('file is saved under the session cwd with a stamped name, plus a file block when the service stores files', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'feishu-inbound-'));
    try {
        const bytes = Uint8Array.from(Buffer.from('# hello\n', 'utf8'));
        const stored = [];
        const attachments = { saveFile: async (input) => { stored.push(input); return { id: 'file_1' }; } };
        const lark = larkReturning(bytes);
        const out = await receiveAttachment({
            lark, attachments, speaker: '[飞书群 · 叶晨]',
            message: { messageId: 'om_2', messageType: 'file', fileKey: 'file_v3_9', fileName: 'notes.md', cwd },
            date: new Date(2026, 10, 29, 19, 16, 5),
        });
        assert.equal(out.ok, true);
        assert.equal(out.kind, 'file');
        assert.equal(out.savedPath, join(cwd, 'feishu-inbound', '20261129-191605-notes.md'));
        assert.equal(await readFile(out.savedPath, 'utf8'), '# hello\n');
        assert.equal(stored[0].name, 'notes.md');
        assert.deepEqual(out.blocks[1], { type: 'file', attachment: { id: 'file_1' } });
        assert.equal(out.blocks[0].text, `[飞书群 · 叶晨] 发来文件 notes.md（8 B），已保存到：${out.savedPath}`);
        assert.deepEqual(lark.calls, [{ messageId: 'om_2', key: 'file_v3_9', type: 'file' }]);
    }
    finally {
        await rm(cwd, { recursive: true, force: true });
    }
});

test('a dedicated inbound area (message.inboundDir) wins over the session cwd', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'feishu-inbound-cwd-'));
    const area = await mkdtemp(join(tmpdir(), 'feishu-inbound-area-'));
    try {
        const file = await receiveAttachment({
            lark: larkReturning(Uint8Array.from(Buffer.from('# hello\n', 'utf8'))), attachments: undefined, speaker: '',
            message: { messageId: 'om_4', messageType: 'file', fileKey: 'file_v3_9', fileName: 'notes.md', cwd, inboundDir: area },
            date: new Date(2026, 10, 29, 19, 18, 0),
        });
        assert.equal(file.ok, true);
        assert.equal(file.savedPath, join(area, '20261129-191800-notes.md'), 'the file lands in the dedicated area');
        assert.equal(await readFile(file.savedPath, 'utf8'), '# hello\n');
        assert.ok(!file.savedPath.startsWith(cwd), 'nothing is written into the session directory');
        // an on-disk image copy follows the same rule
        const image = await receiveAttachment({
            lark: larkReturning(PNG), attachments: undefined, speaker: '',
            message: { messageId: 'om_5', messageType: 'image', imageKey: KEY, cwd, inboundDir: area },
        });
        assert.equal(image.ok, true);
        assert.ok(image.savedPath.startsWith(area) && image.savedPath.endsWith('-feishu-image.png'), image.savedPath);
        assert.ok(!existsSync(join(cwd, 'feishu-inbound')), 'the cwd fallback folder is not even created');
        assert.equal(inboundDir(cwd, area), area);
        assert.equal(inboundDir(cwd), join(cwd, 'feishu-inbound'), 'no area → the pre-mirror.30 behaviour');
        assert.equal(inboundDir(undefined, area), area, 'the area also serves sessions without a cwd');
        assert.equal(inboundDir(undefined), join(tmpdir(), 'dsh-feishu-inbound'));
    }
    finally {
        await rm(cwd, { recursive: true, force: true });
        await rm(area, { recursive: true, force: true });
    }
});

test('file without a service or a name still lands on disk and is referenced by path only', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'feishu-inbound-'));
    try {
        const bytes = Uint8Array.from(Buffer.from('<html></html>', 'utf8'));
        const out = await receiveAttachment({
            lark: larkReturning(bytes), attachments: { saveFile: async () => { throw new Error('ATTACHMENT_FILES_UNSUPPORTED'); } },
            speaker: '', message: { messageId: 'om_3', messageType: 'file', fileKey: 'file_v3_9', cwd },
            date: new Date(2026, 10, 29, 19, 17, 0),
        });
        assert.equal(out.ok, true);
        assert.equal(out.fileName, 'file-20261129-191700.bin', 'name falls back to the stamp when none was sent');
        assert.equal(out.blocks.length, 1, 'no file block when the service refuses verbatim files');
        assert.match(out.blocks[0].text, /发来文件 file-20261129-191700\.bin（13 B），已保存到：/);
    }
    finally {
        await rm(cwd, { recursive: true, force: true });
    }
});

test('failures map to the reasons the group is told about', async () => {
    const at = new Date(2026, 10, 29, 19, 0, 0);
    const image = { messageId: 'om_1', messageType: 'image', imageKey: KEY, cwd: '.' };
    const file = { messageId: 'om_2', messageType: 'file', fileKey: 'file_v3_9', fileName: 'a.md', cwd: '.' };
    assert.deepEqual(await receiveAttachment({ lark: larkReturning(undefined), message: image, speaker: '', date: at }), { ok: false, reason: 'download-failed' });
    assert.deepEqual(await receiveAttachment({ lark: larkReturning(new Uint8Array(0)), message: file, speaker: '', date: at }), { ok: false, reason: 'empty-file' });
    assert.deepEqual(await receiveAttachment({ lark: { downloadResource: async () => PNG }, message: { ...image, imageKey: '' }, speaker: '', date: at }), { ok: false, reason: 'download-failed' });
    const bigImage = new Uint8Array(MAX_INBOUND_IMAGE_BYTES + 1);
    bigImage.set(PNG);
    assert.deepEqual(await receiveAttachment({ lark: larkReturning(bigImage), message: image, speaker: '', date: at }), { ok: false, reason: 'image-too-large' });
    const junk = Uint8Array.from(Buffer.from('notanimage', 'utf8'));
    assert.deepEqual(await receiveAttachment({ lark: larkReturning(junk), message: { ...image, imageKey: 'sticker' }, speaker: '', date: at }), { ok: false, reason: 'unsupported-image-type' });
    // cwd pointing at a regular file: mkdir of <cwd>/feishu-inbound fails → write-failed
    const scratch = await mkdtemp(join(tmpdir(), 'feishu-inbound-'));
    try {
        const notADir = join(scratch, 'file.txt');
        await writeFile(notADir, 'x');
        const bytes = Uint8Array.from(Buffer.from('data', 'utf8'));
        assert.deepEqual(await receiveAttachment({ lark: larkReturning(bytes), message: { ...file, cwd: notADir }, speaker: '', date: at }), { ok: false, reason: 'write-failed' });
    }
    finally {
        await rm(scratch, { recursive: true, force: true });
    }
    for (const reason of ['download-failed', 'empty-file', 'unsupported-image-type', 'image-too-large', 'file-too-large', 'write-failed'])
        assert.equal(typeof INBOUND_FAILURE_TEXT[reason], 'string', `${reason} has group-facing text`);
});

// --- rich-text messages: several inline images + a caption ---------------------

test('every inline image of a rich-text message is fetched and admitted; the caption trails', async () => {
    const saved = [];
    const attachments = { saveImage: async (i) => { const id = `att_${saved.length + 1}`; saved.push(i); return { id }; } };
    const lark = larkReturning(PNG);
    const out = await receiveAttachment({
        lark, attachments, speaker: '[飞书群 · 叶晨]',
        message: { messageId: 'om_1', messageType: 'image', imageKey: 'img_1', imageKeys: ['img_1', 'img_2'], text: '左边是现状，右边是目标', cwd: 'D:\\work' },
    });
    assert.equal(out.ok, true);
    assert.equal(out.savedPath, undefined);
    assert.equal(out.bytes, PNG.length * 2, 'bytes are the total of all images');
    assert.deepEqual(lark.calls.map((c) => c.key), ['img_1', 'img_2'], 'each key is fetched once, in order');
    assert.deepEqual(saved.map((i) => i.name), ['feishu-image-1.png', 'feishu-image-2.png'], 'multi-image names are numbered so disk copies cannot collide');
    assert.deepEqual(out.blocks.map((b) => b.type), ['text', 'image', 'image', 'text']);
    assert.deepEqual(out.blocks.slice(1, 3), [{ type: 'image', attachment: { id: 'att_1' } }, { type: 'image', attachment: { id: 'att_2' } }]);
    assert.equal(out.blocks[0].text, '[飞书群 · 叶晨] 发来 2 张图片（70 B / 70 B，共 140 B），均见附图。');
    assert.equal(out.blocks[3].text, '[飞书群 · 叶晨] 附言：左边是现状，右边是目标');
});

test('a multi-image message without the service saves numbered copies and lists them once', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'feishu-inbound-'));
    try {
        const at = new Date(2026, 10, 29, 19, 30, 0);
        const out = await receiveAttachment({
            lark: larkReturning(PNG), attachments: undefined, speaker: '',
            message: { messageId: 'om_1', messageType: 'image', imageKey: 'img_1', imageKeys: ['img_1', 'img_2'], cwd }, date: at,
        });
        assert.equal(out.ok, true);
        assert.equal(out.savedPath, undefined, 'savedPath describes a single file only');
        assert.equal(out.blocks.length, 1, 'nothing inline — the model reads the paths');
        const dir = join(cwd, 'feishu-inbound');
        assert.equal(out.blocks[0].text, `发来 2 张图片（70 B / 70 B，共 140 B），已保存到：${join(dir, '20261129-193000-feishu-image-1.png')}；${join(dir, '20261129-193000-feishu-image-2.png')}。`);
        assert.deepEqual(new Uint8Array(await readFile(join(dir, '20261129-193000-feishu-image-2.png'))), PNG, 'the second image is intact');
    }
    finally {
        await rm(cwd, { recursive: true, force: true });
    }
});

test('one failed image fails the whole message before anything is described', async () => {
    const keys = ['img_1', 'img_2'];
    const lark = { downloadResource: async (messageId, key) => (key === 'img_1' ? PNG : undefined) };
    const out = await receiveAttachment({
        lark, attachments: undefined, speaker: '', message: { messageId: 'om_1', messageType: 'image', imageKey: 'img_1', imageKeys: keys, cwd: 'D:\\work' },
    });
    assert.deepEqual(out, { ok: false, reason: 'download-failed' });
});

test('images beyond the per-message cap are counted, not fetched', async () => {
    const keys = Array.from({ length: MAX_INBOUND_IMAGES + 2 }, (_, i) => `img_${i + 1}`);
    const lark = larkReturning(PNG);
    const attachments = { saveImage: async () => ({ id: 'att' }) };
    const out = await receiveAttachment({
        lark, attachments, speaker: '[飞书群 · 叶晨]', message: { messageId: 'om_1', messageType: 'image', imageKey: keys[0], imageKeys: keys, cwd: 'D:\\work' },
    });
    assert.equal(out.ok, true);
    assert.equal(lark.calls.length, MAX_INBOUND_IMAGES, 'only the first MAX_INBOUND_IMAGES keys are downloaded');
    assert.equal(out.blocks.filter((b) => b.type === 'image').length, MAX_INBOUND_IMAGES);
    assert.match(out.blocks[0].text, /^\[飞书群 · 叶晨\] 发来 9 张图片（70 B \/ 70 B \/ 70 B \/ 70 B \/ 70 B \/ 70 B \/ 70 B \/ 70 B \/ 70 B，共 630 B），均见附图。另有 2 张未读取。$/);
});

test('describeImages keeps the single-image wording and stays clean without a speaker', () => {
    assert.equal(describeImages({ speaker: '', images: [{ bytes: 70 }], dropped: 0 }), '发来一张图片（见附图，70 B）。');
    assert.equal(describeImages({ speaker: '[飞书群 · 叶晨]', images: [{ bytes: 70 }], dropped: 1 }), '[飞书群 · 叶晨] 发来 1 张图片（70 B，共 70 B），均见附图。另有 1 张未读取。');
    assert.equal(describeImages({ speaker: '', images: [{ bytes: 70, savedPath: 'C:\\a.png' }, { bytes: 91 }], dropped: 0 }), '发来 2 张图片（70 B / 91 B，共 161 B），已保存到：C:\\a.png。');
});
