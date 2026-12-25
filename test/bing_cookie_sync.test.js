/**
 * bing_cookie_sync.js 回归测试
 *
 * 锁定不变量：
 *   1. 单侧含 .MSA.Auth 即可同步；两侧同账号（authId 或 _U 相等）时合并补充字段
 *   2. Cookie 必须含 .MSA.Auth（tifacfaatcs 不是必需字段，Bing App 流量没有）
 *   3. 环境变量名 bing_ck_1、bing_ck_2 ... 按账号（.MSA.Auth 哈希 / _U）稳定匹配，先加后删
 *   4. 匿名/不完整 Cookie 不得覆盖已抓到的登录态
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const {
    runInSurge,
    createQinglongStub,
    methodSequence,
    readSource,
    FULL_CONFIG
} = require('./helpers/harness');

const CN_URL = 'https://cn.bing.com/';
const REWARDS_URL = 'https://rewards.bing.com/welcome?rh=C21C0DC9';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 Edg/126.0.0.0';

const UID = 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6';
const UID_OTHER = 'ffffffff111122223333444455556666';

const AUTH = 'QUJDREVGR0hJSktMTU5P';
const AUTH_ID = '28404aa8'; // FNV-1a(AUTH)，账号主键
const AUTH_OTHER = 'WFlaMTIzNDU2';
const AUTH_OTHER_ID = '3ce657a4';

// cn.bing.com 一侧带 tifacfaatcs，rewards 一侧带 .MSA.Auth，合并后两者齐全
const CN_COOKIE = `_U=${UID}; MUID=1A2B3C4D5E6F; tifacfaatcs=AAA111; _EDGE_S=mkt=zh-cn; SRCHD=AF=NOFORM`;
const REWARDS_COOKIE = `_U=${UID}; MUID=1A2B3C4D5E6F; .MSA.Auth=${AUTH}; SRCHUID=XYZ999; _SS=SID=ABC`;

const CN_COOKIE_OTHER = `_U=${UID_OTHER}; MUID=999; tifacfaatcs=BBB222; _EDGE_S=mkt=zh-cn`;
const REWARDS_COOKIE_OTHER = `_U=${UID_OTHER}; MUID=999; .MSA.Auth=${AUTH_OTHER}; SRCHUID=QQQ`;

function config(extra = {}) {
    return { ...FULL_CONFIG, ...extra };
}

function bingRow(id, name, value) {
    return { id, name, value };
}

async function captureCn(store, qinglong, cookie = CN_COOKIE) {
    return runInSurge('bing', {
        store,
        qinglong,
        url: CN_URL,
        headers: { 'User-Agent': UA, Cookie: cookie }
    });
}

async function captureRewards(store, qinglong, cookie = REWARDS_COOKIE) {
    return runInSurge('bing', {
        store,
        qinglong,
        url: REWARDS_URL,
        headers: { 'User-Agent': UA, Cookie: cookie }
    });
}

test('两侧同账号抓包：合并 Cookie 并新增 bing_ck_1', async () => {
    const store = config();
    const qinglong = createQinglongStub({ envs: [] });

    await captureCn(store, qinglong);
    assert.equal(qinglong.requests.length, 0, '只有一侧时不得同步');

    const { requests } = await captureRewards(store, qinglong);
    const add = requests.find((r) => r.method === 'POST');
    assert.ok(add, '两侧齐全后应当新增环境变量');

    const payload = JSON.parse(add.body);
    assert.equal(payload[0].name, 'bing_ck_1', '首个账号必须落在 bing_ck_1');
    assert.ok(payload[0].value.includes('tifacfaatcs=AAA111'), '合并值必须保留 tifacfaatcs');
    assert.ok(payload[0].value.includes('.MSA.Auth=QUJDREVGR0hJSktMTU5P'), '合并值必须保留 .MSA.Auth');
    assert.ok(payload[0].value.includes('_U=' + UID), '合并值必须保留 _U');
});

test('两侧 _U 不一致：丢弃较旧一侧，较新一侧（含 .MSA.Auth）照常同步', async () => {
    const store = config();
    const qinglong = createQinglongStub({ envs: [] });

    await captureCn(store, qinglong, CN_COOKIE);
    const { requests } = await captureRewards(store, qinglong, REWARDS_COOKIE_OTHER);

    assert.equal(store.bing_ck_site_cn, '', '较旧的 cn 侧应当被作废');
    const add = requests.find((r) => r.method === 'POST');
    assert.ok(add, '较新一侧带 .MSA.Auth，应当同步');
    const payload = JSON.parse(add.body);
    assert.ok(payload[0].value.includes(`.MSA.Auth=${AUTH_OTHER}`), '写入的必须是较新账号的 Cookie');
    assert.ok(!payload[0].value.includes('tifacfaatcs=AAA111'), '不得把旧账号字段混进来');
});

test('Bing App 双 _U 同 .MSA.Auth：两侧合并并同步', async () => {
    const store = config();
    const qinglong = createQinglongStub({ envs: [] });

    await captureCn(store, qinglong, `_U=1MSpnb1lB2Fnao; MUID=1A2B3C4D5E6F; .MSA.Auth=${AUTH}; SRCHD=AF=NOFORM`);
    const { requests } = await captureRewards(store, qinglong, `_U=1ldVq8lqucNs3N; MUID=1A2B3C4D5E6F; .MSA.Auth=${AUTH}; SRCHUID=XYZ999`);
    const posts = requests.filter((r) => r.method === 'POST');
    assert.ok(posts.length >= 1, '同 .MSA.Auth 应判为同一账号并同步');
    const add = posts[posts.length - 1];
    const payload = JSON.parse(add.body);
    assert.equal(payload[0].name, 'bing_ck_1');
    assert.ok(payload[0].value.includes('SRCHD=AF=NOFORM'), 'cn 侧字段应保留');
    assert.ok(payload[0].value.includes('SRCHUID=XYZ999'), 'rewards 侧字段应保留');
});

test('单侧 .MSA.Auth（无 tifacfaatcs）也同步', async () => {
    const store = config();
    const qinglong = createQinglongStub({ envs: [] });

    const { requests } = await captureRewards(store, qinglong);
    const add = requests.find((r) => r.method === 'POST');
    assert.ok(add, '只带 .MSA.Auth 的 App 流量必须能同步');
    const payload = JSON.parse(add.body);
    assert.equal(payload[0].name, 'bing_ck_1');
    assert.ok(payload[0].value.includes(`.MSA.Auth=${AUTH}`));
});

test('两侧都没有 .MSA.Auth：不同步', async () => {
    const store = config();
    const qinglong = createQinglongStub({ envs: [] });

    await captureCn(store, qinglong, `_U=${UID}; MUID=1A2B3C4D5E6F; tifacfaatcs=AAA111`);
    const { requests } = await captureRewards(store, qinglong, `_U=${UID}; MUID=1A2B3C4D5E6F; tifacfaatcs=AAA111`);

    assert.equal(requests.length, 0, '缺 .MSA.Auth 的 Cookie 不能同步');
});

test('匿名 Cookie（无 tifacfaatcs 且无 .MSA.Auth）不覆盖已抓到的登录态', async () => {
    const store = config();
    const qinglong = createQinglongStub({ envs: [] });

    await captureCn(store, qinglong, CN_COOKIE);
    const before = store.bing_ck_site_cn;
    assert.ok(before, '登录态应已记录');

    await captureCn(store, qinglong, `_U=${UID}; MUID=1A2B3C4D5E6F; _EDGE_S=mkt=zh-cn`);
    assert.equal(store.bing_ck_site_cn, before, '匿名请求不得覆盖登录态记录');
});

test('同一账号已有 bing_ck_1：Cookie 变化时先加后删，DELETE 体为整数数组', async () => {
    const store = config();
    const oldValue = `_U=${UID}; MUID=1A2B3C4D5E6F; tifacfaatcs=OLD; .MSA.Auth=OLD`;
    const qinglong = createQinglongStub({
        envs: [bingRow(7, 'bing_ck_1', oldValue)]
    });

    await captureCn(store, qinglong);
    const { requests } = await captureRewards(store, qinglong);

    const seq = methodSequence(requests);
    const addIdx = seq.indexOf('POST');
    const delIdx = seq.indexOf('DELETE');
    assert.notEqual(addIdx, -1, '应当新增新值');
    assert.notEqual(delIdx, -1, '应当删除旧值');
    assert.ok(addIdx < delIdx, '新增必须早于删除，否则脚本被杀时账号没有 Cookie');

    const del = requests.find((r) => r.method === 'DELETE');
    assert.equal(del.body, '[7]', '青龙 DELETE /open/envs 要求整数数组');

    const add = requests.find((r) => r.method === 'POST');
    assert.equal(JSON.parse(add.body)[0].name, 'bing_ck_1', '更新后变量名必须保持 bing_ck_1');
});

test('新增失败时保留旧变量，不写缓存', async () => {
    const store = config();
    const oldValue = `_U=${UID}; tifacfaatcs=OLD; .MSA.Auth=OLD`;
    const qinglong = createQinglongStub({
        envs: [bingRow(7, 'bing_ck_1', oldValue)],
        addFails: true
    });

    await captureCn(store, qinglong);
    const { requests, notifications } = await captureRewards(store, qinglong);

    assert.ok(!methodSequence(requests).includes('DELETE'), '新增失败后不得删除旧变量');
    assert.ok(notifications.some((n) => n.subtitle.includes('同步失败')), '失败应当通知用户');
    assert.equal(store[`bing_ck_cache_${AUTH_ID}`], undefined, '同步失败不得写缓存');
});

test('新账号避开已占用序号：已有 bing_ck_1 时新增为 bing_ck_2', async () => {
    const store = config();
    const otherRow = bingRow(3, 'bing_ck_1', `_U=${UID_OTHER}; tifacfaatcs=BBB222; .MSA.Auth=WFlaMTIzNDU2`);
    const qinglong = createQinglongStub({ envs: [otherRow] });

    await captureCn(store, qinglong);
    const { requests } = await captureRewards(store, qinglong);

    const add = requests.find((r) => r.method === 'POST');
    assert.ok(add, '应当新增环境变量');
    assert.equal(JSON.parse(add.body)[0].name, 'bing_ck_2', 'bing_ck_1 被占用时新账号应落在 bing_ck_2');
});

test('同账号同值：无任何写操作，也不打扰用户', async () => {
    const store = config();
    const sameValue = `${CN_COOKIE}; .MSA.Auth=QUJDREVGR0hJSktMTU5P; SRCHUID=XYZ999; _SS=SID=ABC`;
    const qinglong = createQinglongStub({
        envs: [bingRow(7, 'bing_ck_1', sameValue)]
    });

    await captureCn(store, qinglong);
    const { requests, notifications } = await captureRewards(store, qinglong);

    assert.ok(!methodSequence(requests).includes('POST'), '同值不应重复新增');
    assert.ok(!methodSequence(requests).includes('DELETE'), '同值不应删除');
    assert.equal(notifications.length, 0, '无需更新不应打扰用户');
});

test('同步锁：已被占用时跳过全部请求', async () => {
    const store = config({ [`bing_ck_syncing_${AUTH_ID}`]: String(Date.now()) });
    const qinglong = createQinglongStub({ envs: [] });

    await captureRewards(store, qinglong);

    assert.equal(qinglong.requests.length, 0, '并发触发必须在拿锁阶段退出');
});

test('同步成功后释放锁并写缓存', async () => {
    const store = config();
    const qinglong = createQinglongStub({ envs: [] });

    await captureRewards(store, qinglong);

    assert.equal(store[`bing_ck_syncing_${AUTH_ID}`], '0', '锁必须释放');
    assert.ok(store[`bing_ck_cache_${AUTH_ID}`], '成功应写缓存');
    assert.ok(Number(store[`bing_ck_last_update_${AUTH_ID}`]) > 0, '成功应记录时间戳');
});

test('时间间隔内重复抓包：不发任何请求', async () => {
    const store = config();
    const qinglong = createQinglongStub({ envs: [] });

    await captureRewards(store, qinglong);
    const firstCount = qinglong.requests.length;
    assert.ok(firstCount > 0, '首次应当同步');

    // 同一份 Cookie 再次触发
    await captureRewards(store, qinglong);
    assert.equal(qinglong.requests.length, firstCount, '间隔内同值不得再发请求');
});

test('绕过标志 bing_bypass_interval_check=true 时强制同步', async () => {
    const store = config({ bing_bypass_interval_check: 'true' });
    const qinglong = createQinglongStub({ envs: [] });

    const { requests } = await captureRewards(store, qinglong);

    assert.ok(requests.length > 0, '绕过标志应触发同步');
    assert.equal(store.bing_bypass_interval_check, 'false', '同步后应清除绕过标志');
});

test('sgmodule / snippet 的触发正则与脚本一致', () => {
    const sgmodule = readSource('bingSgmodule');
    const snippet = readSource('bingSnippet');
    const expected = '^https?:\\/\\/(?:cn\\.bing\\.com|www\\.bing\\.com|rewards\\.bing\\.com)\\/';

    assert.ok(sgmodule.includes(expected), 'sgmodule 正则缺失或漂移');
    assert.ok(snippet.includes(expected), 'snippet 正则缺失或漂移');
    assert.ok(sgmodule.includes('hostname = %APPEND% cn.bing.com, www.bing.com, rewards.bing.com'), 'sgmodule MITM 主机名不完整');
    assert.ok(snippet.includes('hostname = cn.bing.com, www.bing.com, rewards.bing.com'), 'snippet 主机名不完整');
});

test('脚本最后一个函数是 Env 适配器', () => {
    const lines = fs.readFileSync(require('node:path').join(__dirname, '..', 'bing_cookie_sync.js'), 'utf8').split(/\r?\n/);
    const envIdx = lines.findIndex((l) => l.startsWith('function Env('));
    assert.notEqual(envIdx, -1, '缺少 Env 适配器');
    assert.ok(lines.slice(envIdx + 1).every((l) => l.trim() === ''), 'Env 适配器必须是最后一行');
});
