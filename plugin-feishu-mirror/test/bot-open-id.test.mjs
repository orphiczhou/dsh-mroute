// 单测：LarkClient.fetchBotOpenId 对 /bot/v3/info 两种返回形状都能解析出 open_id。
// 回归背景：飞书 /bot/v3/info 无 data 信封（{bot:{open_id},code,msg}），上游只读 data.open_id
// ⇒ botOpenId 永远 undefined ⇒ guest 闸（要求 botOpenId 已解析）永远关闭。
// 用法：node --import ../../tmp/mirror-test-register.mjs test/bot-open-id.test.mjs
import assert from 'node:assert/strict';
import { LarkClient } from '../lib/lark-client.js';

const SHAPES = [
    { name: 'real feishu shape (no data envelope)', payload: { bot: { open_id: 'ou_bot_1', activate_status: 2 }, code: 0, msg: 'ok' } },
    { name: 'data envelope (defensive)', payload: { data: { open_id: 'ou_bot_2' }, code: 0, msg: 'ok' } },
    { name: 'both present — data wins (upstream order preserved)', payload: { data: { open_id: 'ou_bot_3' }, bot: { open_id: 'ou_bot_4' }, code: 0 } },
    { name: 'neither present', payload: { code: 0, msg: 'ok' } },
    { name: 'empty string', payload: { bot: { open_id: '' }, code: 0 } },
];

let checked = 0;
for (const { name, payload } of SHAPES) {
    const client = new LarkClient({ appId: 'x', appSecret: 'y', domain: 'feishu', onError: () => undefined });
    // 桩掉 SDK request：不连网
    client.client = { request: async () => payload };
    const got = await client.fetchBotOpenId();
    const expected = payload.data?.open_id ?? payload.bot?.open_id;
    const want = typeof expected === 'string' && expected !== '' ? expected : undefined;
    assert.equal(got, want, `${name}: expected ${want}, got ${got}`);
    checked += 1;
    console.log(`ok  ${name} -> ${got}`);
}
console.log(`bot-open-id: all ${checked} assertions passed`);
