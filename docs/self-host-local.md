# 本地自托管版（selfhost-local 分支）

这个分支从 `pre-split-2026-11-25` 取出拆仓前的完整站点源码（页面 + `api/` Worker + 数据），在本地补了三件事：

1. 登录接口改由根目录 `config.json` 的 `apiBase` 决定，不再写死上游地址，也不再使用 `api-config.js`。
2. 新增 `local/server.mjs`：同一端口提供静态站点和 `/api`，复用 `api/worker.js` 的路由与校验，只把 D1 换成 SQLite 文件、把发信换成本地验证码信箱。
3. 增加 `authMode`：本地默认用用户名登录，不需要邮箱验证码；切回 `email` 就恢复邮箱验证码，托管云端时必须用 `email`。

分支直接建在原仓库 `D:\project\cn-math-taxonomy`，不另建工作树；远端是使用者自己的 fork，不会影响上游。

## 启动

需要 Node.js 22 或更新版本（用到内置 `node:sqlite`）。

```bat
启动本地版.cmd
```

或手动：

```bash
node local/server.mjs
```

默认打开 `http://127.0.0.1:8123/`。当前 `authMode` 是 `username`，登录不填邮箱、不发验证码；只有切回 `email` 模式时才用 `http://127.0.0.1:8123/mailbox.html` 查本地验证码。只监听本机回环地址，不对外网开放。

端口固定为 `8123`，和用户原来访问的站点一致。浏览器 localStorage 按「协议 + 主机 + 端口」隔离，换端口会看不到原来的孩子档案、诊断记录和错题本，所以不要随意改端口。

## 当前服务的内容

- `siteRoot` 指向 `dist/`：保留最新题库（4231 个知识点 / 17092 道题）和 4243 个 `kp/` 知识点页面。
- `local/server.mjs` 额外把仓库根目录的 `config.json`、`mailbox.html` 暴露在站点根路径，`dist/` 里不需要再放这两份文件。
- `dist/launch.ps1` 已改为：站点没起时优先运行 `..\local\server.mjs --no-open`，找不到 Node 后端才回退旧的 `serve.py`。
- 页面里的旧 `assets/api-config.js` 引用已删除，`dist/assets/account.js` 改为运行时 `fetch('/config.json')`。

## 配置

前端读根目录 `config.json`（公开，三项）：

```json
{
  "authMode": "username",
  "apiBase": "/api",
  "devMailbox": "/mailbox.html"
}
```

- `authMode`：`username` 本地用户名登录；`email` 邮箱验证码登录。当前是 `username`；托管到云端必须改回 `email`。
- `apiBase`：前端登录 / 同步接口前缀。`/api` 表示同源；也可以填完整地址。
- 留空或删掉 `apiBase`：不显示登录入口，不发任何请求。
- `devMailbox`：邮箱模式下的「本地验证码」链接；用户名模式不显示。
- 改 `config.json` 不用升 `sw.js` 版本：Service Worker 对 `config.json` 直接放行，不缓存；改 `authMode` 后要重启后端。

后端读 `local/config.json`（不通过静态站点暴露）：

```json
{
  "host": "127.0.0.1",
  "port": 8123,
  "siteRoot": "dist",
  "dbFile": "var/local.db",
  "allowedOrigins": ["http://127.0.0.1:8123", "http://localhost:8123"],
  "otpPepper": "cnm-local-pepper-change-me",
  "autoOpenBrowser": true
}
```

- `siteRoot`：静态站点目录，相对仓库根目录；当前是 `dist`。
- `dbFile`：SQLite 文件位置，相对仓库根目录；默认 `var/local.db`，已在 `.gitignore` 里。
- `allowedOrigins`：API 的 CORS 白名单；端口改了就同步改。
- `otpPepper`：本地验证码哈希的盐，改掉后旧验证码失效，不影响已登录会话；用户名模式不用验证码。
- `authMode` 不写在 `local/config.json` 里：后端优先读 `local/config.json` 的 `authMode`，没有就读根目录 `config.json`。只改根目录这一处即可，避免两边不一致。

## 用户名登录（本地默认）

- 登录弹窗只填用户名，不发验证码、不要求邮箱。用户名 2–24 个字符，只能用文字、数字、下划线或短横线。
- 第一次输入新用户名会自动创建，之后用同一个用户名登录；不同用户名在 `users` 表里是不同账号，同步数据按 `user_id` 隔离。
- 用户名只用于区分本机档案，**不是密码**；知道用户名的人在本机就能登录该账号。不要把这个服务暴露到公网，也不要把它当成家长控制/隐私保护。
- 用户名在数据库里用保留前缀存进旧的 `email` 字段（真实邮箱不可能含冒号），这样不用改表结构，云端邮箱模式完全不受影响。
- 切回邮箱模式：把根目录 `config.json` 的 `authMode` 改成 `email`，重启 `node local/server.mjs`；登录弹窗恢复邮箱 + 验证码，验证码在 `/mailbox.html` 查。
- 用户名账号和邮箱账号是两套账号：切换模式不会自动合并，旧数据仍在 `var/local.db`；需要把某个用户名账号迁到邮箱账号时再单独处理。
- 托管到云端必须用 `email`：云端 Worker 的 `AUTH_MODE` 保持 `email`，前端 `config.json` 也设 `email`；否则云端没有邮箱验证和账号找回。

## 数据持久化

- 账号、验证码哈希、会话、六份同步数据都在 `var/local.db`，关掉服务、清除浏览器数据都不会丢。
- 浏览器 `localStorage` 仍是第一份数据；登录后 `assets/sync.js` 会把本地数据合并到服务端，换设备 / 清浏览器后再登录会拉回来。
- 不同邮箱是不同 `users` 行，`sync_data` 按 `user_id + dataset` 分开存，互不覆盖。
- 备份：直接复制 `var/local.db`；恢复时停服务后替换再启动。

## 接口行为（与原 Worker 一致）

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/auth/username` | 仅 `authMode=username`；用户名登录/创建，返回 30 天会话 token |
| POST | `/auth/request-code` | 仅 `authMode=email`；6 位码，10 分钟有效；同邮箱 60 秒冷却、每小时 5 次；同 IP 每小时 20 次 |
| POST | `/auth/verify` | 仅 `authMode=email`；最多试 5 次，成功即作废；返回 30 天会话 token |
| POST | `/auth/logout` | 删除当前会话 |
| GET | `/auth/me` | 当前账号：邮箱模式返回 email，用户名模式返回 username |
| GET | `/sync` | 返回该用户六份数据 |
| PUT | `/sync/<dataset>` | 带 `base_updated_at` 的乐观锁；冲突返回 409 和云端现状 |

数据集：`children`、`records`、`wrongbook`、`finals`、`english`、`activity`。服务端只校验 `payload` 是合法 JSON 字符串，不解析内容。

邮箱模式的验证码和会话令牌只存 SHA-256 哈希；本地发信不联网，验证码写入 `local_mail` 表并在终端打印。用户名模式不生成验证码。

## 清除浏览器数据后的恢复验证

1. 用账号 A 登录（用户名模式填用户名，邮箱模式填邮箱），随便改一条本机数据（例如加一个孩子档案），等右上角显示「已同步」。
2. 浏览器里清空该站点的 localStorage / 站点数据，或换一个浏览器。
3. 重新用账号 A 登录，`/sync` 会拉回服务端数据并写回本机；页面刷新后数据回来。
4. 用账号 B 登录，看到的应是 B 自己的数据。

## 注意

- `local/server.mjs` 复用 `api/worker.js`，所以 Worker 的限流（尤其同 IP 每小时 20 次）也保留；本机所有请求共用 127.0.0.1 这个 IP，频繁测试时可能撞限。
- 只适合本机自用。不要把 `local/` 这套无鉴权信箱接口暴露到公网；`mailbox.html` 和 `/api/mailbox` 没有登录保护。用户名模式同样不是密码保护，不能靠它防别人使用你的电脑。
- 分支数据是 `pre-split-2026-11-25` 的快照；当前实际服务的是 `dist/`（最新数据版本见 `dist/BUILD-INFO.txt`）。要从源码重建 `dist` 时，先确认构建脚本产物仍引用 `config.json` 而不是旧的 `api-config.js`。
- 原线上接口没有被请求过；接口规范来自 tag 里的 `api/worker.js`、`api/lib.js`、`api/schema.sql` 和 `tests/test_api.js`。
