# 接口配置（JSON 文件，不再用 JS）

本仓的 `dist/` 来自拆仓前的站点存档，原版 `assets/account.js` 把登录 / 同步接口写死为上游作者的服务器。本分支已改成**运行时读取 JSON 配置**，不再加载任何 `api-config.js`。

## 前端配置

站点根目录的 `config.json`：

```json
{
  "authMode": "username",
  "apiBase": "/api",
  "devMailbox": "/mailbox.html"
}
```

- `authMode`：`username` 是本地用户名登录，`email` 是邮箱验证码登录。本地默认 `username`；托管到云端必须改回 `email`。
- `apiBase`：登录 / 同步接口前缀。`/api` 表示同源；也可以填完整地址（如 `https://api.example.com`）。
- 留空、删掉 `apiBase`，或 `config.json` 不存在：页头不显示登录入口，`account.js` 不发请求，`sync.js` 不启动。
- `devMailbox`：邮箱模式下登录弹窗里「本地验证码」的链接；只有本地后端需要，正式部署可删。
- 改完 `config.json` 刷新页面即可生效；Service Worker 对 `config.json` 直接放行，不缓存。本地后端在启动时读取 `authMode`，切换模式后要重启 `local/server.mjs`。

> 当前由 `local/server.mjs` 同时服务 `dist/` 和根目录的 `config.json`，所以**编辑仓库根目录的 `config.json`**，不要去 `dist/` 里找配置文件。若把 `dist/` 单独部署到别的静态服务器，把 `config.json` 放到该站点根目录即可。

## 源码位置

- 长期分支 `selfhost-local` 的源码（`assets/account.js`、`sw.js` 等）同样读 `config.json`。
- `dist/` 是生成产物、被 `.git/info/exclude` 排除，但当前本地版直接服务它，以保留最新题库、4243 个 `kp` 页面和浏览器里已有的孩子档案（同端口 `8123` 的 localStorage）。
- 以后要从源码重建 `dist/`，构建后确认 `assets/account.js` 仍是 JSON 配置版本，并升 `sw.js` 的 `VERSION`。

## 两种登录模式

- **`authMode: "username"`（本地默认）**：登录弹窗只填用户名，不发验证码、不要求邮箱。用户名 2–24 个字符，只能用文字、数字、下划线或短横线；第一次输入会自动创建账号，之后用同一个用户名登录。不同用户名在 SQLite 里是不同用户，同步数据按 `user_id` 隔离。
- **`authMode: "email"`（云端必须）**：登录弹窗要求邮箱，走 `/auth/request-code` + `/auth/verify`，本地版会把验证码写进 `/mailbox.html`，云端会真的发邮件。云端不能使用用户名模式，否则没有邮箱验证和账号找回。
- 用户名模式只做本机档案隔离，**不是密码保护**：知道用户名的人在本机就能登录该账号。只适合自己电脑使用，不要把本地服务开到公网。
- 用户名账号和邮箱账号是两套账号：切换 `authMode` 不会自动合并，旧数据仍在 `var/local.db`；需要迁移时再单独处理。
- 用户名模式下 `/auth/request-code` 和 `/auth/verify` 会返回 404；邮箱模式下 `/auth/username` 返回 404，避免两种模式混用。

## 前端会调用的接口

所有请求为 JSON，登录后带 `Authorization: Bearer <token>`。接口契约与 tag `pre-split-2026-11-25` 的 `api/worker.js` 一致，本地后端直接复用它。

| 方法 | 路径 | 请求 | 成功响应 |
| --- | --- | --- | --- |
| POST | `/auth/username` | `{ "username": "小明" }` | 仅 `authMode=username`；200，`{ "token", "username", "expires_at", "is_new" }` |
| POST | `/auth/request-code` | `{ "email": "..." }` | 仅 `authMode=email`；200，发送 6 位验证码邮件（本地写信箱） |
| POST | `/auth/verify` | `{ "email", "code", "mail_consent", "mkt_consent" }` | 仅 `authMode=email`；200，`{ "token", "email", "expires_at" }` |
| POST | `/auth/logout` | 空 | 作废当前令牌 |
| GET | `/auth/me` | 空 | 当前账号信息（前端未强制调用） |
| GET | `/sync` | 空 | 200，`{ "datasets": { "<name>": { "data", "at", "updated_at" } } }` |
| PUT | `/sync/<name>` | `{ "payload": "{\"v\":1,\"at\":…,\"data\":…}", "base_updated_at": … }` | 200，`{ "updated_at": … }`；版本冲突返回 409 和云端现状 |

数据集名以 `dist/assets/sync.js` 的 `DATASETS` 为准：`children`、`records`、`wrongbook`、`finals`、`english`、`activity`。

## CORS

接口需放行站点实际来源，并暴露 `X-Session-Expires` 响应头（会话滚动续期用）。同源 `/api` 部署不需要额外 CORS；跨域部署时浏览器会先发 `OPTIONS` 预检。

## 安全约定

- 验证码和会话令牌在服务端只存 SHA-256 哈希。
- 验证码 10 分钟有效；同邮箱 60 秒冷却、每小时 5 次，同 IP 每小时 20 次。
- 未登录时前端不请求 `/sync`，本机数据不上传。
