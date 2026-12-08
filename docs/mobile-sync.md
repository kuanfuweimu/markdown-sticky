# 移动端与私有云同步 / Mobile and private cloud sync

## 使用 / Use

当前版本用设备配对授权云端数据，不以 ChatGPT 身份授权。电脑在 **⋯ → Cloud sync → Pair phone** 生成一次性二维码或链接，手机扫码或在 **Cloud sync** 中粘贴链接。配对码有效期 5 分钟且只能使用一次；电脑的 **Paired devices → Disconnect** 撤销设备。电脑需要开启 **Enable cloud sync** 才上传现有便签；手机配对后自动同步。全新发布包不含任何人的连接凭据。

Cloud data now uses device pairing rather than ChatGPT identity. On desktop, **⋯ → Cloud sync → Pair phone** generates a one-time QR code/link. Scan it on mobile or paste it into **Cloud sync**. Codes expire after 5 minutes and work once; **Paired devices → Disconnect** on desktop revokes a device. Enable **Enable cloud sync** on desktop to upload existing notes; mobile sync starts after pairing. Fresh releases contain no personal connection credentials.

**部署状态**：配对后端已经上线；当前托管入口仍有平台的 ChatGPT 登录门禁。完全免账号访问尚未完成，需将应用入口改为无平台登录拦截，同时保留下面的设备数据授权。不要把受服务凭据保护的后端验收当成手机免登录验收。入口开放后，iPhone 可在 Safari 使用 **Share → Add to Home Screen**。

**Deployment status:** the pairing backend is live; the hosting entry still has the platform's ChatGPT login gate. Account-free access remains incomplete until that gate is removed while preserving device authorization for data. Service-authenticated backend tests do not verify an account-free phone flow. Once the entry is accessible, iPhone supports Safari **Share → Add to Home Screen**.

两端共用 Tiptap、层级编号、大纲、思维导图和 Markdown。手机工具栏可横向滚动，并提供缩进/减少缩进；思维导图支持拖动、双指缩放和 + / −。应用切到后台时尝试立即保存。离线打开依赖第一次在线访问时成功缓存完整应用；关闭所有旧窗口后才启用新缓存版本。

Both platforms share Tiptap, hierarchical numbering, outline, mind map and Markdown. The mobile toolbar scrolls horizontally and includes indent/outdent. The mind map supports dragging, pinch zoom and + / −. The app attempts an immediate save when backgrounded. Offline launch requires a complete app-shell cache from a previous online visit. A new cache version activates after all old windows close.

## 数据与冲突 / Data and conflicts

- 桌面保留 UUID `.md` 文件；手机文本使用浏览器本地存储，图片使用 IndexedDB。存储空间不足时会显示保存失败，不把未保存内容标为已保存。不要在导出或同步前清除浏览器站点数据。
- 云端使用 Sites 的 D1 保存带版本号的便签，R2 保存不可覆盖的图片。数据接口只接受桌面管理员密钥或已配对设备令牌，登录 ChatGPT 本身不能读取数据。手机可以撤销本机连接，电脑可以远程撤销手机；撤销不抹除设备已保存的离线副本。本版是单人空间，不提供多个用户各自独立的笔记库。
- 桌面开启后每 15 秒同步；手机在编辑后、回到前台、恢复网络时同步，并在可见时每 15 秒检查。同步需要应用运行，不是操作系统后台常驻服务。
- 并发修改保留远端版本及本地冲突副本，不依据客户端时钟覆盖。上传期间继续输入的文字留待下一轮发送。服务器保留删除标记，旧设备不会恢复已删除便签；删除与修改冲突时保留修改。
- 远端删除的桌面 Markdown 仍留在本机供恢复，但从列表隐藏。手机保留每个被替换便签的一份本地恢复记录；目前没有恢复记录浏览界面。
- 每条云记录最大 900 KB（包含 JSON 编码后的文本与元数据）；图片最大 20 MB。超限内容仍保留本地，并显示同步错误。现有桌面本地限制不变。手机总体文本容量取决于浏览器配额，应用不会静默逐出便签。
- 管理员凭据不在源码、发布包、浏览器脚本或 GitHub 中；手机设备令牌保存在本机浏览器，服务器只存令牌及配对码的 SHA-256 摘要。Windows 使用 Electron safeStorage / DPAPI 加密；不是端到端内容加密。云端保存 Markdown 明文，传输使用 HTTPS。

- Desktop retains UUID `.md` files; mobile stores text in browser local storage and images in IndexedDB. Storage failures remain visible and do not mark unsaved content as saved. Do not clear Site data before exporting or syncing.
- Sites D1 stores versioned notes; R2 stores immutable images. Data APIs accept only the desktop admin key or a paired device token; ChatGPT sign-in alone cannot read data. Mobile can disconnect locally; desktop can revoke mobile access remotely. Revocation does not erase existing offline copies. This is a single-owner vault, not a service with isolated libraries for multiple users.
- Desktop syncs every 15 seconds when enabled. Mobile syncs after edits, on foreground/network recovery and every 15 seconds while visible. The app must be running; this is not an OS background service.
- Concurrent changes retain the remote version and a local conflict copy, without relying on client clocks. Input typed during an upload remains pending. Server tombstones prevent deleted notes returning from old devices. Edits survive a delete/edit conflict.
- Remotely deleted desktop Markdown stays on disk for recovery but is hidden from the library. Mobile keeps one local recovery record per replaced note; a recovery browser is not yet provided.
- Each cloud record is limited to 900 KB, including JSON-encoded content and metadata; each image is limited to 20 MB. Oversized data remains local with a visible sync error. Existing desktop local limits are unchanged. Total mobile text capacity depends on browser quota; notes are never silently evicted.
- Admin credentials are excluded from source, release packages, browser bundles and GitHub. Mobile stores its own token in local browser storage; the server stores only SHA-256 digests of device tokens and pairing codes. Windows uses Electron safeStorage / DPAPI encryption. This is not end-to-end content encryption: the cloud stores plaintext Markdown over HTTPS.

## 部署与配置 / Deployment and configuration

1. 保留现有仓库的桌面构建，运行 `npm run build:mobile` 生成 `mobile-dist/` 和 `dist/server/index.js`。部署 Worker 时使用自己的私有 Sites 项目，将 `.openai/hosting.json` 的项目 ID 改成自己的值，声明 `d1: "DB"`、`r2: "BUCKET"`，应用 `drizzle/` 迁移。
2. 通过 Sites 的环境变量工具设置强随机的 `STICKY_DEVICE_KEY` secret。仅当托管入口仍设平台门禁时，部署验收需要站点服务访问 token；它不参与应用的设备授权。不要把密钥放进配置清单或浏览器代码。
3. 本机源码目录运行 `node scripts/cloud-admin.mjs`。在隐藏输入提示后，通过标准输入传入包含 `action: "configure"`、`root`（安装版的 data 目录）、`url`、`deviceKey`（及受限入口下可选的 `serviceToken`） 的 JSON。脚本不开窗口，通过一次性本机命名管道把凭据交给 Electron 加密，验证加密往返。它不会自动开启同步。
4. 运行 `npm run verify` 执行“构建 → 全部测试 → 三次独立验收”的有界循环，遇到失败立即停止并在 `work/acceptance/` 保留报告。修复后重新运行。`ACCEPTANCE_PASSES` 可设置 1–10 次。
5. `cloud-admin.mjs` 的 `action: "smoke"` 用两个隔离客户端验证真实站点、图片、并发和删除，仅创建合成测试便签并将其标记删除；不读取或上传桌面用户便签。

1. Keep the existing desktop build and run `npm run build:mobile` to generate `mobile-dist/` and `dist/server/index.js`. Deploy to your own owner-private Sites project, replace the project ID in `.openai/hosting.json`, declare `d1: "DB"` and `r2: "BUCKET"`, and apply the `drizzle/` migrations.
2. Set a strong random `STICKY_DEVICE_KEY` secret using the Sites environment tool. A Site service token is needed for deployment checks only while the hosting gateway remains restricted; it is separate from the app's device authorization. Keep both out of manifests and browser code.
3. Run `node scripts/cloud-admin.mjs` from the source checkout. At the hidden input prompt, send JSON through stdin with `action: "configure"`, `root` (the installed app's data directory), `url`, `deviceKey` and optionally `serviceToken` for a restricted gateway. A one-shot local named pipe passes credentials to a windowless Electron process for encryption and round-trip verification. Sync remains disabled.
4. Run `npm run verify` for the bounded build → full suite → three independent acceptance passes loop. It stops on failure and keeps reports under `work/acceptance/`. Fix failures and rerun. `ACCEPTANCE_PASSES` supports 1–10 passes.
5. `cloud-admin.mjs` with `action: "smoke"` verifies the live Site, images, concurrency and deletion with two isolated clients. It creates only synthetic test notes and tombstones them afterwards; it does not read or upload desktop user notes.

## 已验证与限制 / Verification and limits

96 项测试连续通过 3 次；真实受保护站点的设备配对、HTTPS 同步、重复配对与撤销拒绝验证通过。Windows 发布包、版本、必需模块及本机安装后的便签文件哈希已检查。未使用桌面或浏览器 UI 自动化；真实 iPhone/Android 的触控、输入法、系统分享与 Add to Home Screen 尚未实机验收。Windows 构建未签名。开发工具依赖的审计告警未自动进行破坏性升级；生产依赖审计为零已知漏洞。

All 96 tests passed in three consecutive runs. Pairing, HTTPS sync, replay rejection and revocation checks passed on the protected live Site. Windows package version, required modules and post-install note hashes were checked. No desktop/browser UI automation was used. Physical iPhone/Android touch, IME, system sharing and Add to Home Screen remain unverified. The Windows build is unsigned. Development-tool audit warnings were not addressed with breaking upgrades; the production dependency audit reported no known vulnerabilities.
