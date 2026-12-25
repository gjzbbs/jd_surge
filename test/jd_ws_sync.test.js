/**
 * jd_ws_sync.js 主脚本回归测试
 *
 * 锁定 wskey 同步的不变量：
 *   1. 值格式固定为 pin=jd_xxxx;wskey=AAJxxxx;（JD_WSCK）
 *   2. 先加后删——顺序颠倒会在脚本被杀时导致账号无 wskey 可用
 *   3. 单账号同步锁——/client.action 并发触发
 *   4. pin 与 wskey 分请求出现时短时配对，防串号
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const {
    runInSurge,
    createQinglongStub,
    methodSequence,
    envRow,
    JD_UA,
    JD_UA_CFNETWORK,
    JD_UA_H5,
    FULL_CONFIG
} = require('./helpers/harness');

const WSCK_VALUE = 'pin=jd_testuser;wskey=AAJtest1234567890;';
const OLD_WSCK = 'pin=jd_testuser;wskey=AAJold0000000000;';
const PIN = 'jd_testuser';
const oldEnvs = () => [envRow(7, OLD_WSCK, 'JD_WSCK')];

function config(extra = {}) {
    return { ...FULL_CONFIG, ...extra };
}

function headers(cookie) {
    return { 'User-Agent': JD_UA, Cookie: cookie };
}

test('wskey 变化时新增 JD_WSCK 变量并携带 pin=...;wskey=...;', async () => {
    const qinglong = createQinglongStub({ envs: oldEnvs() });
    const { requests } = await runInSurge('ws', {
        store: config(),
        headers: headers('pt_pin=jd_testuser;wskey=AAJtest1234567890;'),
        qinglong
    });

    const add = requests.find((r) => r.method === 'POST');
    assert.ok(add, '应当发出新增请求');
    const body = JSON.parse(add.body);
    assert.equal(body[0].name, 'JD_WSCK');
    assert.equal(body[0].value, WSCK_VALUE);
});

test('先加后删：新增必须早于删除', async () => {
    const qinglong = createQinglongStub({ envs: oldEnvs() });
    const { requests } = await runInSurge('ws', {
        store: config(),
        headers: headers('pt_pin=jd_testuser;wskey=AAJtest1234567890;'),
        qinglong
    });

    const seq = methodSequence(requests);
    const addIdx = seq.indexOf('POST');
    const delIdx = seq.indexOf('DELETE');
    assert.ok(addIdx !== -1 && delIdx !== -1, '应当既有新增又有删除');
    assert.ok(addIdx < delIdx, `新增必须早于删除（add@${addIdx} delete@${delIdx}）`);
});

test('删除请求体必须是整数数组', async () => {
    const qinglong = createQinglongStub({ envs: oldEnvs() });
    const { requests } = await runInSurge('ws', {
        store: config(),
        headers: headers('pt_pin=jd_testuser;wskey=AAJtest1234567890;'),
        qinglong
    });

    const del = requests.find((r) => r.method === 'DELETE');
    assert.equal(del.body, '[7]');
});

test('新增失败时保留旧变量，不发删除请求', async () => {
    const qinglong = createQinglongStub({ envs: oldEnvs(), addFails: true });
    const { requests, notifications } = await runInSurge('ws', {
        store: config(),
        headers: headers('pt_pin=jd_testuser;wskey=AAJtest1234567890;'),
        qinglong
    });

    assert.ok(!methodSequence(requests).includes('DELETE'));
    assert.ok(notifications.some((n) => n.subtitle.includes('同步失败')));
});

test('新值撞上 unique violation 时跳过清理', async () => {
    const qinglong = createQinglongStub({ envs: oldEnvs(), addDuplicate: true });
    const { requests, notifications } = await runInSurge('ws', {
        store: config(),
        headers: headers('pt_pin=jd_testuser;wskey=AAJtest1234567890;'),
        qinglong
    });

    assert.ok(!methodSequence(requests).includes('DELETE'));
    assert.equal(notifications.length, 0);
});

test('新增失败时不写缓存', async () => {
    const store = config();
    const qinglong = createQinglongStub({ envs: oldEnvs(), addFails: true });
    await runInSurge('ws', {
        store,
        headers: headers('pt_pin=jd_testuser;wskey=AAJtest1234567890;'),
        qinglong
    });

    assert.equal(store[`jd_wskey_cache_${PIN}`], undefined);
});

test('同步成功后写入缓存与时间戳', async () => {
    const store = config();
    const qinglong = createQinglongStub({ envs: oldEnvs() });
    await runInSurge('ws', {
        store,
        headers: headers('pt_pin=jd_testuser;wskey=AAJtest1234567890;'),
        qinglong
    });

    assert.equal(store[`jd_wskey_cache_${PIN}`], WSCK_VALUE);
    assert.ok(Number(store[`jd_wskey_last_update_${PIN}`]) > 0);
});

test('同步锁：已被占用时完全跳过', async () => {
    const store = config({ [`jd_wskey_syncing_${PIN}`]: String(Date.now()) });
    const qinglong = createQinglongStub({ envs: oldEnvs() });
    const { requests } = await runInSurge('ws', {
        store,
        headers: headers('pt_pin=jd_testuser;wskey=AAJtest1234567890;'),
        qinglong
    });

    assert.equal(requests.length, 0);
});

test('同步锁：过期锁不阻塞', async () => {
    const store = config({ [`jd_wskey_syncing_${PIN}`]: String(Date.now() - 120000) });
    const qinglong = createQinglongStub({ envs: oldEnvs() });
    const { requests } = await runInSurge('ws', {
        store,
        headers: headers('pt_pin=jd_testuser;wskey=AAJtest1234567890;'),
        qinglong
    });

    assert.ok(requests.length > 0);
});

test('同步锁：正常结束与失败都释放', async () => {
    const store = config();
    await runInSurge('ws', {
        store,
        headers: headers('pt_pin=jd_testuser;wskey=AAJtest1234567890;'),
        qinglong: createQinglongStub({ envs: oldEnvs() })
    });
    assert.equal(store[`jd_wskey_syncing_${PIN}`], '0');

    const store2 = config();
    await runInSurge('ws', {
        store: store2,
        headers: headers('pt_pin=jd_testuser;wskey=AAJtest1234567890;'),
        qinglong: createQinglongStub({ envs: oldEnvs(), addFails: true })
    });
    assert.equal(store2[`jd_wskey_syncing_${PIN}`], '0');
});

test('凭证包含 & 与 = 时必须 URL 编码', async () => {
    const qinglong = createQinglongStub();
    const { requests } = await runInSurge('ws', {
        store: config(),
        headers: headers('pt_pin=jd_testuser;wskey=AAJtest1234567890;'),
        qinglong
    });

    const tokenReq = requests.find((r) => r.url.includes('/open/auth/token'));
    assert.match(tokenReq.url, /client_id=id%26with%3Dspecials/);
    assert.match(tokenReq.url, /client_secret=sec%26ret%3D%2F%2Bx/);
});

test('值未变化且无重复时不发写请求', async () => {
    const qinglong = createQinglongStub({ envs: [envRow(7, WSCK_VALUE, 'JD_WSCK')] });
    const { requests } = await runInSurge('ws', {
        store: config(),
        headers: headers('pt_pin=jd_testuser;wskey=AAJtest1234567890;'),
        qinglong
    });

    assert.ok(!methodSequence(requests).includes('POST'));
    assert.ok(!methodSequence(requests).includes('DELETE'));
});

test('存在重复行时清理多余项，保留精确匹配那条', async () => {
    const qinglong = createQinglongStub({
        envs: [envRow(7, WSCK_VALUE, 'JD_WSCK'), envRow(8, WSCK_VALUE, 'JD_WSCK')]
    });
    const { requests } = await runInSurge('ws', {
        store: config(),
        headers: headers('pt_pin=jd_testuser;wskey=AAJtest1234567890;'),
        qinglong
    });

    const dels = requests.filter((r) => r.method === 'DELETE');
    assert.equal(dels.length, 1);
    assert.equal(dels[0].body, '[8]');
});

test('账号隔离：不同 pin 的 JD_WSCK 变量互不干扰', async () => {
    const qinglong = createQinglongStub({
        envs: [envRow(7, 'pin=jd_other;wskey=AAJother000000000;', 'JD_WSCK')]
    });
    const { requests } = await runInSurge('ws', {
        store: config(),
        headers: headers('pt_pin=jd_testuser;wskey=AAJtest1234567890;'),
        qinglong
    });

    assert.ok(methodSequence(requests).includes('POST'));
    assert.ok(!methodSequence(requests).includes('DELETE'), '不得删除其他账号的变量');
});

test('跳过非京东 App 的请求', async () => {
    const qinglong = createQinglongStub();
    const { requests } = await runInSurge('ws', {
        store: config(),
        headers: { 'User-Agent': 'Mozilla/5.0 (iPhone)', Cookie: 'pt_pin=jd_testuser;wskey=AAJtest1234567890;' },
        qinglong
    });

    assert.equal(requests.length, 0);
});

test('放行 App 内 H5 的 jdapp; 与新形态 CFNetwork UA', async () => {
    for (const ua of [JD_UA_CFNETWORK, JD_UA_H5]) {
        const qinglong = createQinglongStub();
        const { requests } = await runInSurge('ws', {
            store: config(),
            headers: { 'User-Agent': ua, Cookie: 'pt_pin=jd_testuser;wskey=AAJtest1234567890;' },
            qinglong
        });
        assert.ok(requests.length > 0, `UA ${ua.slice(0, 20)} 应被放行`);
    }
});

test('跳过 guest 与 fake_ 凭证', async () => {
    for (const cookie of ['pt_pin=guest;wskey=AAJtest1234567890;', 'pt_pin=jd_testuser;wskey=fake_123456;']) {
        const qinglong = createQinglongStub();
        const { requests } = await runInSurge('ws', { store: config(), headers: headers(cookie), qinglong });
        assert.equal(requests.length, 0);
    }
});

test('pin 与 wskey 分两次请求出现时正确配对', async () => {
    const store = config();
    // 第一次只有 pin
    await runInSurge('ws', {
        store,
        headers: headers('pt_pin=jd_testuser;'),
        qinglong: createQinglongStub()
    });
    // 第二次只有 wskey
    const qinglong = createQinglongStub();
    await runInSurge('ws', {
        store,
        headers: headers('wskey=AAJtest1234567890;'),
        qinglong
    });

    const add = qinglong.requests.find((r) => r.method === 'POST');
    assert.ok(add, '配对完成后应当新增变量');
    assert.equal(JSON.parse(add.body)[0].value, WSCK_VALUE);
});

test('放行 mars.jd.com 日志上报的 jdmall; UA', async () => {
    // mars.jd.com/log/sdk/v2 的 UA 是 jdmall;iphone;version/16.2.50;...，带 pt_pin，
    // 是配对 pin 的主要来源；被 UA 过滤掉会导致 wskey 永远配不上 pin。
    const store = config();
    const qinglong = createQinglongStub();
    const { requests } = await runInSurge('ws', {
        store,
        headers: { 'User-Agent': 'jdmall;iphone;version/16.2.50;build/171288;', Cookie: 'pt_pin=jd_testuser;' },
        qinglong
    });
    assert.equal(requests.length, 0, '只有 pin 不发同步请求');
    const temp = JSON.parse(store.jd_wskey_temp || '{}');
    assert.equal(temp.pin, 'jd_testuser', 'jdmall; UA 的 pin 必须进入配对缓存');
});

test('配对成功后保留 pin：后续只带 wskey 的请求可复用该 pin 继续配对', async () => {
    const store = config();
    // 1) pin + wskey 同时出现，配对成功
    await runInSurge('ws', {
        store,
        headers: headers('pt_pin=jd_testuser;wskey=AAJtest1234567890;'),
        qinglong: createQinglongStub()
    });
    // 2) 只带 wskey 的新值，应能与保留的 pin 配对
    const qinglong = createQinglongStub();
    await runInSurge('ws', {
        store,
        headers: headers('wskey=AAJsecond0000000000;'),
        qinglong
    });

    const add = qinglong.requests.find((r) => r.method === 'POST');
    assert.ok(add, '第二次仅带 wskey 的请求应复用保留的 pin 完成配对');
    assert.equal(JSON.parse(add.body)[0].value, 'pin=jd_testuser;wskey=AAJsecond0000000000;');
});

test('配对间隔过大时丢弃旧数据，不串号', async () => {
    const store = config({
        jd_wskey_temp: JSON.stringify({ pin: 'jd_other', pinTs: Date.now() - 60000, ts: Date.now() - 60000 })
    });
    const qinglong = createQinglongStub();
    const { requests } = await runInSurge('ws', {
        store,
        headers: headers('wskey=AAJtest1234567890;'),
        qinglong
    });

    assert.equal(requests.length, 0, '超过 40s 配对的旧 pin 必须丢弃');
});

test('间隔内且值未变化时跳过同步', async () => {
    const store = config({
        [`jd_wskey_cache_${PIN}`]: WSCK_VALUE,
        [`jd_wskey_last_update_${PIN}`]: String(Date.now())
    });
    const qinglong = createQinglongStub();
    const { requests } = await runInSurge('ws', {
        store,
        headers: headers('pt_pin=jd_testuser;wskey=AAJtest1234567890;'),
        qinglong
    });

    assert.equal(requests.length, 0);
});

test('值变化可绕过时间间隔', async () => {
    const store = config({
        [`jd_wskey_cache_${PIN}`]: OLD_WSCK,
        [`jd_wskey_last_update_${PIN}`]: String(Date.now())
    });
    const qinglong = createQinglongStub();
    const { requests } = await runInSurge('ws', {
        store,
        headers: headers('pt_pin=jd_testuser;wskey=AAJtest1234567890;'),
        qinglong
    });

    assert.ok(requests.length > 0);
});

test('bypass 标志绕过间隔并在成功后复位', async () => {
    const store = config({ jd_bypass_interval_check: 'true' });
    const qinglong = createQinglongStub();
    await runInSurge('ws', {
        store,
        headers: headers('pt_pin=jd_testuser;wskey=AAJtest1234567890;'),
        qinglong
    });

    assert.equal(store.jd_bypass_interval_check, 'false');
});

test('日志与通知中绝不出现明文 wskey', async () => {
    const qinglong = createQinglongStub({ envs: oldEnvs() });
    const { logs, notifications } = await runInSurge('ws', {
        store: config(),
        headers: headers('pt_pin=jd_testuser;wskey=AAJtest1234567890;'),
        qinglong
    });

    const all = logs.join('\n') + JSON.stringify(notifications);
    assert.ok(!all.includes('AAJtest1234567890'), '明文 wskey 不得出现在日志或通知中');
});

test('只有 wskey 的请求读取共享 pt_pin 缓存完成组合', async () => {
    // sh.jd.com / im-x.jd.com 的 wskey 请求只带 pin_hash 不带 pt_pin，
    // pt_pin 由主脚本在 api.m.jd.com 上写入 jd_last_pt_pin。
    const store = config({
        jd_last_pt_pin: JSON.stringify({ pin: PIN, ts: Date.now() })
    });
    const qinglong = createQinglongStub();
    await runInSurge('ws', {
        store,
        headers: headers('wskey=AAJtest1234567890;pin_hash=-730071870;'),
        qinglong
    });

    const add = qinglong.requests.find((r) => r.method === 'POST');
    assert.ok(add, '应读取共享 pt_pin 与 wskey 组合后同步');
    assert.equal(JSON.parse(add.body)[0].value, WSCK_VALUE);
});

test('共享 pt_pin 缓存超过 5 分钟不再使用', async () => {
    const store = config({
        jd_last_pt_pin: JSON.stringify({ pin: PIN, ts: Date.now() - 301000 })
    });
    const qinglong = createQinglongStub();
    const { requests } = await runInSurge('ws', {
        store,
        headers: headers('wskey=AAJtest1234567890;'),
        qinglong
    });

    assert.equal(requests.length, 0);
});

test('pin_hash 与 pin 一致时正常配对', async () => {
    // pin_hash = Java String.hashCode(pt_pin.toLowerCase())：jd_testuser -> -730071870
    const store = config({
        jd_last_pt_pin: JSON.stringify({ pin: PIN, ts: Date.now() })
    });
    const qinglong = createQinglongStub();
    await runInSurge('ws', {
        store,
        headers: headers('wskey=AAJtest1234567890;pin_hash=-730071870;'),
        qinglong
    });

    const add = qinglong.requests.find((r) => r.method === 'POST');
    assert.ok(add);
    assert.equal(JSON.parse(add.body)[0].value, WSCK_VALUE);
});

test('pin_hash 与 pin 不一致时拒绝配对（切号防串号）', async () => {
    // 缓存里是旧号 jd_testuser 的 pin，本次 wskey 的 pin_hash 属于新号 jd_other(1436195787)
    const store = config({
        jd_last_pt_pin: JSON.stringify({ pin: PIN, ts: Date.now() })
    });
    const qinglong = createQinglongStub();
    const { requests } = await runInSurge('ws', {
        store,
        headers: headers('wskey=AAJtest1234567890;pin_hash=1436195787;'),
        qinglong
    });

    assert.equal(requests.length, 0, 'pin_hash 不匹配时不得把 wskey 配给旧 pin');
});

test('切号后旧号的 stale wskey 不会配给新号 pin', async () => {
    // 已切到新号 jd_other：缓存 pin=jd_other；旧号请求带着 jd_testuser 的 pin_hash 到达
    const store = config({
        jd_last_pt_pin: JSON.stringify({ pin: 'jd_other', ts: Date.now() })
    });
    const qinglong = createQinglongStub();
    const { requests } = await runInSurge('ws', {
        store,
        headers: headers('wskey=AAJtest1234567890;pin_hash=-730071870;'),
        qinglong
    });

    assert.equal(requests.length, 0, '旧号 wskey 与新号 pin 不得配对');
});

test('切号后 wskey 先到：pin 不匹配时保留 wskey，新 pin 到达后配对成功', async () => {
    // 旧号 jd_testuser 的 pin 还在 temp 里，新号 jd_other 的 wskey 先到（pin_hash=1436195787）
    const store = config({
        jd_wskey_temp: JSON.stringify({ pin: PIN, pinTs: Date.now(), ts: Date.now() }),
        jd_last_pt_pin: JSON.stringify({ pin: PIN, ts: Date.now() })
    });
    const q1 = createQinglongStub();
    await runInSurge('ws', {
        store,
        headers: headers('wskey=AAJnew0000000000000;pin_hash=1436195787;'),
        qinglong: q1
    });
    assert.equal(q1.requests.length, 0, '旧 pin 与新号 wskey 不匹配，不得同步');

    // 新号 pin 到达 → 应与保留的 wskey 配对
    const q2 = createQinglongStub();
    await runInSurge('ws', {
        store,
        headers: headers('pt_pin=jd_other;'),
        qinglong: q2
    });
    const add = q2.requests.find((r) => r.method === 'POST');
    assert.ok(add, '新 pin 到达后应与保留的 wskey 配对');
    assert.equal(JSON.parse(add.body)[0].value, 'pin=jd_other;wskey=AAJnew0000000000000;');
});

test('切号后 pin_hash 与共享缓存里的新 pin 对得上：直接用缓存 pin 配对', async () => {
    // temp 里是旧 pin，但共享缓存已由主脚本写成新号 jd_other
    const store = config({
        jd_wskey_temp: JSON.stringify({ pin: PIN, pinTs: Date.now(), ts: Date.now() }),
        jd_last_pt_pin: JSON.stringify({ pin: 'jd_other', ts: Date.now() })
    });
    const qinglong = createQinglongStub();
    await runInSurge('ws', {
        store,
        headers: headers('wskey=AAJnew0000000000000;pin_hash=1436195787;'),
        qinglong
    });
    const add = qinglong.requests.find((r) => r.method === 'POST');
    assert.ok(add);
    assert.equal(JSON.parse(add.body)[0].value, 'pin=jd_other;wskey=AAJnew0000000000000;');
});

test('pin_hash 为负数（有符号 32 位）时仍能正确配对', async () => {
    // 2026-12-25 三号抓包实测：jd_6bf33a5158fa5 -> pin_hash=-1055893681
    const store = config({
        jd_last_pt_pin: JSON.stringify({ pin: 'jd_6bf33a5158fa5', ts: Date.now() })
    });
    const qinglong = createQinglongStub();
    await runInSurge('ws', {
        store,
        headers: headers('wskey=AAJnew0000000000000;pin_hash=-1055893681;'),
        qinglong
    });
    const add = qinglong.requests.find((r) => r.method === 'POST');
    assert.ok(add, '负 pin_hash 应能与同 hash 的 pin 配对');
    assert.equal(JSON.parse(add.body)[0].value, 'pin=jd_6bf33a5158fa5;wskey=AAJnew0000000000000;');
});

test('新号 wskey 先到、旧号 pin 随后到达：不得把新号 wskey 配给旧号 pin', async () => {
    // 抓包时序：26301ms 新号(3) 的 wskey 先出现，27221ms 旧号(2) 的 mars pin 还在流；
    // 直到 29733ms 新号 pin 才到。旧 pin 到达时必须拒绝配对并保留新号 wskey。
    const now = Date.now();
    const store = config({
        jd_wskey_temp: JSON.stringify({
            pin: 'jd_testuser', pinTs: now - 5000,
            wskey: 'AAJnew0000000000000', wskeyTs: now - 1000,
            pinHash: '-1055893681', ts: now - 1000
        }),
        jd_last_pt_pin: JSON.stringify({ pin: 'jd_testuser', ts: now - 5000 })
    });
    const q1 = createQinglongStub();
    await runInSurge('ws', {
        store,
        headers: headers('pt_pin=jd_testuser;'),
        qinglong: q1
    });
    assert.equal(q1.requests.length, 0, '旧号 pin 与新号 wskey 不得配对');

    const q2 = createQinglongStub();
    await runInSurge('ws', {
        store,
        headers: headers('pt_pin=jd_6bf33a5158fa5;'),
        qinglong: q2
    });
    const add = q2.requests.find((r) => r.method === 'POST');
    assert.ok(add, '新号 pin 到达后应与保留的 wskey 配对');
    assert.equal(JSON.parse(add.body)[0].value, 'pin=jd_6bf33a5158fa5;wskey=AAJnew0000000000000;');
});
