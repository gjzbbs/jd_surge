/**
 * Bing Cookie Sync to Qinglong
 * 只抓 https://rewards.bing.com/ 的 Cookie，同步到青龙面板（bing_ck_1、bing_ck_2 ...）
 *
 * 抓取流程：打开 Bing App 或浏览器访问 https://rewards.bing.com/（登录状态），
 * 抓到带 .MSA.Auth 的 Cookie 即同步。
 *
 * 账号识别：用 rewards dashboard 页面里的登录邮箱（与青龙备注里写的
 * 「Microsoft Rewards <邮箱>」比对，备注命中即认作同一账号）；抓不到邮箱时
 * 退回 SRCHUID 的 GUID / _U 匹配。同一个账号始终复用原来的 bing_ck_N 名字。
 */

const $ = new Env('Bing Cookie Sync');

// ============= 常量定义 =============

const CONFIG_KEYS = {
    URL: 'ql_url',
    CLIENT_ID: 'ql_client_id',
    CLIENT_SECRET: 'ql_client_secret',
    UPDATE_INTERVAL: 'ql_update_interval',
    BYPASS_CHECK: 'bing_bypass_interval_check'
};

// 青龙环境变量名：bing_ck_1、bing_ck_2 ... 最多到 50（rewards 脚本按连续空值 10 个截断）
const ENV_PREFIX = 'bing_ck_';
const ENV_MAX_INDEX = 50;

// 必需字段：.MSA.Auth（登录态认证）
const AUTH_FIELD = '.MSA.Auth';

// rewards dashboard（与 rewards 脚本 get_rewards_points 抓同一页），用于取登录邮箱做备注标记
const DASHBOARD_URL = 'https://rewards.bing.com/dashboard';
const DASHBOARD_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0.0.0 Safari/537.36 Edg/139.0.0.0';
const DASHBOARD_TIMEOUT = 5000;
const EMAIL_RE = /\\?"children\\?"\s*:\s*\\?"([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})\\?"/;
const EMAIL_PLAIN_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
const REMARK_PREFIX = 'Microsoft Rewards ';

const DEFAULT_UPDATE_INTERVAL = 1800; // 默认30分钟
const REQUEST_TIMEOUT = 6000;         // 单次请求超时，必须显著小于 sgmodule 的 timeout=20
const SYNC_LOCK_TTL = 30000;          // 同步锁自动过期时间，需大于脚本最长存活时间

const SITE_REWARDS_KEY = 'bing_ck_site_rewards';

// ============= 配置管理 =============

/**
 * 从持久化存储读取配置
 */
function getConfig() {
    return {
        qlUrl: $.getval(CONFIG_KEYS.URL),
        clientId: $.getval(CONFIG_KEYS.CLIENT_ID),
        clientSecret: $.getval(CONFIG_KEYS.CLIENT_SECRET),
        updateInterval: parseInt($.getval(CONFIG_KEYS.UPDATE_INTERVAL) || String(DEFAULT_UPDATE_INTERVAL))
    };
}

/**
 * 检查配置是否完整
 */
function validateConfig(config) {
    if (!config.qlUrl || !config.clientId || !config.clientSecret) {
        return {
            valid: false,
            message: '⚠️ 配置不完整\n\n请设置以下持久化数据：\n- ql_url: 青龙面板地址\n- ql_client_id: Client ID\n- ql_client_secret: Client Secret'
        };
    }

    if (!config.qlUrl.startsWith('http://') && !config.qlUrl.startsWith('https://')) {
        return {
            valid: false,
            message: '⚠️ 青龙面板地址格式错误\n\n需要以 http:// 或 https:// 开头'
        };
    }

    if (config.qlUrl.endsWith('/')) {
        config.qlUrl = config.qlUrl.slice(0, -1);
    }

    return { valid: true };
}

// ============= Cookie 解析 =============

function getJson(key, defaultValue) {
    const value = $.getval(key);
    if (!value) return defaultValue;
    try {
        return JSON.parse(value);
    } catch (error) {
        $.log(`⚠️ JSON 解析失败 [${key}]: ${error.message || error}`);
        return defaultValue;
    }
}

function setJson(key, value) {
    try {
        return $.setval(JSON.stringify(value), key);
    } catch (error) {
        $.log(`⚠️ JSON 写入失败 [${key}]: ${error.message || error}`);
        return false;
    }
}

/** 只抓 rewards.bing.com：rewards 页面请求携带的 Cookie 就是 rewards 脚本要用的那份 */
function siteFromUrl(url) {
    const match = String(url || '').match(/^https?:\/\/([^/?#]+)/i);
    if (!match) return null;
    const host = match[1].toLowerCase();

    if (/(^|\.)rewards\.bing\.com$/.test(host)) return 'rewards';
    return null;
}

/**
 * 解析 Cookie 头为 name -> value 映射。
 * 值里可能含 '='（.MSA.Auth 等 base64 串），所以只按第一个 '=' 切分。
 */
function parseCookies(header) {
    const map = Object.create(null);
    if (!header) return map;

    const parts = String(header).split(';');
    for (const part of parts) {
        const trimmed = part.trim();
        if (!trimmed) continue;
        const eq = trimmed.indexOf('=');
        if (eq <= 0) continue;
        const name = trimmed.slice(0, eq).trim();
        const value = trimmed.slice(eq + 1).trim();
        if (!name) continue;
        map[name] = value;
    }
    return map;
}

function serializeCookies(map) {
    return Object.keys(map).map((name) => `${name}=${map[name]}`).join('; ');
}

/**
 * 账号标识：优先 SRCHUID 的 GUID——同一账号在 App 原生请求与 WebView 请求里一致；
 * .MSA.Auth 是会轮换的会话令牌（App 原生与 WebView 各一份），_U 也是两套，
 * 用它们当主键会把同一个账号反复当成新账号，产生多个 bing_ck_。
 */
function srchGuid(map) {
    const m = String(map['SRCHUID'] || '').match(/GUID=([0-9A-Fa-f-]+)/);
    return m ? m[1].toUpperCase() : null;
}

function accountIdFromMap(map) {
    const guid = srchGuid(map);
    if (guid) return { id: `guid:${guid}`, field: 'SRCHUID' };
    if (map['_U']) return { id: `u:${map['_U']}`, field: '_U' };
    if (map['MUID']) return { id: `m:${map['MUID']}`, field: 'MUID' };
    return null;
}

function accountIdOfValue(value) {
    const account = accountIdFromMap(parseCookies(value));
    return account ? account.id : null;
}

function uOfValue(value) {
    return parseCookies(value)['_U'] || null;
}

/**
 * rewards 脚本的校验规则：只要求 .MSA.Auth（tifacfaatcs 不是必需字段）
 */
function validateCookieMap(map) {
    const missing = [];
    if (!map[AUTH_FIELD]) missing.push(AUTH_FIELD);
    return { valid: missing.length === 0, missing };
}

function emailOfRemarks(remarks) {
    const m = String(remarks || '').match(EMAIL_PLAIN_RE);
    return m ? m[0].toLowerCase() : null;
}

function remarkFor(email, uid) {
    return `${REMARK_PREFIX}${email || maskUid(uid)}`;
}

/**
 * 用已抓到的 Cookie 请求 rewards dashboard，从页面里取登录邮箱。
 * 邮箱稳定（Cookie 轮换、App/WebView 两套 _U、重登后 GUID 变了都不变），
 * 写进备注当账号标记，下次抓包按备注匹配回原来的 bing_ck_N。
 */
async function fetchAccountEmail(cookie) {
    try {
        const response = await httpRequest({
            url: DASHBOARD_URL,
            headers: {
                'Cookie': cookie,
                'User-Agent': DASHBOARD_UA,
                'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
                'Accept-Language': 'zh-CN,zh-Hans;q=0.9,en;q=0.8'
            },
            _timeout: DASHBOARD_TIMEOUT
        });
        const body = response.body || '';
        const m = body.match(EMAIL_RE) || body.match(EMAIL_PLAIN_RE);
        if (!m) {
            $.log('⚠️ rewards dashboard 未解析到邮箱，退回 GUID/_U 匹配');
            return null;
        }
        return String(m[1] || m[0]).toLowerCase();
    } catch (error) {
        $.log(`⚠️ 读取 rewards 登录邮箱失败，退回 GUID/_U 匹配: ${error.message || error}`);
        return null;
    }
}

function maskUid(uid) {
    const s = String(uid || '');
    if (!s) return '?';
    if (s.length <= 8) return s.slice(0, 2) + '**';
    return s.slice(0, 4) + '**' + s.slice(-4);
}

function cacheKeyPart(uid) {
    return String(uid).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64);
}

function cacheKeys(uid) {
    const part = cacheKeyPart(uid);
    return {
        cookie: `bing_ck_cache_${part}`,
        lastUpdate: `bing_ck_last_update_${part}`,
        lock: `bing_ck_syncing_${part}`
    };
}

// ============= 抓包记录 =============

/**
 * 只记录 rewards.bing.com 的抓包。未登录（无 .MSA.Auth）的请求忽略，
 * 避免把已抓到的登录态覆盖成匿名态。
 */
function recordCapture(site, headers) {
    const cookieHeader = headers['Cookie'] || headers['cookie'];
    if (!cookieHeader) return null;

    const map = parseCookies(cookieHeader);
    if (!map[AUTH_FIELD]) {
        $.log('⏭️ rewards Cookie 无 .MSA.Auth（未登录），跳过');
        return null;
    }

    const account = accountIdFromMap(map);
    if (!account) {
        $.log('⚠️ Cookie 里没有 SRCHUID / _U / MUID，无法识别账号，跳过');
        return null;
    }

    const record = {
        cookie: serializeCookies(map),
        accountId: account.id,
        idField: account.field,
        ts: Date.now()
    };

    setJson(SITE_REWARDS_KEY, record);
    $.log(`🔄 已抓取 [rewards.bing.com] 账号=${maskUid(record.accountId)} (${record.idField})`);
    return record;
}

/** 校验记录并整理成待同步结构 */
function buildReady(record) {
    if (!record || !record.cookie) {
        $.log('⏭️ 无有效抓包，请重新访问 https://rewards.bing.com/');
        return { ready: false };
    }
    const map = parseCookies(record.cookie);
    const check = validateCookieMap(map);
    if (!check.valid) {
        $.log(`⚠️ Cookie 缺少必需字段: ${check.missing.join(', ')}，继续等待登录态抓包`);
        return { ready: false };
    }
    const account = accountIdFromMap(map);
    return {
        ready: true,
        accountId: account ? account.id : '',
        idField: account ? account.field : '',
        uid: map['_U'] || '',
        cookie: serializeCookies(map)
    };
}

// ============= 同步节流与锁 =============

function shouldUpdate(uid, currentCookie, config) {
    const keys = cacheKeys(uid);
    const cachedCookie = $.getval(keys.cookie);
    const lastUpdate = parseInt($.getval(keys.lastUpdate) || '0');
    const bypassFlag = $.getval(CONFIG_KEYS.BYPASS_CHECK);
    const now = Date.now();

    if (bypassFlag === 'true') {
        return { should: true, reason: 'bypass' };
    }

    // Cookie 值变化时立即更新
    if (cachedCookie && cachedCookie !== currentCookie) {
        return { should: true, reason: 'cookie_changed' };
    }

    const intervalMs = config.updateInterval * 1000;
    if (now - lastUpdate < intervalMs) {
        return { should: false, reason: 'interval' };
    }

    return { should: true, reason: 'interval_expired' };
}

function updateCache(uid, cookie) {
    const keys = cacheKeys(uid);
    $.setval(cookie, keys.cookie);
    $.setval(String(Date.now()), keys.lastUpdate);
}

function acquireSyncLock(uid) {
    const key = cacheKeys(uid).lock;
    const heldAt = parseInt($.getval(key) || '0');

    if (heldAt && Date.now() - heldAt < SYNC_LOCK_TTL) {
        return false;
    }

    $.setval(String(Date.now()), key);
    return true;
}

function releaseSyncLock(uid) {
    $.setval('0', cacheKeys(uid).lock);
}

// ============= HTTP 请求封装 =============

function httpRequest(options) {
    const opts = typeof options === 'string' ? { url: options } : options;
    const method = (opts.method || ('body' in opts ? 'post' : 'get')).toLowerCase();
    const timeout = opts._timeout || REQUEST_TIMEOUT;

    if (method !== 'get') {
        opts.method = method.toUpperCase();
    }

    return Promise.race([
        createTimeoutPromise(timeout, opts.url),
        createRequestPromise(opts, method)
    ]);
}

function createTimeoutPromise(timeout, url) {
    return new Promise((_, reject) => {
        setTimeout(() => reject(new Error(`请求超时: ${url}`)), timeout);
    });
}

function createRequestPromise(opts, method) {
    return new Promise((resolve, reject) => {
        const methodFn = method === 'get' ? 'get' : 'post';
        $[methodFn](opts, (error, response, data) => {
            if (error) {
                reject(new Error(typeof error === 'string' ? error : JSON.stringify(error)));
                return;
            }
            if (!response) {
                reject(new Error('无响应'));
                return;
            }
            resolve(response);
        });
    });
}

// ============= 青龙 API 调用 =============

async function callQinglongApi(config, token, endpoint, options = {}) {
    const url = `${config.qlUrl}${endpoint}`;
    const headers = {
        'Content-Type': 'application/json',
        ...(token ? { 'Authorization': `Bearer ${token}` } : {})
    };

    const requestOptions = {
        url,
        headers,
        _respType: 'all',
        ...options
    };

    if (options.body) {
        requestOptions.body = JSON.stringify(options.body);
    }

    const response = await httpRequest(requestOptions);
    return JSON.parse(response.body);
}

async function getQinglongToken(config) {
    // 凭证可能包含 & 或 =，必须编码后再拼进 query string
    const clientId = encodeURIComponent(config.clientId);
    const clientSecret = encodeURIComponent(config.clientSecret);
    const endpoint = `/open/auth/token?client_id=${clientId}&client_secret=${clientSecret}`;

    try {
        const body = await callQinglongApi(config, null, endpoint);

        if (body.code === 200 && body.data?.token) {
            return { success: true, token: body.data.token };
        }

        $.log(`❌ 获取 Token 失败 [${body.code}]: ${body.message || 'Unknown error'}`);
        return { success: false, message: body.message || 'Failed to get token' };
    } catch (error) {
        $.log(`❌ 获取 Token 异常: ${error.message || error}`);
        return { success: false, message: error.message || String(error) };
    }
}

async function getEnvList(config, token) {
    try {
        const body = await callQinglongApi(config, token, `/open/envs?searchValue=${ENV_PREFIX}`);

        if (body.code === 200 && body.data) {
            return { success: true, data: body.data };
        }

        $.log(`❌ 查询环境变量失败 [${body.code}]: ${body.message || 'Unknown error'}`);
        return { success: false, message: body.message || 'Failed to get env list' };
    } catch (error) {
        $.log(`❌ 查询环境变量异常: ${error.message || error}`);
        return { success: false, message: error.message || String(error) };
    }
}

async function deleteEnv(config, token, envId) {
    try {
        const body = await callQinglongApi(config, token, '/open/envs', {
            method: 'DELETE',
            body: [Number(envId)]
        });

        if (body.code === 200) {
            return { success: true };
        }

        $.log(`⚠️ 删除环境变量失败 [${body.code}] (ID=${envId}): ${body.message || 'Unknown error'}`);
        return { success: false, message: body.message || 'Failed to delete env' };
    } catch (error) {
        $.log(`⚠️ 删除环境变量异常 (ID=${envId}): ${error.message || error}`);
        return { success: false, message: error.message || String(error) };
    }
}

async function addEnv(config, token, name, value, remarks) {
    const data = [{
        name,
        value,
        remarks: remarks || `Added by ${$.getEnv()} at ${new Date().toLocaleString()}`
    }];

    try {
        const body = await callQinglongApi(config, token, '/open/envs', { body: data });

        if (body.code === 200) {
            return { success: true };
        }

        // 重复值：新值已存在于别处，按已同步处理
        const isDuplicate = body.errors?.some(
            err => err.type === 'unique violation' && err.path === 'value'
        );

        if (isDuplicate) {
            return { success: true, isDuplicate: true };
        }

        $.log(`❌ 新增环境变量失败 [${body.code}]: ${body.message || 'Unknown error'}`);
        return { success: false, message: body.message || 'Failed to add env' };
    } catch (error) {
        $.log(`❌ 新增环境变量异常: ${error.message || error}`);
        return { success: false, message: error.message || String(error) };
    }
}

// ============= 环境变量同步逻辑 =============

function getEnvId(env) {
    return env._id || env.id;
}

function envIndex(env) {
    const match = /^bing_ck_(\d+)$/.exec(env.name || '');
    return match ? Number(match[1]) : 999999;
}

/** 在 bing_ck_1..50 里挑最小的空闲序号 */
function pickEnvName(bingEnvs) {
    const used = new Set();
    for (const env of bingEnvs) {
        const match = /^bing_ck_(\d+)$/.exec(env.name || '');
        if (match) used.add(Number(match[1]));
    }

    for (let i = 1; i <= ENV_MAX_INDEX; i++) {
        if (!used.has(i)) return `${ENV_PREFIX}${i}`;
    }
    return null;
}

async function deleteEnvsExcept(config, token, envs, excludeId) {
    const targets = envs.filter(env => getEnvId(env) !== excludeId);
    const results = await Promise.all(
        targets.map(env => deleteEnv(config, token, getEnvId(env)))
    );
    const failed = targets.filter((_, i) => !results[i].success);
    if (failed.length > 0) {
        $.log(`⚠️ 清理重复失败 (${failed.length}): ID=${failed.map(e => getEnvId(e)).join(',')}`);
    }
}

async function deleteAllEnvs(config, token, envs) {
    const results = await Promise.all(
        envs.map(env => deleteEnv(config, token, getEnvId(env)))
    );
    const failed = envs.filter((_, i) => !results[i].success);
    if (failed.length > 0) {
        $.log(`⚠️ 删除失败 (${failed.length}/${envs.length}): ID=${failed.map(e => getEnvId(e)).join(',')}`);
    }
    return failed.length === 0;
}

/**
 * 处理同一账号已存在的环境变量（变量名保持不变）：
 * 优先用备注里的邮箱标记认账号，其次 GUID/_U 匹配到的第一顺位（序号最小）。
 */
async function handleExistingEnvs(config, token, existingEnvs, cookie, uid, email) {
    const remarkMatch = email
        ? existingEnvs.find(env => emailOfRemarks(env.remarks) === email)
        : null;
    const byIndex = existingEnvs.slice().sort((a, b) => envIndex(a) - envIndex(b));
    const envName = (remarkMatch || byIndex[0]).name;
    const exactMatch = existingEnvs.find(env => env.value === cookie);

    if (exactMatch && existingEnvs.length === 1) {
        return { success: true, noChange: true };
    }

    if (exactMatch) {
        $.log(`🧹 清理 ${existingEnvs.length - 1} 个重复环境变量 [${maskUid(uid)}]`);
        await deleteEnvsExcept(config, token, existingEnvs, getEnvId(exactMatch));
        return { success: true, noChange: true };
    }

    // 先加后删：顺序不可颠倒——先删后加时脚本若在两步之间被终止会导致该账号没有 Cookie
    $.log(`🔄 Cookie 已变化，更新中 [${maskUid(uid)}] → ${envName}`);
    const addResult = await addEnv(config, token, envName, cookie, remarkFor(email, uid));

    if (!addResult.success) {
        $.log(`⚠️ 新增失败，保留旧环境变量等待重试 [${maskUid(uid)}]`);
        return addResult;
    }

    // isDuplicate 表示新值已被别处占用，本次并未真正写入该账号，删除旧的会导致该账号无变量可用
    if (addResult.isDuplicate) {
        $.log(`⚠️ 新值已存在于其他环境变量，跳过清理 [${maskUid(uid)}]`);
        return addResult;
    }

    await deleteAllEnvs(config, token, existingEnvs);
    return addResult;
}

function clearBypassFlag() {
    if ($.getval(CONFIG_KEYS.BYPASS_CHECK) === 'true') {
        $.setval('false', CONFIG_KEYS.BYPASS_CHECK);
    }
}

/**
 * 判断已有环境变量是否属于当前账号：备注邮箱相等（主）、SRCHUID GUID 相等、_U 相等兜底
 */
function envBelongsTo(env, accountId, uid, email) {
    if (!env) return false;
    if (email && emailOfRemarks(env.remarks) === email) return true;
    if (accountId && accountIdOfValue(env.value) === accountId) return true;
    if (uid && uOfValue(env.value) === uid) return true;
    return false;
}

/**
 * 同步 Cookie 到青龙
 */
async function syncToQinglong(ready) {
    const uid = ready.accountId;
    const accountKey = ready.accountId;
    const cookie = ready.cookie;
    const config = getConfig();

    const updateCheck = shouldUpdate(accountKey, cookie, config);
    if (!updateCheck.should) {
        return;
    }

    const configCheck = validateConfig(config);
    if (!configCheck.valid) {
        $.msg('Bing Cookie Sync', '配置错误', configCheck.message);
        return;
    }

    if (!acquireSyncLock(accountKey)) {
        $.log(`⏭️ 同步进行中，跳过 [${maskUid(uid)}]`);
        return;
    }

    try {
        const email = await fetchAccountEmail(cookie);

        const tokenResult = await getQinglongToken(config);
        if (!tokenResult.success) {
            $.msg('Bing Cookie Sync', '获取 Token 失败', tokenResult.message);
            return;
        }

        const envListResult = await getEnvList(config, tokenResult.token);
        if (!envListResult.success) {
            $.msg('Bing Cookie Sync', '查询环境变量失败', envListResult.message);
            return;
        }

        const bingEnvs = envListResult.data.filter(
            env => typeof env.name === 'string' && env.name.startsWith(ENV_PREFIX)
        );
        const existingEnvs = bingEnvs.filter(env => envBelongsTo(env, accountKey, ready.uid, email));

        let result;

        if (existingEnvs.length > 0) {
            result = await handleExistingEnvs(config, tokenResult.token, existingEnvs, cookie, uid, email);
        } else {
            const envName = pickEnvName(bingEnvs);
            if (!envName) {
                $.log(`❌ ${ENV_PREFIX}1..${ENV_MAX_INDEX} 已满，无法新增 [${maskUid(uid)}]`);
                $.msg('Bing Cookie Sync', '❌ 同步失败', 'bing_ck_1..50 已满');
                return;
            }
            $.log(`➕ 新增账号 [${maskUid(uid)}] → ${envName}`);
            result = await addEnv(config, tokenResult.token, envName, cookie, remarkFor(email, uid));
        }

        if (result.success) {
            updateCache(accountKey, cookie);
            clearBypassFlag();
            if (result.noChange) {
                $.log(`⏭️ 无需更新 [${maskUid(uid)}]`);
            } else if (result.isDuplicate) {
                $.log(`⏭️ 值已存在 [${maskUid(uid)}]`);
            } else {
                $.log(`✅ 同步成功 [${maskUid(uid)}]`);
                $.msg('Bing Cookie Sync', '✅ 同步成功', `账号: ${maskUid(uid)}\n已同步到青龙面板`);
            }
        } else {
            $.log(`❌ 同步失败 [${maskUid(uid)}]: ${result.message}`);
            $.msg('Bing Cookie Sync', '❌ 同步失败', result.message);
        }
    } finally {
        releaseSyncLock(accountKey);
    }
}

// ============= 主函数 =============

(async () => {
    try {
        const headers = $request.headers || {};
        const site = siteFromUrl($request.url);

        if (!site) {
            $.done({});
            return;
        }

        const captured = recordCapture(site, headers);
        if (!captured) {
            $.done({});
            return;
        }

        const ready = buildReady(captured);
        if (!ready.ready) {
            $.done({});
            return;
        }

        await syncToQinglong(ready);
    } catch (error) {
        $.log(`❌ 脚本执行异常: ${error.message || error}`);
        $.msg('Bing Cookie Sync', '脚本执行异常', String(error));
    } finally {
        $.done({});
    }
})();

// ============= 环境适配器 =============
function Env(t, e) { class s { constructor(t) { this.env = t } send(t, e = "GET") { t = "string" == typeof t ? { url: t } : t; let s = this.get; "POST" === e && (s = this.post); const i = new Promise(((e, i) => { s.call(this, t, ((t, s, o) => { t ? i(t) : e(s) })) })); return t.timeout ? ((t, e = 1e3) => Promise.race([t, new Promise(((t, s) => { setTimeout((() => { s(new Error("请求超时")) }), e) }))]))(i, t.timeout) : i } get(t) { return this.send.call(this.env, t) } post(t) { return this.send.call(this.env, t, "POST") } } return new class { constructor(t, e) { this.logLevels = { debug: 0, info: 1, warn: 2, error: 3 }, this.logLevelPrefixs = { debug: "[DEBUG] ", info: "[INFO] ", warn: "[WARN] ", error: "[ERROR] " }, this.logLevel = "info", this.name = t, this.http = new s(this), this.data = null, this.dataFile = "box.dat", this.logs = [], this.isMute = !1, this.isNeedRewrite = !1, this.logSeparator = "\n", this.encoding = "utf-8", this.startTime = (new Date).getTime(), Object.assign(this, e), this.log("", `🔔${this.name}, 开始!`) } getEnv() { return "undefined" != typeof $environment && $environment["surge-version"] ? "Surge" : "undefined" != typeof $environment && $environment["stash-version"] ? "Stash" : "undefined" != typeof module && module.exports ? "Node.js" : "undefined" != typeof $task ? "Quantumult X" : "undefined" != typeof $loon ? "Loon" : "undefined" != typeof $rocket ? "Shadowrocket" : void 0 } isNode() { return "Node.js" === this.getEnv() } isQuanX() { return "Quantumult X" === this.getEnv() } isSurge() { return "Surge" === this.getEnv() } isLoon() { return "Loon" === this.getEnv() } isShadowrocket() { return "Shadowrocket" === this.getEnv() } isStash() { return "Stash" === this.getEnv() } toObj(t, e = null) { try { return JSON.parse(t) } catch { return e } } toStr(t, e = null, ...s) { try { return JSON.stringify(t, ...s) } catch { return e } } getjson(t, e) { let s = e; if (this.getdata(t)) try { s = JSON.parse(this.getdata(t)) } catch { } return s } setjson(t, e) { try { return this.setdata(JSON.stringify(t), e) } catch { return !1 } } getScript(t) { return new Promise((e => { this.get({ url: t }, ((t, s, i) => e(i))) })) } runScript(t, e) { return new Promise((s => { let i = this.getdata("@chavy_boxjs_userCfgs.httpapi"); i = i ? i.replace(/\n/g, "").trim() : i; let o = this.getdata("@chavy_boxjs_userCfgs.httpapi_timeout"); o = o ? 1 * o : 20, o = e && e.timeout ? e.timeout : o; const [r, a] = i.split("@"), n = { url: `http://${a}/v1/scripting/evaluate`, body: { script_text: t, mock_type: "cron", timeout: o }, headers: { "X-Key": r, Accept: "*/*" }, policy: "DIRECT", timeout: o }; this.post(n, ((t, e, i) => s(i))) })).catch((t => this.logErr(t))) } loaddata() { if (!this.isNode()) return {}; { this.fs = this.fs ? this.fs : require("fs"), this.path = this.path ? this.path : require("path"); const t = this.path.resolve(this.dataFile), e = this.path.resolve(process.cwd(), this.dataFile), s = this.fs.existsSync(t), i = !s && this.fs.existsSync(e); if (!s && !i) return {}; { const i = s ? t : e; try { return JSON.parse(this.fs.readFileSync(i)) } catch (t) { return {} } } } } writedata() { if (this.isNode()) { this.fs = this.fs ? this.fs : require("fs"), this.path = this.path ? this.path : require("path"); const t = this.path.resolve(this.dataFile), e = this.path.resolve(process.cwd(), this.dataFile), s = this.fs.existsSync(t), i = !s && this.fs.existsSync(e), o = JSON.stringify(this.data); s ? this.fs.writeFileSync(t, o) : i ? this.fs.writeFileSync(e, o) : this.fs.writeFileSync(t, o) } } lodash_get(t, e, s) { const i = e.replace(/\[(\d+)\]/g, ".$1").split("."); let o = t; for (const t of i) if (o = Object(o)[t], void 0 === o) return s; return o } lodash_set(t, e, s) { return Object(t) !== t || (Array.isArray(e) || (e = e.toString().match(/[^.[\]]+/g) || []), e.slice(0, -1).reduce(((t, s, i) => Object(t[s]) === t[s] ? t[s] : t[s] = Math.abs(e[i + 1]) >> 0 == +e[i + 1] ? [] : {}), t)[e[e.length - 1]] = s), t } getdata(t) { let e = this.getval(t); if (/^@/.test(t)) { const [, s, i] = /^@(.*?)\.(.*?)$/.exec(t), o = s ? this.getval(s) : ""; if (o) try { const t = JSON.parse(o); e = t ? this.lodash_get(t, i, "") : e } catch (t) { e = "" } } return e } setdata(t, e) { let s = !1; if (/^@/.test(e)) { const [, i, o] = /^@(.*?)\.(.*?)$/.exec(e), r = this.getval(i), a = i ? "null" === r ? null : r || "{}" : "{}"; try { const e = JSON.parse(a); this.lodash_set(e, o, t), s = this.setval(JSON.stringify(e), i) } catch (e) { const r = {}; this.lodash_set(r, o, t), s = this.setval(JSON.stringify(r), i) } } else s = this.setval(t, e); return s } getval(t) { switch (this.getEnv()) { case "Surge": case "Loon": case "Stash": case "Shadowrocket": return $persistentStore.read(t); case "Quantumult X": return $prefs.valueForKey(t); case "Node.js": return this.data = this.loaddata(), this.data[t]; default: return this.data && this.data[t] || null } } setval(t, e) { switch (this.getEnv()) { case "Surge": case "Loon": case "Stash": case "Shadowrocket": return $persistentStore.write(t, e); case "Quantumult X": return $prefs.setValueForKey(t, e); case "Node.js": return this.data = this.loaddata(), this.data[e] = t, this.writedata(), !0; default: return this.data && this.data[e] || null } } initGotEnv(t) { this.got = this.got ? this.got : require("got"), this.cktough = this.cktough ? this.cktough : require("tough-cookie"), this.ckjar = this.ckjar ? this.ckjar : new this.cktough.CookieJar, t && (t.headers = t.headers ? t.headers : {}, t && (t.headers = t.headers ? t.headers : {}, void 0 === t.headers.cookie && void 0 === t.headers.Cookie && void 0 === t.cookieJar && (t.cookieJar = this.ckjar))) } get(t, e = (() => { })) { switch (t.headers && (delete t.headers["Content-Type"], delete t.headers["Content-Length"], delete t.headers["content-type"], delete t.headers["content-length"]), t.params && (t.url += "?" + this.queryStr(t.params)), void 0 === t.followRedirect || t.followRedirect || ((this.isSurge() || this.isLoon()) && (t["auto-redirect"] = !1), this.isQuanX() && (t.opts ? t.opts.redirection = !1 : t.opts = { redirection: !1 })), this.getEnv()) { case "Surge": case "Loon": case "Stash": case "Shadowrocket": default: this.isSurge() && this.isNeedRewrite && (t.headers = t.headers || {}, Object.assign(t.headers, { "X-Surge-Skip-Scripting": !1 })), $httpClient.get(t, ((t, s, i) => { !t && s && (s.body = i, s.statusCode = s.status ? s.status : s.statusCode, s.status = s.statusCode), e(t, s, i) })); break; case "Quantumult X": this.isNeedRewrite && (t.opts = t.opts || {}, Object.assign(t.opts, { hints: !1 })), $task.fetch(t).then((t => { const { statusCode: s, statusCode: i, headers: o, body: r, bodyBytes: a } = t; e(null, { status: s, statusCode: i, headers: o, body: r, bodyBytes: a }, r, a) }), (t => e(t && t.error || "UndefinedError"))); break; case "Node.js": let s = require("iconv-lite"); this.initGotEnv(t), this.got(t).on("redirect", ((t, e) => { try { if (t.headers["set-cookie"]) { const s = t.headers["set-cookie"].map(this.cktough.Cookie.parse).toString(); s && this.ckjar.setCookieSync(s, null), e.cookieJar = this.ckjar } } catch (t) { this.logErr(t) } })).then((t => { const { statusCode: i, statusCode: o, headers: r, rawBody: a } = t, n = s.decode(a, this.encoding); e(null, { status: i, statusCode: o, headers: r, rawBody: a, body: n }, n) }), (t => { const { message: i, response: o } = t; e(i, o, o && s.decode(o.rawBody, this.encoding)) })); break } } post(t, e = (() => { })) { const s = t.method ? t.method.toLocaleLowerCase() : "post"; switch (t.body && t.headers && !t.headers["Content-Type"] && !t.headers["content-type"] && (t.headers["content-type"] = "application/x-www-form-urlencoded"), t.headers && (delete t.headers["Content-Length"], delete t.headers["content-length"]), void 0 === t.followRedirect || t.followRedirect || ((this.isSurge() || this.isLoon()) && (t["auto-redirect"] = !1), this.isQuanX() && (t.opts ? t.opts.redirection = !1 : t.opts = { redirection: !1 })), this.getEnv()) { case "Surge": case "Loon": case "Stash": case "Shadowrocket": default: this.isSurge() && this.isNeedRewrite && (t.headers = t.headers || {}, Object.assign(t.headers, { "X-Surge-Skip-Scripting": !1 })), $httpClient[s](t, ((t, s, i) => { !t && s && (s.body = i, s.statusCode = s.status ? s.status : s.statusCode, s.status = s.statusCode), e(t, s, i) })); break; case "Quantumult X": t.method = s, this.isNeedRewrite && (t.opts = t.opts || {}, Object.assign(t.opts, { hints: !1 })), $task.fetch(t).then((t => { const { statusCode: s, statusCode: i, headers: o, body: r, bodyBytes: a } = t; e(null, { status: s, statusCode: i, headers: o, body: r, bodyBytes: a }, r, a) }), (t => e(t && t.error || "UndefinedError"))); break; case "Node.js": let i = require("iconv-lite"); this.initGotEnv(t); const { url: o, ...r } = t; this.got[s](o, r).then((t => { const { statusCode: s, statusCode: o, headers: r, rawBody: a } = t, n = i.decode(a, this.encoding); e(null, { status: s, statusCode: o, headers: r, rawBody: a, body: n }, n) }), (t => { const { message: s, response: o } = t; e(s, o, o && i.decode(o.rawBody, this.encoding)) })); break } } time(t, e = null) { const s = e ? new Date(e) : new Date; let i = { "M+": s.getMonth() + 1, "d+": s.getDate(), "H+": s.getHours(), "m+": s.getMinutes(), "s+": s.getSeconds(), "q+": Math.floor((s.getMonth() + 3) / 3), S: s.getMilliseconds() }; /(y+)/.test(t) && (t = t.replace(RegExp.$1, (s.getFullYear() + "").substr(4 - RegExp.$1.length))); for (let e in i) new RegExp("(" + e + ")").test(t) && (t = t.replace(RegExp.$1, 1 == RegExp.$1.length ? i[e] : ("00" + i[e]).substr(("" + i[e]).length))); return t } queryStr(t) { let e = ""; for (const s in t) { let i = t[s]; null != i && "" !== i && ("object" == typeof i && (i = JSON.stringify(i)), e += `${s}=${i}&`) } return e = e.substring(0, e.length - 1), e } msg(e = t, s = "", i = "", o = {}) { const r = t => { const { $open: e, $copy: s, $media: i, $mediaMime: o } = t; switch (typeof t) { case void 0: return t; case "string": switch (this.getEnv()) { case "Surge": case "Stash": default: return { url: t }; case "Loon": case "Shadowrocket": return t; case "Quantumult X": return { "open-url": t }; case "Node.js": return }case "object": switch (this.getEnv()) { case "Surge": case "Stash": case "Shadowrocket": default: { const r = {}; let a = t.openUrl || t.url || t["open-url"] || e; a && Object.assign(r, { action: "open-url", url: a }); let n = t["update-pasteboard"] || t.updatePasteboard || s; if (n && Object.assign(r, { action: "clipboard", text: n }), i) { let t, e, s; if (i.startsWith("http")) t = i; else if (i.startsWith("data:")) { const [t] = i.split(";"), [, o] = i.split(","); e = o, s = t.replace("data:", "") } else { e = i, s = (t => { const e = { JVBERi0: "application/pdf", R0lGODdh: "image/gif", R0lGODlh: "image/gif", iVBORw0KGgo: "image/png", "/9j/": "image/jpg" }; for (var s in e) if (0 === t.indexOf(s)) return e[s]; return null })(i) } Object.assign(r, { "media-url": t, "media-base64": e, "media-base64-mime": o ?? s }) } return Object.assign(r, { "auto-dismiss": t["auto-dismiss"], sound: t.sound }), r } case "Loon": { const s = {}; let o = t.openUrl || t.url || t["open-url"] || e; o && Object.assign(s, { openUrl: o }); let r = t.mediaUrl || t["media-url"]; return i?.startsWith("http") && (r = i), r && Object.assign(s, { mediaUrl: r }), console.log(JSON.stringify(s)), s } case "Quantumult X": { const o = {}; let r = t["open-url"] || t.url || t.openUrl || e; r && Object.assign(o, { "open-url": r }); let a = t["media-url"] || t.mediaUrl; i?.startsWith("http") && (a = i), a && Object.assign(o, { "media-url": a }); let n = t["update-pasteboard"] || t.updatePasteboard || s; return n && Object.assign(o, { "update-pasteboard": n }), console.log(JSON.stringify(o)), o } case "Node.js": return }default: return } }; if (!this.isMute) switch (this.getEnv()) { case "Surge": case "Loon": case "Stash": case "Shadowrocket": default: $notification.post(e, s, i, r(o)); break; case "Quantumult X": $notify(e, s, i, r(o)); break; case "Node.js": break }if (!this.isMuteLog) { let t = ["", "==============📣系统通知📣=============="]; t.push(e), s && t.push(s), i && t.push(i), console.log(t.join("\n")), this.logs = this.logs.concat(t) } } debug(...t) { this.logLevels[this.logLevel] <= this.logLevels.debug && (t.length > 0 && (this.logs = [...this.logs, ...t]), console.log(`${this.logLevelPrefixs.debug}${t.map((t => t ?? String(t))).join(this.logSeparator)}`)) } info(...t) { this.logLevels[this.logLevel] <= this.logLevels.info && (t.length > 0 && (this.logs = [...this.logs, ...t]), console.log(`${this.logLevelPrefixs.info}${t.map((t => t ?? String(t))).join(this.logSeparator)}`)) } warn(...t) { this.logLevels[this.logLevel] <= this.logLevels.warn && (t.length > 0 && (this.logs = [...this.logs, ...t]), console.log(`${this.logLevelPrefixs.warn}${t.map((t => t ?? String(t))).join(this.logSeparator)}`)) } error(...t) { this.logLevels[this.logLevel] <= this.logLevels.error && (t.length > 0 && (this.logs = [...this.logs, ...t]), console.log(`${this.logLevelPrefixs.error}${t.map((t => t ?? String(t))).join(this.logSeparator)}`)) } log(...t) { t.length > 0 && (this.logs = [...this.logs, ...t]), console.log(`[${this.name}] ${t.map((t => t ?? String(t))).join(this.logSeparator)}`) } logErr(t, e) { switch (this.getEnv()) { case "Surge": case "Loon": case "Stash": case "Shadowrocket": case "Quantumult X": default: this.log("", `❗️${this.name}, 错误!`, e, t); break; case "Node.js": this.log("", `❗️${this.name}, 错误!`, e, void 0 !== t.message ? t.message : t, t.stack); break } } wait(t) { return new Promise((e => setTimeout(e, t))) } done(t = {}) { const e = ((new Date).getTime() - this.startTime) / 1e3; switch (this.log("", `🔔${this.name}, 结束! 🕛 ${e} 秒`), this.log(), this.getEnv()) { case "Surge": case "Loon": case "Stash": case "Shadowrocket": case "Quantumult X": default: $done(t); break; case "Node.js": process.exit(1) } } }(t, e) }
