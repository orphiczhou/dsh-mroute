// 纯逻辑单测：富文本（post）消息解析——群里粘贴的截图带说明文字时走 post 而不是 image。
// 用法：node --test test/rich-text.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseReceiveEvent, parseRichText } from '../lib/inbound.js';

// Shape read back from a real message (om_x100b7ff5d75c8ca4b08831a6aae41a0):
// top-level content (no locale wrapper) + content_v2.
const SCREENSHOT_WITH_CAPTION = JSON.stringify({
    title: '',
    content: [
        [{ tag: 'img', image_key: 'img_v3_shot', width: 798, height: 523 }],
        [{ tag: 'text', text: '这是个图片', style: [] }],
    ],
    content_v2: [],
});

function event(messageType, content, { mentions } = {}) {
    return {
        sender: { sender_id: { open_id: 'ou_guest' } },
        message: { message_id: 'om_1', chat_id: 'oc_1', chat_type: 'group', message_type: messageType, content, mentions },
    };
}

test('parseRichText reads inline images and text in order, top-level or locale-wrapped', () => {
    assert.deepEqual(parseRichText(SCREENSHOT_WITH_CAPTION), { title: '', text: '这是个图片', imageKeys: ['img_v3_shot'] });
    const wrapped = JSON.stringify({
        zh_cn: { title: ' 标题 ', content: [[{ tag: 'text', text: '看' }, { tag: 'a', href: 'https://x', text: '链接' }, { tag: 'img', image_key: 'img_a' }], [{ tag: 'at', user_id: 'ou_1' }], [{ tag: 'img', image_key: 'img_b' }, { tag: 'text', text: '尾' }]] },
    });
    assert.deepEqual(parseRichText(wrapped), { title: '标题', text: '看链接\n尾', imageKeys: ['img_a', 'img_b'] });
    assert.deepEqual(parseRichText(JSON.stringify({ content: [[{ tag: 'text', text: '只有文字' }]] })), { title: '', text: '只有文字', imageKeys: [] });
});

test('parseRichText degrades on junk instead of throwing', () => {
    for (const junk of ['', 'not json', '123', '[]', '{"foo":1}', 'null'])
        assert.deepEqual(parseRichText(junk), { title: '', text: '', imageKeys: [] }, junk);
    assert.deepEqual(parseRichText('{"content":"not rows","title":"t"}'), { title: '', text: '', imageKeys: [] }, 'no rows → nothing usable');
});

test('a pasted screenshot becomes an image message carrying every key and the caption', () => {
    const parsed = parseReceiveEvent(event('post', SCREENSHOT_WITH_CAPTION));
    assert.equal(parsed.messageType, 'image');
    assert.equal(parsed.imageKey, 'img_v3_shot');
    assert.deepEqual(parsed.imageKeys, ['img_v3_shot']);
    assert.equal(parsed.text, '这是个图片');
});

test('a screenshot without a caption has no text; several images keep their order', () => {
    const two = JSON.stringify({ title: '', content: [[{ tag: 'img', image_key: 'img_1' }], [{ tag: 'img', image_key: 'img_2' }]] });
    const parsed = parseReceiveEvent(event('post', two));
    assert.equal(parsed.messageType, 'image');
    assert.deepEqual(parsed.imageKeys, ['img_1', 'img_2']);
    assert.equal(parsed.text, undefined);
});

test('a text-only post reads as plain text, title first, mentions stripped', () => {
    const parsed = parseReceiveEvent(event('post', JSON.stringify({ title: '周报', content: [[{ tag: 'text', text: '@_user_1 请看' }, { tag: 'at', user_id: 'ou_bot' }]] }), { mentions: [{ key: '@_user_1', id: { open_id: 'ou_bot' } }] }));
    assert.equal(parsed.messageType, 'text');
    assert.equal(parsed.text, '周报\n请看');
    assert.deepEqual(parsed.mentions, [{ openId: 'ou_bot' }]);
    assert.equal(parseReceiveEvent(event('post', JSON.stringify({ title: '', content: [[{ tag: 'text', text: '  ' }]] }))).text, '');
});

test('a caption with an @ still names the bot and loses the placeholder', () => {
    const content = JSON.stringify({ title: '', content: [[{ tag: 'img', image_key: 'img_1' }], [{ tag: 'text', text: '@_user_1 这张呢' }]] });
    const parsed = parseReceiveEvent(event('post', content, { mentions: [{ key: '@_user_1', id: { open_id: 'ou_bot' } }] }));
    assert.equal(parsed.messageType, 'image');
    assert.equal(parsed.text, '这张呢');
    assert.deepEqual(parsed.mentions, [{ openId: 'ou_bot' }]);
});
