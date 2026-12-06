# 本地自托管版（selfhost-local 分支）

这个分支从 `pre-split-2026-11-25` 取出拆仓前的完整站点源码（页面 + `api/` Worker + 数据），在本地补了两件事：

1. 登录接口改由根目录 `config.json` 的 `apiBase` 决定，不再写死上游地址，也不再使用 `api-config.js`。
2. 新增 `local/server.mjs`：同一端口提供静态站点和 `/api`，复用 `api/worker.js` 的路由与校验，只把 D1 换成 SQLite 文件、把发信换成本地验证码信箱。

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

默认打开 `http://127.0.0.1:8123/`，验证码信箱是 `http://127.0.0.1:8123/mailbox.html`。只监听本机回环地址，不对外网开放。

端口固定为 `8123`，和用户原来访问的站点一致。浏览器 localStorage 按「协议 + 主机 + 端口」隔离，换端口会看不到原来的孩子档案、诊断记录和错题本，所以不要随意改端口。

## 当前服务的内容

- `siteRoot` 指向 `dist/`：保留最新题库（4231 个知识点 / 17092 道题）和 4243 个 `kp/` 知识点页面。
- `local/server.mjs` 额外把仓库根目录的 `config.json`、`mailbox.html` 暴露在站点根路径，`dist/` 里不需要再放这两份文件。
- `dist/launch.ps1` 已改为：站点没起时优先运行 `..\local\server.mjs --no-open`，找不到 Node 后端才回退旧的 `serve.py`。
- 页面里的旧 `assets/api-config.js` 引用已删除，`dist/assets/account.js` 改为运行时 `fetch('/config.json')`。

## 配置

前端读根目录 `config.json`（公开，只有两项）：

```json
{
  "apiBase": "/api",
  "devMailbox": "/mailbox.html"
}
```

- `apiBase`：前端登录 / 同步接口前缀。`/api` 表示同源；也可以填完整地址。
- 留空或删掉 `apiBase`：不显示登录入口，不发任何请求。
- `devMailbox`：登录弹窗里「本地验证码」链接；纯本地调试用。
- 改 `config.json` 不用升 `sw.js` 版本：Service Worker 对 `config.json` 直接放行，不缓存。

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
- `otpPepper`：本地验证码哈希的盐，改掉后旧验证码失效，不影响已登录会话。

## 数据持久化

- 账号、验证码哈希、会话、六份同步数据都在 `var/local.db`，关掉服务、清除浏览器数据都不会丢。
- 浏览器 `localStorage` 仍是第一份数据；登录后 `assets/sync.js` 会把本地数据合并到服务端，换设备 / 清浏览器后再登录会拉回来。
- 不同邮箱是不同 `users` 行，`sync_data` 按 `user_id + dataset` 分开存，互不覆盖。
- 备份：直接复制 `var/local.db`；恢复时停服务后替换再启动。

## 接口行为（与原 Worker 一致）

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/auth/request-code` | 6 位码，10 分钟有效；同邮箱 60 秒冷却、每小时 5 次；同 IP 每小时 20 次 |
| POST | `/auth/verify` | 最多试 5 次，成功即作废；返回 30 天会话 token |
| POST | `/auth/logout` | 删除当前会话 |
| GET | `/auth/me` | 当前账号与邮件同意状态 |
| GET | `/sync` | 返回该用户六份数据 |
| PUT | `/sync/<dataset>` | 带 `base_updated_at` 的乐观锁；冲突返回 409 和云端现状 |

数据集：`children`、`records`、`wrongbook`、`finals`、`english`、`activity`。服务端只校验 `payload` 是合法 JSON 字符串，不解析内容。

验证码和会话令牌只存 SHA-256 哈希；本地发信不联网，验证码写入 `local_mail` 表并在终端打印。

## 清除浏览器数据后的恢复验证

1. 用邮箱 A 登录，随便改一条本机数据（例如加一个孩子档案），等右上角显示「已同步」。
2. 浏览器里清空该站点的 localStorage / 站点数据，或换一个浏览器。
3. 重新用邮箱 A 登录，`/sync` 会拉回服务端数据并写回本机；页面刷新后数据回来。
4. 用邮箱 B 登录，看到的应是 B 自己的数据。

## 注意

- `local/server.mjs` 复用 `api/worker.js`，所以 Worker 的限流（尤其同 IP 每小时 20 次）也保留；本机所有请求共用 127.0.0.1 这个 IP，频繁测试时可能撞限。
- 只适合本机自用。不要把 `local/` 这套无鉴权信箱接口暴露到公网；`mailbox.html` 和 `/api/mailbox` 没有登录保护。
- 分支数据是 `pre-split-2026-11-25` 的快照；当前实际服务的是 `dist/`（最新数据版本见 `dist/BUILD-INFO.txt`）。要从源码重建 `dist` 时，先确认构建脚本产物仍引用 `config.json` 而不是旧的 `api-config.js`。
- 原线上接口没有被请求过；接口规范来自 tag 里的 `api/worker.js`、`api/lib.js`、`api/schema.sql` 和 `tests/test_api.js`。
