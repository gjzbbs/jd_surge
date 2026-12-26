/**
 * bing_cookie_sync.js 回归测试
 *
 * 锁定不变量：
 *   1. 只抓 rewards.bing.com；cn/www.bing.com 的请求一律忽略
 *   2. Cookie 必须含 .MSA.Auth（未登录的 rewards 请求不得覆盖登录态记录）
 *   3. 账号按 SRCHUID 的 GUID 识别（.MSA.Auth 轮换、_U 两套都不影响），同一账号只占一个 bing_ck_N
 *   4. 同账号已有多条 bing_ck_N 时合并成一条；先加后删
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

const REWARDS_URL = 'https://rewards.bing.com/';
const REWARDS_WELCOME_URL = 'https://rewards.bing.com/welcome?rh=C21C0DC9';
const CN_URL = 'https://cn.bing.com/';
const WWW_URL = 'https://www.bing.com/HPImageArchive.aspx?format=js';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 Edg/126.0.0.0';

const GUID = 'A846A37900FA43319CCC7B3A6BB92BCB';
const GUID_OTHER = 'FFFF1111222233334444555566667777';
const ACCOUNT = `guid:${GUID}`;
const ACCOUNT_PART = `guid_${GUID}`; // cacheKeyPart 把 ':' 换成 '_'
const SRCHUID = `V=2&GUID=${GUID}&dmnchg=1`;
const SRCHUID_OTHER = `V=2&GUID=${GUID_OTHER}&dmnchg=1`;

const UID = '1ldVq8lqucNs3N';
const UID_NEW = '1MSpnb1lB2Fnao';
const UID_OTHER = 'ffffffff111122223333444455556666';

const AUTH = 'QUJDREVGR0hJSktMTU5P';
const AUTH_ROTATED = 'WFlaMTIzNDU2';
const AUTH_OTHER = 'QUJDREVGR0hJSktNTVVW';

const REWARDS_COOKIE = `_U=${UID}; MUID=1A2B3C4D5E6F; .MSA.Auth=${AUTH}; SRCHUID=${SRCHUID}; _SS=SID=ABC`;
// 同一账号：GUID 不变，.MSA.Auth 轮换、_U 变成 App 原生那套
const REWARDS_COOKIE_ROTATED = `_U=${UID_NEW}; MUID=1A2B3C4D5E6F; .MSA.Auth=${AUTH_ROTATED}; SRCHUID=${SRCHUID}; _SS=SID=XYZ`;
const REWARDS_COOKIE_OTHER = `_U=${UID_OTHER}; MUID=999; .MSA.Auth=${AUTH_OTHER}; SRCHUID=${SRCHUID_OTHER}`;

function config(extra = {}) {
    return { ...FULL_CONFIG, ...extra };
}

function bingRow(id, name, value, remarks) {
    return remarks === undefined ? { id, name, value } : { id, name, value, remarks };
}

async function captureRewards(store, qinglong, cookie = REWARDS_COOKIE, url = REWARDS_URL) {
    return runInSurge('bing', {
        store,
        qinglong,
        url,
        headers: { 'User-Agent': UA, Cookie: cookie }
    });
}

async function captureOther(store, qinglong, url, cookie = REWARDS_COOKIE) {
    return runInSurge('bing', {
        store,
        qinglong,
        url,
        headers: { 'User-Agent': UA, Cookie: cookie }
    });
}

test('rewards 抓包：含 .MSA.Auth 即新增 bing_ck_1，Cookie 原样写入', async () => {
    const store = config();
    const qinglong = createQinglongStub({ envs: [] });

    const { requests } = await captureRewards(store, qinglong);
    const add = requests.find((r) => r.method === 'POST');
    assert.ok(add, '应当新增环境变量');

    const payload = JSON.parse(add.body);
    assert.equal(payload[0].name, 'bing_ck_1', '首个账号必须落在 bing_ck_1');
    assert.ok(payload[0].value.includes(`.MSA.Auth=${AUTH}`), '必须保留 .MSA.Auth');
    assert.ok(payload[0].value.includes('_U=' + UID), '必须保留 _U');
    assert.ok(payload[0].value.includes(`SRCHUID=${SRCHUID}`), '必须保留 SRCHUID');
});

test('只抓 rewards.bing.com：cn.bing.com / www.bing.com 的请求被忽略', async () => {
    const store = config();
    const qinglong = createQinglongStub({ envs: [] });

    await captureOther(store, qinglong, CN_URL, `_U=${UID}; .MSA.Auth=${AUTH}; SRCHUID=${SRCHUID}; tifacfaatcs=AAA`);
    await captureOther(store, qinglong, WWW_URL, `_U=${UID}; .MSA.Auth=${AUTH}; SRCHUID=${SRCHUID}`);
    assert.equal(qinglong.requests.length, 0, '非 rewards 主机不得同步');
    assert.equal(store.bing_ck_site_rewards, undefined, '非 rewards 主机不得写抓包记录');
});

test('同账号（SRCHUID GUID 不变）Cookie 轮换：更新 bing_ck_1，不新增 bing_ck_2', async () => {
    const store = config();
    const qinglong = createQinglongStub({
        envs: [bingRow(7, 'bing_ck_1', REWARDS_COOKIE)]
    });

    const { requests } = await captureRewards(store, qinglong, REWARDS_COOKIE_ROTATED);
    const posts = requests.filter((r) => r.method === 'POST');
    assert.equal(posts.length, 1, '只允许一次新增');
    assert.equal(JSON.parse(posts[0].body)[0].name, 'bing_ck_1', '必须复用原变量名，不得落到 bing_ck_2');

    const del = requests.find((r) => r.method === 'DELETE');
    assert.ok(del, '旧值必须被删除');
    assert.equal(del.body, '[7]', 'DELETE /open/envs 要求整数数组');

    const seq = methodSequence(requests);
    assert.ok(seq.indexOf('POST') < seq.indexOf('DELETE'), '新增必须早于删除');
});

test('同账号已有多条 bing_ck_（同 GUID）：合并成一条并清理多余变量', async () => {
    const store = config();
    const qinglong = createQinglongStub({
        envs: [
            bingRow(7, 'bing_ck_1', `_U=${UID}; .MSA.Auth=${AUTH}; SRCHUID=${SRCHUID}`),
            bingRow(8, 'bing_ck_2', `_U=${UID_NEW}; .MSA.Auth=${AUTH_ROTATED}; SRCHUID=${SRCHUID}`)
        ]
    });

    const { requests } = await captureRewards(store, qinglong);
    const posts = requests.filter((r) => r.method === 'POST');
    assert.equal(posts.length, 1, '同一账号只新增一次');
    assert.equal(JSON.parse(posts[0].body)[0].name, 'bing_ck_1', '保留编号最小的变量名');

    const deletes = requests.filter((r) => r.method === 'DELETE').map((r) => r.body);
    assert.deepEqual(deletes.sort(), ['[7]', '[8]'], '旧的同账号变量必须全部删除');
});

test('新账号（不同 GUID）：避开已占用序号，落到 bing_ck_2', async () => {
    const store = config();
    const qinglong = createQinglongStub({
        envs: [bingRow(3, 'bing_ck_1', REWARDS_COOKIE)]
    });

    const { requests } = await captureRewards(store, qinglong, REWARDS_COOKIE_OTHER);
    const add = requests.find((r) => r.method === 'POST');
    assert.ok(add, '应当新增环境变量');
    assert.equal(JSON.parse(add.body)[0].name, 'bing_ck_2', 'bing_ck_1 被占用时新账号应落在 bing_ck_2');
});

test('rewards Cookie 缺 .MSA.Auth（未登录）：不同步', async () => {
    const store = config();
    const qinglong = createQinglongStub({ envs: [] });

    const { requests } = await captureRewards(store, qinglong, `_U=${UID}; MUID=1A2B3C4D5E6F; SRCHUID=${SRCHUID}`);
    assert.equal(requests.length, 0, '缺 .MSA.Auth 的 Cookie 不能同步');
});

test('未登录的 rewards 请求不覆盖已抓到的登录态记录', async () => {
    const store = config();
    const qinglong = createQinglongStub({ envs: [] });

    await captureRewards(store, qinglong, REWARDS_COOKIE);
    const before = store.bing_ck_site_rewards;
    assert.ok(before, '登录态应已记录');

    await captureRewards(store, qinglong, `_U=${UID}; MUID=1A2B3C4D5E6F; SRCHUID=${SRCHUID}`);
    assert.equal(store.bing_ck_site_rewards, before, '未登录请求不得覆盖登录态记录');
});

test('新增失败时保留旧变量，不写缓存', async () => {
    const store = config();
    const qinglong = createQinglongStub({
        envs: [bingRow(7, 'bing_ck_1', `_U=${UID}; .MSA.Auth=${AUTH_ROTATED}; SRCHUID=${SRCHUID}`)],
        addFails: true
    });

    const { requests, notifications } = await captureRewards(store, qinglong);
    assert.ok(!methodSequence(requests).includes('DELETE'), '新增失败后不得删除旧变量');
    assert.ok(notifications.some((n) => n.subtitle.includes('同步失败')), '失败应当通知用户');
    assert.equal(store[`bing_ck_cache_${ACCOUNT_PART}`], undefined, '同步失败不得写缓存');
});

test('备注邮箱命中：GUID 变了也复用原来的 bing_ck_1，并把邮箱写回备注', async () => {
    const store = config();
    const qinglong = createQinglongStub({
        envs: [
            bingRow(7, 'bing_ck_1', REWARDS_COOKIE_OTHER, 'Microsoft Rewards 723458699@qq.com')
        ],
        dashboardEmail: '723458699@qq.com'
    });

    const { requests } = await captureRewards(store, qinglong);
    assert.ok(requests.some((r) => r.url.includes('rewards.bing.com/dashboard')), '必须先取 dashboard 邮箱');

    const posts = requests.filter((r) => r.method === 'POST');
    assert.equal(posts.length, 1, '只允许一次新增');
    const payload = JSON.parse(posts[0].body)[0];
    assert.equal(payload.name, 'bing_ck_1', '备注命中必须沿用 bing_ck_1，不得新建 bing_ck_2');
    assert.equal(payload.remarks, 'Microsoft Rewards 723458699@qq.com');

    const deletes = requests.filter((r) => r.method === 'DELETE').map((r) => r.body);
    assert.deepEqual(deletes, ['[7]'], '旧值必须删除');
});

test('dashboard 取不到邮箱：退回 GUID/_U 匹配', async () => {
    const store = config();
    const qinglong = createQinglongStub({
        envs: [bingRow(7, 'bing_ck_1', REWARDS_COOKIE_ROTATED)],
        dashboardFails: true
    });

    const { requests } = await captureRewards(store, qinglong);
    const posts = requests.filter((r) => r.method === 'POST');
    assert.equal(posts.length, 1, '应当仍然同步');
    assert.equal(JSON.parse(posts[0].body)[0].name, 'bing_ck_1', 'GUID 匹配沿用原变量名');
});

test('同账号同值：无任何写操作，也不打扰用户', async () => {
    const store = config();
    const qinglong = createQinglongStub({
        envs: [bingRow(7, 'bing_ck_1', REWARDS_COOKIE)]
    });

    const { requests, notifications } = await captureRewards(store, qinglong);
    assert.ok(!methodSequence(requests).includes('POST'), '同值不应重复新增');
    assert.ok(!methodSequence(requests).includes('DELETE'), '同值不应删除');
    assert.equal(notifications.length, 0, '无需更新不应打扰用户');
});

test('同步锁：已被占用时跳过全部请求', async () => {
    const store = config({ [`bing_ck_syncing_${ACCOUNT_PART}`]: String(Date.now()) });
    const qinglong = createQinglongStub({ envs: [] });

    await captureRewards(store, qinglong);
    assert.equal(qinglong.requests.length, 0, '并发触发必须在拿锁阶段退出');
});

test('同步成功后释放锁并写缓存', async () => {
    const store = config();
    const qinglong = createQinglongStub({ envs: [] });

    await captureRewards(store, qinglong);
    assert.equal(store[`bing_ck_syncing_${ACCOUNT_PART}`], '0', '锁必须释放');
    assert.ok(store[`bing_ck_cache_${ACCOUNT_PART}`], '成功应写缓存');
    assert.ok(Number(store[`bing_ck_last_update_${ACCOUNT_PART}`]) > 0, '成功应记录时间戳');
});

test('时间间隔内重复抓包：不发任何请求', async () => {
    const store = config();
    const qinglong = createQinglongStub({ envs: [] });

    await captureRewards(store, qinglong);
    const firstCount = qinglong.requests.length;
    assert.ok(firstCount > 0, '首次应当同步');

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

test('welcome 页请求同样触发抓包', async () => {
    const store = config();
    const qinglong = createQinglongStub({ envs: [] });

    const { requests } = await captureRewards(store, qinglong, REWARDS_COOKIE, REWARDS_WELCOME_URL);
    assert.ok(requests.some((r) => r.method === 'POST'), 'welcome 页请求也必须触发同步');
});

test('sgmodule / snippet 的触发正则与脚本一致（只 rewards）', () => {
    const sgmodule = readSource('bingSgmodule');
    const snippet = readSource('bingSnippet');
    const expected = '^https?:\\/\\/rewards\\.bing\\.com\\/';

    assert.ok(sgmodule.includes(expected), 'sgmodule 正则缺失或漂移');
    assert.ok(snippet.includes(expected), 'snippet 正则缺失或漂移');
    assert.ok(sgmodule.includes('hostname = %APPEND% rewards.bing.com'), 'sgmodule MITM 主机名不完整');
    assert.ok(snippet.includes('hostname = rewards.bing.com'), 'snippet 主机名不完整');
    assert.ok(!sgmodule.includes('cn.bing.com'), 'sgmodule 不应再匹配 cn.bing.com');
    assert.ok(!snippet.includes('cn.bing.com'), 'snippet 不应再匹配 cn.bing.com');
});

test('脚本最后一个函数是 Env 适配器', () => {
    const lines = fs.readFileSync(require('node:path').join(__dirname, '..', 'bing_cookie_sync.js'), 'utf8').split(/\r?\n/);
    const envIdx = lines.findIndex((l) => l.startsWith('function Env('));
    assert.notEqual(envIdx, -1, '缺少 Env 适配器');
    assert.ok(lines.slice(envIdx + 1).every((l) => l.trim() === ''), 'Env 适配器必须是最后一行');
});
