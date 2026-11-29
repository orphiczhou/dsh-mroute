// Outbound attachment planning + sending (no host or SDK imports — plain `node --test`).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { classifyFile, isInside, MAX_FILES_PER_SEND, planSend, sendPlanned } from '../lib/send-files.js';

async function fixture() {
    const root = await mkdtemp(join(tmpdir(), 'feishu-send-'));
    await writeFile(join(root, 'a.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]));
    await writeFile(join(root, 'note.md'), '# hi\n');
    await writeFile(join(root, 'page.HTML'), '<p>x</p>');
    await writeFile(join(root, 'noext'), 'bytes');
    await writeFile(join(root, 'empty.png'), '');
    await mkdir(join(root, 'sub'));
    await writeFile(join(root, 'sub', 'chart.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xe0]));
    await mkdir(join(root, 'dir'));
    return root;
}

test('isInside: self, child and sibling-with-shared-prefix', () => {
    assert.equal(isInside('C:\\w', 'C:\\w'), true);
    assert.equal(isInside('C:\\w', 'C:\\w\\a\\b.txt'), true);
    assert.equal(isInside('C:\\w', 'C:\\workspace\\b.txt'), false);
    assert.equal(isInside('C:\\w', 'C:\\other'), false);
});

test('classifyFile: image set, API file_type enum, everything else on stream', () => {
    assert.deepEqual(classifyFile('a.PNG'), { kind: 'image', fileType: 'png' });
    assert.deepEqual(classifyFile('a.jpeg'), { kind: 'image', fileType: 'jpeg' });
    assert.deepEqual(classifyFile('a.pdf'), { kind: 'file', fileType: 'pdf' });
    assert.deepEqual(classifyFile('a.XLS'), { kind: 'file', fileType: 'xls' });
    // md/html/zip are not in the upload enum — they must ride on stream, never on their own extension (234001)
    assert.deepEqual(classifyFile('a.md'), { kind: 'file', fileType: 'stream' });
    assert.deepEqual(classifyFile('a.HTML'), { kind: 'file', fileType: 'stream' });
    assert.deepEqual(classifyFile('a.xlsx'), { kind: 'file', fileType: 'stream' });
    assert.deepEqual(classifyFile('a'), { kind: 'file', fileType: 'stream' });
});

test('planSend: resolves relative and absolute paths inside the session cwd', async () => {
    const root = await fixture();
    try {
        const plan = await planSend({ cwd: root, paths: ['a.png', join(root, 'sub', 'chart.jpg'), 'note.md'] });
        assert.deepEqual(plan.rejected, []);
        assert.deepEqual(plan.items.map((i) => [i.display, i.kind, i.fileType]), [
            ['a.png', 'image', 'png'],
            ['sub/chart.jpg', 'image', 'jpg'],
            ['note.md', 'file', 'stream'],
        ]);
        assert.equal(plan.items[0].bytes.length, 7);
        assert.equal(plan.items[2].fileName, 'note.md');
    }
    finally {
        await rm(root, { recursive: true, force: true });
    }
});

test('planSend: rejects outside, missing, directory, empty and non-file paths with a reason each', async () => {
    const root = await fixture();
    const outside = await mkdtemp(join(tmpdir(), 'feishu-send-outside-'));
    try {
        await writeFile(join(outside, 'secret.txt'), 'x');
        const plan = await planSend({
            cwd: root,
            paths: [join(outside, 'secret.txt'), 'missing.png', 'dir', 'empty.png', ''],
        });
        assert.equal(plan.items.length, 0);
        assert.deepEqual(plan.rejected.map((r) => r.reason), [
            'outside-session-cwd', 'not-found', 'not-a-regular-file', 'empty-file', 'empty-path',
        ]);
    }
    finally {
        await rm(root, { recursive: true, force: true });
        await rm(outside, { recursive: true, force: true });
    }
});

test('planSend: without a usable session cwd nothing is read', async () => {
    const none = await planSend({ cwd: undefined, paths: ['a.png'] });
    assert.deepEqual(none.rejected.map((r) => r.reason), ['no-session-cwd']);
    const relative = await planSend({ cwd: 'relative/dir', paths: ['a.png'] });
    assert.deepEqual(relative.rejected.map((r) => r.reason), ['no-session-cwd']);
});

test('planSend: caps the batch and reports the overflow', async () => {
    const root = await fixture();
    try {
        const paths = Array.from({ length: MAX_FILES_PER_SEND + 2 }, () => 'note.md');
        const plan = await planSend({ cwd: root, paths });
        assert.equal(plan.items.length, MAX_FILES_PER_SEND);
        assert.equal(plan.rejected.length, 2);
        assert.ok(plan.rejected.every((r) => r.reason === 'too-many-files'));
    }
    finally {
        await rm(root, { recursive: true, force: true });
    }
});

test('sendPlanned: routes images and files over their own upload/send pair and survives failures', async () => {
    const calls = [];
    const lark = {
        async uploadImage(bytes) { calls.push(['uploadImage', bytes.length]); return 'img_1'; },
        async uploadFile(bytes, name, type) { calls.push(['uploadFile', name, type, bytes.length]); return undefined; },
        async sendImage(chatId, key) { calls.push(['sendImage', chatId, key]); return 'om_img'; },
        async sendFile(chatId, key) { calls.push(['sendFile', chatId, key]); return undefined; },
    };
    const items = [
        { display: 'a.png', fileName: 'a.png', kind: 'image', fileType: 'png', bytes: new Uint8Array([1, 2, 3]) },
        { display: 'n.md', fileName: 'n.md', kind: 'file', fileType: 'stream', bytes: new Uint8Array([4]) },
    ];
    const result = await sendPlanned(lark, 'oc_1', items);
    assert.deepEqual(result.sent, [{ path: 'a.png', kind: 'image', messageId: 'om_img' }]);
    assert.deepEqual(result.failed, [{ path: 'n.md', reason: 'upload-failed' }]);
    assert.deepEqual(calls, [
        ['uploadImage', 3], ['sendImage', 'oc_1', 'img_1'],
        ['uploadFile', 'n.md', 'stream', 1],
    ]);
    // send failure is distinguished from upload failure
    const lark2 = { ...lark, async uploadFile() { return 'file_1'; } };
    const result2 = await sendPlanned(lark2, 'oc_1', [items[1]]);
    assert.deepEqual(result2.failed, [{ path: 'n.md', reason: 'send-failed' }]);
});
