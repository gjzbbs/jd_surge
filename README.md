# JD Cookie Sync for Surge

自动抓取京东 APP 的 Cookie 并同步到青龙面板，实现京东 Cookie 的自动化管理。

> **本仓库说明**
>
> 这是 [`conversun/jd_surge`](https://github.com/conversun/jd_surge) 的部署 fork。**全部安装链接都指向本仓库的 `main` 分支**，因此本 `main` 上的内容会直接生效。
>
> 本 fork 额外包含了适配京东 2026-09 接口变更的修复（PR [#8](https://github.com/conversun/jd_surge/pull/8)：触发正则不再依赖 URL 里的 `functionId`、UA 放行 `jdapp;` 前缀、新增 `jd_strip_app_open` 开关）。
>
> 若该 PR 合入上游，请把本文所有 `gjzbbs/jd_surge` 换回 `conversun/jd_surge`，或直接从上游仓库重新同步分支，以继续接收上游更新。

## ✨ 功能特性

- 🚀 **自动抓取** - 打开京东 APP 自动抓取最新 Cookie
- 🔑 **WSKEY 自动抓取** - 自动抓取 `wskey` 并同步为青龙变量 `JD_WSCK`
- 🔄 **智能同步** - 自动同步到青龙面板环境变量
- ⏰ **防重复更新** - 默认 30 分钟更新间隔，避免频繁同步
- 👥 **多账号支持** - 自动识别并管理多个京东账号
- 🔐 **安全可靠** - Cookie 本地缓存，敏感信息加密存储

## 📋 前置要求

- iOS 设备已安装 [Surge](https://nssurge.com/)
- 已部署 [青龙面板](https://github.com/whyour/qinglong)
- Surge 已配置 MITM 证书

## 🚀 安装步骤

### 1. 安装 Module

#### 安装主模块（必选）

在 Surge 中添加以下模块：

```
https://raw.githubusercontent.com/gjzbbs/jd_surge/main/jd_cookie_sync.sgmodule
```

在 Quantumult X 的 `[rewrite_remote]` 中添加以下 snippet：

```
[rewrite_remote]

https://raw.githubusercontent.com/gjzbbs/jd_surge/main/jd_cookie_sync.snippet, tag=自动同步京东cookie(qinglong), update-interval=86400, enabled=true
```

#### 安装配置面板（可选）

如需在 Surge 面板中查看配置状态，可安装配置面板模块：

```
https://raw.githubusercontent.com/gjzbbs/jd_surge/main/config_panel.sgmodule
```

如需在 Quantumult X 面板中查看配置状态，可在`[task_local]`中添加：

```
[task_local]

#可进入 设置 -> HTTP请求，在请求列表中手动执行
#如需定时执行，可在设置好时间后，将enabled设置为true

#查看配置信息和状态
0 0 * * * https://raw.githubusercontent.com/gjzbbs/jd_surge/refs/heads/main/Scripts/QuantumultX/smart_check.js, tag=smart-check, enabled=false
# 点击后不会立即清理，需重新启动JD自动替换
0 0 * * * https://raw.githubusercontent.com/gjzbbs/jd_surge/refs/heads/main/Scripts/QuantumultX/clear_cache.js, tag=清理Cookie缓存, enabled=false
# [!慎点!] 删除青龙相关配置参数(ql_url、ql_client_id、ql_client_secret、ql_update_interval等)，清理后需重新配置
0 0 * * * https://raw.githubusercontent.com/gjzbbs/jd_surge/refs/heads/main/Scripts/QuantumultX/clear.js, tag=清理青龙配置参数, enabled=false

```

### 2. 配置青龙面板信息

在 Surge App 中：

1. 点击底部 **"工具"** 标签
2. 选择 **"脚本"** → **"编辑器"**
3. 在编辑器中输入以下代码并执行：

**示例：**

```javascript
// Surge
$persistentStore.write('http://192.168.1.100:5700', 'ql_url');
$persistentStore.write('abc123', 'ql_client_id');
$persistentStore.write('xyz789', 'ql_client_secret');

$done()
```

在 Quantumult X 中：

1. 点击底部 **"构造请求"** 按钮或点击右下角 **"风车"** 按钮进入设置页面，打开 **"HTTP请求"**
2. 点击 **"右下角按钮"** → **"编辑器"**
3. 在编辑器中输入以下代码并执行：

**示例：**

```javascript
// Quantumult X
$prefs.setValueForKey('http://192.168.1.100:5700', 'ql_url');
$prefs.setValueForKey('abc123', 'ql_client_id');
$prefs.setValueForKey('xyz789', 'ql_client_secret');

$done()
```


**参数说明：**

- `ql_url`: 青龙面板地址（如：`http://192.168.1.100:5700` 或 `https://ql.example.com`）
- `ql_client_id`: 青龙应用的 Client ID
- `ql_client_secret`: 青龙应用的 Client Secret


### 3. 获取 Cookie

打开京东 APP，随意浏览商品或进入"我的"页面，脚本会自动抓取 Cookie 并同步到青龙面板。

首次同步成功后会收到通知：

```
✅ 同步成功
账号: your_jd_account
已同步到青龙面板
```

### 4. 获取 WSKEY（JD_WSCK）

模块已内置 `jd_ws_sync.js`，打开京东 APP 后自动从 `sh.jd.com`、`im-x.jd.com`、`mars.jd.com`、`api.m.jd.com` 的请求头中提取 `pin` 与 `wskey`，同步为青龙环境变量 `JD_WSCK`，值格式固定为：

```
pin=jd_xxxx;wskey=AAJxxxx;
```

- `sh.jd.com` / `im-x.jd.com` 的 wskey 请求只带 `pin_hash` 不带 `pt_pin`；主脚本在 `api.m.jd.com/client.action` 上把 `pt_pin` 写入共享键 `jd_last_pt_pin`（5 分钟有效），WSKEY 脚本在只有 wskey 的请求上读它组合
- `pin_hash = Java String.hashCode(pt_pin.toLowerCase())` 的有符号 32 位十进制（实测 `jd_wPejweNafKmx` → `1489701844`、`723458699_m` → `-1389944443`、`jd_6bf33a5158fa5` → `-1055893681`），配对前校验 `pin_hash` 与 `pin` 是否同一账号；切号时丢弃不匹配的 pin 但保留 wskey，等新号的 pin 到达后自动配对
- `pin` 与 `wskey` 分两次请求出现时，脚本用 `jd_wskey_temp` 短时缓存配对（窗口 40s，过期 60s），间隔过大丢弃旧数据防串号
- 所有账号共用变量名 `JD_WSCK`，按 `pin` 区分账号；`pin` 同时兼容 `pt_pin=` 历史格式
- 同步顺序与 Cookie 相同：先新增后删除，脚本中途被杀不会导致账号无变量可用
- 默认 30 分钟更新间隔（`ql_update_interval`），值变化时立即同步


## 🅱️ 必应 / Microsoft Rewards Cookie 同步（bing_ck_1）

同一套青龙配置（`ql_url` / `ql_client_id` / `ql_client_secret`）直接复用，额外装一个模块：

```
https://raw.githubusercontent.com/gjzbbs/jd_surge/main/bing_cookie_sync.sgmodule
```

Quantumult X 用 `bing_cookie_sync.snippet`。抓取流程：

1. 打开 Bing App 或浏览器访问 `https://rewards.bing.com/`（需已登录微软账号）
2. 随便触发一次请求即可：脚本只抓 `rewards.bing.com` 的 Cookie，带 `.MSA.Auth` 就写入青龙 `bing_ck_1`（第二个账号 `bing_ck_2`，最多 50 个）

Cookie 必须含 `.MSA.Auth`（认证字段），缺了不写入；`cn.bing.com` / `www.bing.com` 的请求一律忽略。账号按**青龙备注里的登录邮箱**识别：同步时脚本用抓到的 Cookie 打开 `https://rewards.bing.com/dashboard` 取登录邮箱，写进备注 `Microsoft Rewards <邮箱>`，下次抓包备注命中就复用原来的 `bing_ck_N`（多账号固定占 `bing_ck_1`/`bing_ck_2`）；拿不到邮箱时退回 `SRCHUID` 的 GUID / `_U` 匹配。同一账号只占一个 `bing_ck_N`，同账号多出来的旧变量自动清理。间隔内同值不重复同步，绕过标志 `bing_bypass_interval_check=true` 可强制刷新一次。

## 🔑 获取青龙应用凭证

1. 登录青龙面板
2. 进入 **"系统设置"** → **"应用设置"**
3. 点击 **"新建应用"**
4. 输入应用名称（如：`Surge`），选择权限（需要 **环境变量** 权限）
5. 保存后获得 `Client ID` 和 `Client Secret`

## ⚙️ 可选配置

### 自定义更新间隔

默认更新间隔为 30 分钟（1800 秒），可自定义：

```javascript
// Surge
// 设置为 10 分钟（600 秒）
$persistentStore.write('600', 'ql_update_interval');

$done()

// Quantumult X
// 设置为 10 分钟（600 秒）
$prefs.setValueForKey('600', 'ql_update_interval');

$done()
```

### 去掉 pt_key 的 app_open 前缀（可选）

2026-09 起京东给 `pt_key` 加了 `app_open` 渠道前缀（`pt_key=app_openAAJqskN7...`）。

**默认不做任何处理**——抓到的原值就是京东服务器刚刚接受过的完整凭证，直接同步过去最稳妥。

如果你的签到脚本只认 `AAJ` 开头的经典格式，可以设置开关去掉前缀：

```javascript
// Surge
$persistentStore.write('true', 'jd_strip_app_open');

$done()

// Quantumult X
$prefs.setValueForKey('true', 'jd_strip_app_open');

$done()
```

### 清除配置

如需清除所有配置：

```javascript
// Surge
$persistentStore.write('', 'ql_url');
$persistentStore.write('', 'ql_client_id');
$persistentStore.write('', 'ql_client_secret');
$persistentStore.write('', 'ql_update_interval');

$done()

// Quantumult X
$prefs.setValueForKey('', 'ql_url');
$prefs.setValueForKey('', 'ql_client_id');
$prefs.setValueForKey('', 'ql_client_secret');
$prefs.setValueForKey('', 'ql_update_interval');

$done()
```

## 📱 使用配置面板（可选）

如果安装了 `config_panel.sgmodule`，可在 Surge 面板中：

- **查看配置状态** - 显示当前配置信息
- **配置向导** - 查看配置步骤说明
- **测试连接** - 测试青龙面板连接是否正常

## 🔍 常见问题

### 为什么没有同步？

按顺序排查：

1. **规则有没有命中** —— 这是最重要的一步。QX 打开 **设置 → 重写 → 规则**，点开 `自动同步京东cookie(qinglong)`，看命中数。命中数为 0 说明请求根本没进来，跟青龙配置无关。
2. **改写脚本能不能下载下来** —— 本仓库的脚本通过 `raw.githubusercontent.com` 远程加载。网络不通或该域名不可达时，规则会静默失效且没有任何报错。可以先把 `jd_cookie_sync.js` 另存为本地文件，改写规则改用本地路径验证。
3. **是否真的抓到了 Cookie 但被节流跳过了** —— 默认 30 分钟内不重复同步，脚本在这种情况下会**直接退出、不打任何日志**。想立即强制同步一次，设置一个绕过标志后重新打开京东 App：
   ```javascript
   $prefs.setValueForKey(true, 'jd_bypass_interval_check');  $done()
   ```
4. **配置是否写进了正确的存储** —— QX 用的是 `$prefs`，Surge 用的是 `$persistentStore`，两者互不相通。配错地方会导致脚本读不到 `ql_url`。
5. 确认已启用 MITM 并信任证书，否则 `api.m.jd.com` 的 HTTPS 请求不会被解密拦截。
6. 查看 Surge/QX 日志中是否有错误信息。

> 💡 如果不想逐条排查，可以把仓库里的 `diag_qx.js` 在 QX「设置 → HTTP 请求 → 编辑器」里直接运行，它会一次性检查脚本能否下载、青龙地址能否连通、当前配置是否完整，并用通知回报结果。

### Cookie 多久更新一次？

默认 30 分钟内不会重复同步相同账号，可通过 `ql_update_interval` 自定义。

### 支持多账号吗？

支持。脚本会自动识别不同的京东账号（`pt_pin`），并分别管理。注意青龙面板中所有账号统一写入 `JD_COOKIE`，脚本按 `pt_pin` 区分账号、清理重复行。

### 如何查看同步日志？

在 Surge 中：**首页** → **最近请求** → 找到 `api.m.jd.com` 的请求 → 查看日志。

## 🛡️ 隐私与安全

- Cookie 仅存储在本地 Surge 持久化存储和您的青龙面板中
- 不会上传到任何第三方服务器
- 建议使用 HTTPS 连接青龙面板
- 定期检查并更新 Cookie

## 📄 License

MIT License

## 🙏 致谢

感谢所有为京东自动化脚本做出贡献的开发者。

---

如有问题或建议，欢迎提交 Issue 或 Pull Request。
