# 开发日志

## 2027-01-01 — 1.25.0

- Ctrl+K 从便签、工作区和日程窗口打开全局搜索。输入标题、正文或路径片段，点击路径或用方向键和 Enter 跳转。移动端也可从列表、工作区和日程打开搜索。
- 每次打开时根据本地数据计算完整路径。同一笔记的页面和看板路径分别可选，看板定位到列和卡片，Refer 定位到画布中的卡片。
- 归档和只在历史版本中命中的正文以只读方式查看。搜索不会恢复归档、复制笔记或创建额外的同步记录。

## 2027-01-01 — 1.24.1

- 仅将有明确冲突来源、标题一致且没有独立归属的副本收在原稿的 Versions 入口。支持搜索历史文字、只读比对、选择并复制正文。
- 桌面与移动端使用同一规则，Sticky 自动选择和工作区导入列表跳过归并的副本。保留同步记录、附件与原始文件。
- 若原稿缺失、已归档或关联异常，仍可单独找到副本。独立同名笔记互不影响。

## 2027-01-01 — 1.24.0

- 从页面树、看板和兼容文件夹实时计算笔记路径，双重归属以页面树为优先。使用循环保护处理异常父链，保留原 Markdown 和同步格式。
- 将临时便签与归档内容的选择逻辑按分区隔离，覆盖父页移动、搜索、存档、创建及旧文件夹迁移场景。
- 使用合成数据验证 Windows 和移动端构建、编辑器并发保存、工作区及私有同步。

## 2026-12-29 — 1.23.3

复盘用户截图 `Updated from file` 与笔记内容被瞬间回退/压缩的现场时间戳（15:32:09 推 `bc844a9d` 69B -> 15:33:16 推 `850e6976` 110B -> 15:33:19 倒灌回 69B -> 15:34:30 缓存失效后又恢复 110B），定位到决定性根因：Electron `net.fetch` 遵从 GitHub API `Cache-Control: max-age=60`，导致 `GitHubClient.getBranchHead()` 在推送后 60 秒内返回旧 commit SHA，引发 `GitHubSyncEngine` 误判远端变更并将本地笔记降级回旧版。
- 在 `src/github-sync.js` 中强制 `cache: 'no-store'`、`Cache-Control: no-cache, no-store, max-age=0` 与 `?_ts=` 破缓存参数，并加入 `seenCommits` 祖先提交拦截 + `remote.version < base.version` 单调版本防降级双保险。
- 在 `cloud-desktop.cjs` 持久化 `seenCommits`（保留最近 80 条）。
- 在 `style.css` / `workspace.css` 为空父列表项与首子列表补齐行高占位，避免 `1.` 与 `1.1` 挤在同一行。

## 2026-12-29 — 1.23.2

全面排查 MulaNotes 桌面端列表折叠图标不可见与写完后内容被自动覆盖/删除的问题。定位到 4 处根因：
1. `style.css` 与 `workspace.css` 对 `li[data-num].outline-parent > p > .fold-toggle` 使用 `calc(-21px - var(--num-w, 1.6em))`，因 `<p>` 非定位容器导致二次扣减缩进并将折叠箭头推出 `.prose` 左侧裁剪区；现统一修正为 `left: -22px` 并保留折叠态高亮与展开态轻显提示。
2. `DesktopAdapter.readOne()` 调用了不读盘的 `readCached()`，且 `GitHubSyncEngine` 在 `remoteChanged` 命中当前正在编辑的窗口时会用远端旧版直接覆盖磁盘当前文件，触发 `synchronize()` 清空刚写完的文本；现改为 `readOne()` 强制读盘、`apply()` 内容未变不写盘，且对 `isEditing(id)` 活跃窗口采用本地保留 + 远端存冲突副本策略。
3. `renderer.js` 在 `compositionend` 同步调用 `synchronize()`，与 ProseMirror 延迟提交中文输入法文本形成竞态；现延后 340ms 并在 `renderer.js` 与 `workspace.js` 以 ProseMirror `cleanDoc` 不可变文档基线兜底检测未提交 DOM 变更。
4. `preload.cjs` 与 `main.cjs` 补齐 `save` IPC 的 `expectedId` 校验、干净保存排除发送窗口自回声，并为 Workspace 冲突副本保留原 Board/Page 挂载。新增 `test/anti-wipe-and-fold.test.mjs` 回归锁定上述 4 类场景。

## 2026-12-28 — 1.23.1

按优先级修复 1.23.0 独立复查发现的全部 10 组问题（N2 优先，随后 N1、N3–N8、N9–N10）。All notes 列表筛选与桌面/移动自动选取改为仅排除无目录归属的纯 Workspace 条目，不改动任何笔记的文件夹或工作区归属。桌面便签保留 1.22.2 工具栏设计，移动构建注入 `#insertImage` 并更新中英文 README。Refer 勾选待办时即时刷新徽章与行样式，聚焦保护收窄为文本输入；手动检查更新正确展示 `.error` 原因与非安装包可用提示；移除删除最后看板时的默认 Board 自动重建并为桌面看板补齐空态；目录创建前先按大小写不敏感复用规范名（不自动合并已有笔记）。同步补齐移动 Refer 管理、子板同步改名、移动 Board 属性搜索/Select 选项/Pages 管理、移动端单向分享基线哈希自动拉取、源码模式实时标题、窄窗标题栏防溢出、Move page 样式及 PWA 离线字体预缓存。所有验证均使用隔离合成样本与零模拟事件测试（81/81 通过），未操作真实设备触控或真实账号数据。

Fixed all 10 issue groups from the 1.23.0 audit (N2 first, then N1, N3–N8, and N9–N10). All notes filtering and desktop/mobile auto-selection now exclude only pure folderless Workspace items without mutating note ownership. Preserved the 1.22.2 desktop toolbar while injecting `#insertImage` into the mobile Notes build and updating bilingual README docs. Refer to-do checkbox saves now refresh badges and row state immediately while keeping text-input focus protection; manual update checks report real errors; deleting the final board no longer resurrects a default Board and renders a clean empty state; folder creation matches existing names case-insensitively without merging existing notes. Completed mobile Refer board/line/task/tint management and Sub-board rename sync, mobile Board column/option search, Select option creation, Pages removal/deletion, content-hash single-side share pull, Source-mode live titles, narrow titlebar overflow protection, Move page pill styling, and PWA offline font caching. Verified with isolated synthetic, non-simulated tests (81/81 pass); physical touch and live account flows remain untested.

## 2026-12-28 — 1.23.0

延续 1.22.5 的文件夹与看板逻辑和 1.22.2 的工具栏。桌面与移动端共享画布操作，按同步基线识别冲突，链接预览只写回匹配的地址。隔离用例覆盖源码换行、文件夹移除、页面循环、画布冲突、时钟偏差和重载。未执行真机触控或真实账户写入。

Builds on the 1.22.5 folder and board model and the 1.22.2 toolbar. Desktop and mobile share canvas operations. Sync compares the common base, and preview responses must match the current URL. Isolated tests cover line endings, folder removal, page cycles, competing canvas edits, clock skew and reloads. Physical touch input and live account writes were outside these tests.

## 2026-12-28 — 1.22.1

### 中文

按保存与冲突、功能入口、使用体验的顺序检查 40 项。工作区保存队列绑定笔记 ID 和编辑序号，回收操作先检查其他编辑器，再由系统回收。分享提交时携带期望版本，断网后按上一次成功发布的内容摘要重试。日历以内容匹配确认待提交编辑。旧版冲突副本不会再因正文相同被自动隐藏。

独立审查发现聚焦时保护输入会拦住待办行增删。补丁改为先同步保存列表，再只重绘当前卡片并恢复焦点。修复旧看板删除后无法重新挂载便签、连线标签清空和弹窗快捷键冲突。验证包括隔离存储、延迟回包、模拟失败、离线重启、撤销重做与移动版构建。没有操作真实回收站或生产账号。独立分享服务需单独部署。

### English

The 40 checks cover draft safety and conflicts, feature access and usability. Workspace writes track note identity and edit sequence. Recycling checks open editors before calling the OS. Share updates use version preconditions and retry from the last published digest. Mobile calendar acknowledgements compare content. Existing conflict copies remain visible even if their text matches.

An independent review caught a focused-input guard that suppressed task list updates. Commit changes before rebuilding the affected card and restoring focus. Detached notes can be attached again, line labels can be cleared and modal dialogs block canvas shortcuts. Tests use isolated stores, delayed replies, simulated failures, offline restart, undo and redo, and mobile builds. No live recycle or production account test was performed. Share infrastructure deploys separately.

## 2026-12-25 — v1.21.6 — Workspace 侧边栏视觉清理、Source 原地编辑与保存/鉴权加固

- **侧边栏视觉与布局修复（`workspace.html`、`workspace.css`、`src/workspace.js`）**：移除 `REFER` 与 `PAGES` 叶子节点前的 `.navLeafDot` 装饰圆点；将 `#newReferBtn`、`#newBoardBtn`、`#newPageBtn` 及行内 `.navAddChild` / 看板列头 `+` 升级为 `18px` / `15px` 高对比度 SVG 加号图标与 `30px` 热区；用 `.sideBody` 统一承载三组导航并支持垂直滚动，解决看板过多时挤压 `PAGES` 与底边截断的问题；同步替换工具栏 `• ≡` 为 SVG 图标并清理工作台 `·` 分隔符。
- **Workspace Markdown Source 编辑与检测修复（`src/editors.js`、`src/workspace.js`、`workspace.html`）**：`requiresSource()` 检测前先剥离围栏代码块与行内代码，消除技术文章误判只读；在 `NoteEditorPanel` 中新增 `Source` 源码 `<textarea>` 与 `Edit source` / `Preview` 切换，含表格/HTML 笔记可直接在 Workspace 原地编辑与实时同步。
- **数据安全与防误删加固（`main.cjs`、`workspace-preload.cjs`、`src/workspace.js`、`share-service/lib/auth.js`、`share-service/lib/handler.js`）**：引入 `dirtySeq` 避免异步保存期间后续输入被覆盖；冲突保存产生副本时同步更新面板 `noteId`；新增 `ws-save-note-sync` 保证 `beforeunload` 关闭窗口同步落盘；为 `fullDeleteBtn` / `peekDeleteBtn` 增加确认弹窗；将分享服务 Google 登录白名单改为 Fail-Closed 并将密钥比对改为恒定时间比较。

## 2026-12-21 · v1.21.0 · Workspace 新增对齐 Milanote 的 Refer 视觉参考画板 / Milanote-aligned Visual Refer Boards

- **数据层与持久化（`workspace-store.cjs`、`src/browser-workspace.js`）**：在 `workspace.json` 向后兼容地扩展 `referBoards` 字典（支持 `parentId` 嵌套子画板防环校验、`note / link / image / todo / column / board / swatch` 七类卡片、Column 堆叠移入/移出、SVG 连线 `lines` 以及用于撤销重做的 `replaceReferBoardState`），并在桌面端与浏览器端 `importCloudJson()` 中按 `updatedAt` 进行 LWW 合并。
- **外链抓取与系统代理（`refer-preview.cjs`、`main.cjs`、`workspace-preload.cjs`）**：新增独立模块 `refer-preview.cjs`，内置私网/回环 IP 与非 `http(s)` SSRF 拦截、自动读取环境变量与 Windows 注册表 `Internet Settings` 系统代理建立 CONNECT 隧道、超限 HTML 优雅截断解析 OG/Twitter 标签，并将封面图通过 `store.saveImage()` 存入 `data/notes/assets/` 以便离线访问和云同步；IPC 暴露全套 `ws-refer-*` 与 `ws-fetch-link-preview`。
- **云同步图片扩展（`src/github-sync.js`）**：新增 `extractWorkspaceAssets()`，在推送/拉取 `workspace.json` 时自动上传缺失的 Refer 图片资源并通过 `adapter.storeAsset()` 拉回远端图片，确保双端 Refer 情绪板图文完整一致。
- **Milanote 风格自由画布 UI（`src/refer-canvas.js`、`workspace.html`、`workspace.css`、`src/workspace.js`）**：实现纯图标左侧工具栏、双击空白新建 Note、剪贴板粘贴 URL/截图与系统文件拖放多图、Column 拖入/拖出自动堆叠、嵌套子画板面包屑、多选框选、6px 吸附参考线、一键 Tidy 整理、图片灯箱、右键菜单、Windows DPI 友好 `Ctrl+Wheel` 缩放与 40 步 Undo/Redo。
- **隔离验证**：新增 `test/refer.test.mjs`（覆盖数据层、嵌套防环、Column 堆叠、双设备 GitHub 图文同步、SSRF 与代理预览、DOM 结构）；运行 `npm run build`、`npm run build:mobile`、`npm run build:share` 与 `npm test`，全量 **148/148 项测试全部通过**。严格遵守 `AGENTS.md`，未使用桌面或浏览器 UI 自动化，未覆盖用户已安装的 `D:\MulaNotes` 程序目录与个人数据目录。

## 2026-12-20 · v1.20.4 · 下移竖屏主屏幕版的底栏按钮

- 1.20.3 的全屏高度修复保留。对照同尺寸画面，选中块下沿还差约 21 个图像像素，对应约 14 CSS 像素。仅调整独立竖屏的底部内边距，安全区为 34px 时留 26px，大安全区最多借用 8px，无安全区仍留 10px。
- 笔记列表的下边界共用底栏按钮高度和内边距，加上 1px 边线、6px 顶部内边距。用合成安全区验证发布样式的计算结果，实际手势响应和视觉位置仍需真机确认。

## 2026-12-20 · v1.20.3 · 移动端底部留白

- 复现模型采用 874 CSS px 的竖屏、812 px 的可视高度和 62 px 的顶部安全区。按 Antigravity 给出的判定逻辑，仅当主屏应用全宽竖屏、顶部安全区为正且与高度差相符时，才补偿缺失高度。未按某个 iPhone 型号写死像素数。
- 页面外壳与底部导航共用可用高度，键盘单独使用可视窗口的高度和偏移。增加页面恢复、横竖屏切换与键盘收起后的二次测量，移除独立模式强制添加的最低底部留白。
- 回归覆盖缺口存在与不存在、Safari、高度不足的窗口、键盘、横屏及三个标签的共用布局。测试使用合成数据和模拟视口，仍需要真实 iPhone 确认系统合成后的画面。

## 2026-12-20 · v1.20.2 · 看板状态圆点配色调整（进行中绿色 / 已完成灰色） / Update Board status dot colors

- 按用户反馈同步调整桌面端 `workspace.css`（`.statusDot`）与移动端 `web/mobile.css`（`.mStatusDot`）：`status-doing`（In progress）改为 `#3cc47c` 绿色圆点，`status-done`（Done）改为中性灰圆点，保持明暗主题对比清晰；全量 141 项测试通过验收并发布 `v1.20.2` 及自动部署手机端 PWA。
- Updated `.statusDot` (`workspace.css`) and `.mStatusDot` (`web/mobile.css`) so `In progress` uses green (`#3cc47c`) and `Done` uses neutral gray across dark and light themes; verified all 141 tests and released `v1.20.2`.

## 2026-12-20 · v1.20.1 · 修复 iPhone 17 / iOS 独立 PWA 底部裁切与安全区适配 / Fix iPhone 17 iOS standalone PWA bottom clipping & safe-area layout

- 定位 iPhone 17 实机在独立 PWA（`viewport-fit=cover` + `black-translucent`）下底部画面不完整的根因：① `body` 依赖 `height: var(--app-height)`（由 `visualViewport.height` 写入），在 iOS WebKit 独立模式下易与顶部灵动岛/底部 Home Indicator 安全区发生错算并在键盘弹起后残留偏移；② 移动端搜索框/下拉框/文本域使用 `13–15px` 字号会触发 iOS 聚焦自动放大，导致底部被裁切。
- 改为 `html.mobile-app{height:100%;overflow:hidden}` + `.mobile-app body{position:fixed;top:0;right:0;bottom:0;left:0;height:auto}`，在 `src/browser-entry.js` 中仅当 `baseViewportHeight - visualViewport.height > 120` 时激活 `.kb-open` 适配软键盘并在 `focusout` 时复位滚动；同时加固 `.mTabBar` 与 `.mSheetDialog` 的 `safe-area-inset-bottom`（含 `display-mode: standalone` 兜底留白），统一移动端表单控件字号至 `16px` 并加上 `maximum-scale=1`。在 `test/mobile.test.mjs` 新增视口与键盘状态回归测试，全量 141 项测试通过三轮独立验收并发布 `v1.20.1`。
- Fixed bottom clipping on iPhone 17 iOS standalone PWA by switching `.mobile-app body` to `position: fixed; inset: 0; height: auto`, scoping `--kb-height` strictly to active soft-keyboard state (`.kb-open`) with `focusout` reset, hardening Home Indicator `safe-area-inset-bottom` padding for `.mTabBar` and `.mSheetDialog`, and preventing iOS focus zoom via `16px` inputs + `maximum-scale=1`. Added regression test in `test/mobile.test.mjs`; all 141 tests passed 3 acceptance passes and `v1.20.1` was released + deployed to GitHub Pages.

## 2026-12-20 · v1.20.0 · 移动端 PWA 新增 Board 看板与 Calendar 日历视图及双向云同步 / Mobile PWA Board & Calendar views with two-way cloud sync

- **桌面端日历快照与双向编辑同步（`calendar.cjs`）**：
  - 提取 `projectEvents()` / `stripForSnapshot()`，在 `start()`、`signIn()`、`overview()`、`updateEventContent()` 中维护前后 120 天（-30d ~ +90d）的 Google Calendar 投影快照 `eventsSnapshot`（仅含 `id/title/start/end/description/editable/linked`，排除参与者与 OAuth 令牌），仅在日程集合发生实际变化时写入 `calendar-sync.json` 并触发云同步。
  - 在 `calendar-sync.json` 增设 `pendingContentEdits` 字段，桌面端拉取到移动端编辑的日程正文后自动调用 `flushPendingContentEdits()` 写回 Google Calendar 并清理队列，避免移动端直接调用存在 CORS 限制的 `oauth2.googleapis.com/token` 接口，同时保证无 VPN / 离线环境下也能秒开日历。
- **浏览器端数据层与 GitHub 扩展同步（`src/browser-workspace.js`、`src/browser-calendar.js`、`src/browser-store.js`、`src/browser-entry.js`）**：
  - 新增纯浏览器端 `BrowserWorkspace`（与桌面端 `workspace-store.cjs` 保持相同 schema 与按 `updatedAt` 的 LWW 合并语义，且首次未同步前不生成本地 `default-board` 防止覆盖桌面数据）与 `BrowserCalendar`（融合 `eventsSnapshot` 与 `links`，支持离线展示与 `pendingContentEdits` 排队写回）。
  - 在 `BrowserStore` 打通 `extraFiles()` / `applyExtraFile()`，接入 `GitHubSyncEngine` 原子提交，同时在 `window.notes.list()` 标注 `inWorkspace` 与桌面端保持一致。
- **移动端 Board / Pages / Calendar 视图与样式（`src/mobile-views.js`、`web/mobile.css`、`src/renderer.js`）**：
  - 新增底部三标签 Liquid Glass 导航栏（`Notes` / `Board` / `Calendar`）、看板列快速跳转与横向吸附滑动列、卡片详情与一键切列/改属性弹层、Pages 树与返回横条，以及日历 Agenda / Day / 3 Days 视图（复用 `src/schedule-layout.js`）与日程详情编辑弹层。
  - 在 `test/mobile.test.mjs` 新增桌面 ↔ GitHub ↔ 移动端完整双向闭环集成测试，全量 140 项测试通过三轮独立验收（`npm run verify`），构建并发布 Windows x64 包（`v1.20.0`）及推送自动触发 GitHub Pages 移动端 PWA 更新。未通过桌面或浏览器 UI 自动化操作实机窗口。
- **Desktop Calendar snapshot sync & mobile PWA Board/Calendar views**:
  - Extended `calendar.cjs` with a rolling 120-day `eventsSnapshot` (excluding attendees and OAuth secrets) and `pendingContentEdits` queue flushed to Google Calendar on Desktop sync, avoiding browser CORS constraints on Google's token endpoint and enabling instant offline/no-VPN viewing on mobile.
  - Added `src/browser-workspace.js`, `src/browser-calendar.js`, and `src/mobile-views.js`, wired `extraFiles`/`applyExtraFile` into `BrowserStore` and `src/browser-entry.js`, and styled the mobile iOS Liquid Glass bottom tab bar, swipeable Kanban boards, nested Pages, and Agenda/Day/3-Days Calendar in `web/mobile.css`.
  - Added end-to-end Desktop ↔ GitHub ↔ Mobile Board/Pages/Calendar sync test in `test/mobile.test.mjs`; all 140 tests passed 3 consecutive acceptance passes, Windows x64 archive was verified without `data/`, and GitHub Release `v1.20.0` + GitHub Pages mobile PWA deploy were triggered. No desktop or browser UI automation was used.

## 2026-12-19 · v1.19.0 · 日历日程正文双向同步与工作台顶栏 UI 修复 / Two-way Calendar event content & Workspace topbar UI fix

- **日历日程正文双向同步**：
  - 扩展 `google-calendar.cjs` 的 `overview` 字段请求包含 `description`、`etag`、`organizer(self)`、`locked`、`eventType`，新增 `updateDescription()`（`PATCH /calendars/primary/events/{id}`）；在 `calendar.cjs` 增加 `updateEventContent()`（限制 8000 字符以内、412 冲突自动重试）并保持隐藏 `attendees`。
  - 精简 `schedule.html` / `schedule-preload.cjs` / `main.cjs` / `src/schedule.js`：移除 `Open in Google ↗` 与 `open-google` IPC，在日程弹窗加入 `#eventContent` 与 `#saveContent`（`Ctrl+S` / `Ctrl+Enter`），后台轮询刷新时不覆盖正在编辑的草稿。
- **工作台顶栏重叠 UI 修复**：
  - 定位用户截图中 `KUANFU Tasks` 与 `Group / Status` 重叠且看板右侧错误出现 `Mind map` / `Pop out Sticky` / `+ Subpage` 的根因：`workspace.css` 缺少 `[hidden]{display:none !important}`，导致 `.topControls{display:flex}` 覆盖浏览器原生 `[hidden]` 规则，使 `#boardControls` 与 `#pageControls` 同时渲染并把 `.topContext` 挤压至 `.boardTitleInput` 的 `min-width:120px` 以下发生绘制重叠。
  - 在 `workspace.css` 补齐 `[hidden]{display:none !important}` 并将 `.boardTitleInput` 改为 `width:100%;min-width:0;overflow:hidden;text-overflow:ellipsis`，同时在 `test/workspace.test.mjs` 与 `test/schedule.test.mjs` 新增回归测试。
- **Two-way Calendar event content & Workspace topbar fix**:
  - Extended `google-calendar.cjs` (`description`, `etag`, `organizer(self)`, `locked`, `eventType`, and `updateDescription()`) and `calendar.cjs` (`updateEventContent()` with 412 retry while keeping `attendees` excluded); removed `Open in Google ↗` and wired editable `#eventContent` + `Save` (`Ctrl+S`/`Ctrl+Enter`) in `schedule.html` / `src/schedule.js`.
  - Fixed Workspace topbar overlap caused by missing `[hidden]{display:none !important}` in `workspace.css` (which allowed `.topControls{display:flex}` to override `hidden` and show both board and page controls simultaneously) and fixed `.boardTitleInput` shrinking; added regression tests in `test/schedule.test.mjs` and `test/workspace.test.mjs`.

## 2026-12-19 · v1.18.5 · 调亮应用图标紫色底色 / Brighter purple app icon

- 将品牌图标母版底色由近黑的 `#170034` 调整为 `#4C1D95`（描边 `#6D28D9`，与 `#F6F5F1` 字标保持 >10:1 AAA 对比度），通过 `npm run icon` 重建全套 9 档 `icon.ico`、`icon.png` 及 PWA 图标；全量 138 项测试通过三轮独立验收并构建发布 Windows x64 包。
- Updated brand icon SVGs from near-black `#170034` to `#4C1D95` (stroke `#6D28D9`, >10:1 AAA contrast with `#F6F5F1`), regenerated all 9-size `icon.ico`, `icon.png`, and PWA icons via `npm run icon`, verified 138 tests × 3 passes, and published the Windows x64 release.

## 2026-12-19 · v1.18.4 · GitHub 内联 Tree 批量提交与 403 限流区分 / Inline Git Tree batch commits & 403 rate-limit handling

- 实机同步 429 条 Notion 便签时触发 GitHub `POST /git/blobs` 并发二级限流（HTTP 403）并被误报为 Token 无效。现改为在客户端本地计算标准 Git blob SHA-1（`sha1("blob " + len + "\0" + utf8)`），所有文本文件直接作为 `content` 内联提交进分块 `POST /git/trees`（≤150 文件 / ≤3 MB），仅二进制图片顺序调用 `POST /git/blobs`，并在 `GitHubClient.request` 区分 403 限流与 401/权限错误。全量 138 项测试通过三轮验收并构建发布 Windows x64 包。
- Syncing 429 imported Notion notes triggered GitHub's HTTP 403 secondary rate limit on concurrent `POST /git/blobs` calls and was misreported as an invalid token. Switched all text notes and JSON files to chunked inline `content` in `POST /git/trees` with locally computed Git blob SHA-1 digests (keeping `POST /git/blobs` sequential for binary images only) and separated 403 rate-limit errors from auth failures. All 138 tests passed three acceptance runs and the Windows x64 package was built and published.

## 2026-12-19 · v1.18.3 · 精简更新菜单，默认常开自动更新 / Remove manual update buttons, always-on auto-update

- 按用户截图反馈移除 `⋯` 菜单底部的 `#checkUpdate` 与 `#autoUpdate` 控件，保留静默下载、SHA-256 校验、就绪横幅与退出自动应用，并将后台轮询间隔缩短至 1 小时。全量 138 项测试通过三轮独立验收，已构建并发布 Windows x64 包。
- Removed `#checkUpdate` and `#autoUpdate` from the `⋯` menu per user feedback, keeping silent background downloads, SHA-256 verification, ready banner, and apply-on-quit with a 1-hour check interval. All 138 tests passed three acceptance runs and the Windows x64 package was built and published.

## 2026-12-19 · v1.18.2 · 修复大量便签下 O(N²) 同步读盘导致的界面卡顿 / Fix O(N²) disk-read freeze at 400+ notes

- 实机排查发现导入 429 条 Notion 便签/看板卡片后主进程 CPU 飙升约 60 秒并导致切窗卡死：根因在于 `workspace-store.cjs`、`cloud-desktop.cjs` 与 `src/github-sync.js` 均在遍历全部便签的循环内反复调用 `store.read(id)` / `snapshot()`，而每次 `store.read()` 又触发全目录 `store.sync()` 读取并 SHA-256 校验全部 429 个文件，单次切窗即产生 36 万余次主线程同步读盘，外加 `setBase` 逐条 `fsyncSync` 写 `cloud-state.json`。
- 现为 `store.cjs` 增加 `mtimeMs + size` 缓存与 `readCached()`，`workspace.snapshot()` 与 `DesktopAdapter.snapshot()` 仅单次扫描，`GitHubSyncEngine` 复用快照、批量持久化 `setBases()` 并以 8 并发上传 blob；新增 500 条便签性能回归测试验证整轮扫描与快照在毫秒级完成，全量 138 项测试通过三轮独立验收并已构建发布 Windows x64 包。
- Diagnosed a ~60s main-thread CPU freeze after importing 429 Notion notes/cards: `workspace-store.cjs`, `cloud-desktop.cjs`, and `src/github-sync.js` invoked `store.read()`/`snapshot()` inside per-note loops, each triggering a full `store.sync()` across all 429 files (~365k sync reads/hashes per focus), plus per-note `fsyncSync` on `cloud-state.json`. Added stat-based caching and `readCached()` in `store.cjs`, single-pass snapshots, batched `setBases()`, and 8-way concurrent GitHub blob uploads. Added a 500-note performance regression test; all 138 tests passed three acceptance runs and the Windows x64 package was built and verified.

## 2026-12-19 · v1.18.1 · 修复 Google Calendar 跨设备配置同步字段与系统代理兼容 / Fix Calendar OAuth sync fields & system proxy support

- 排查本机 Google Calendar 连接时发现两处真实缺陷：① `calendar.cjs` 中 `decryptClientBox` 与 `signIn` 变更检测误用了 `id`/`secret` 字段名，而 `parseClient()` 实际返回 `client_id`/`client_secret`，导致跨机同步无法解密 OAuth 客户端密文；② `google-calendar.cjs` 默认使用 Node `globalThis.fetch`，在无 `HTTP_PROXY` 环境变量的 Windows 系统代理环境下无法访问 `oauth2.googleapis.com` 与 Calendar API。现统一修正字段名并默认切换为 `electron.net.fetch`。全量 137 项测试通过三轮独立验收并已校验 Windows 发布包不含 `data/` 及 SHA-256。
- Fixed two real-world bugs in Google Calendar sync: (1) `calendar.cjs` checked `id`/`secret` instead of `client_id`/`client_secret` returned by `parseClient()`, which prevented cross-device decryption of `clientBox`; (2) `google-calendar.cjs` defaulted to Node `globalThis.fetch`, bypassing Windows system proxies—now defaults to `electron.net.fetch`. All 137 tests passed three acceptance runs and the Windows x64 package was verified.

## 2026-12-19 · v1.18.0 · 独立 Board/Page 工作台、日历跨设备同步与空仓库同步修复 / Workspace Boards & Pages, Calendar sync & empty-repo fix

- 修复实机验证中发现的空 GitHub 仓库首次同步缺陷：`GitHubSyncEngine` 原先在空仓库尚无 commit 时即调用 `POST /git/blobs` 触发真实 GitHub HTTP 409；现提取 `ensureRepoInitialized()` 在首次上传任意 blob 前先经 `PUT /contents/sync-meta.json` 建立初始提交，并将桌面端 `DesktopCloud` 默认 fetch 切换为 `electron.net.fetch` 以原生兼容 Windows 系统代理。同时扩展 `test/github-sync.test.mjs` 的 mock 服务器，对空仓库 `POST /git/*` 严格返回 409 防止回归。
- 新增 `workspace-store.cjs`、`workspace-preload.cjs`、`workspace.html`、`workspace.css`、`src/workspace.js`：采用与日历一致的独立工作台窗口（`Ctrl+Alt+B`），实现多 Board 看板、自定义属性与分组、卡片拖拽排序、Side Peek 侧边抽屉、嵌套 Page 树、共享 Tiptap 大纲/思维导图及 Sticky ↔ Workspace 双向弹出与收编；正文保持纯净 `<UUID>.md`，结构数据存于 `workspace.json` 并按 `updatedAt` 合并接入 GitHub 原子同步。
- 在 `calendar.cjs` 新增 `exportCloudState` / `importCloudState`，使用 HKDF-SHA256 + AES-256-GCM 将 Google Desktop OAuth 客户端配置密文与便签日程关联/解绑墓碑同步至私有仓库 `calendar-sync.json`，换机无需重复申请或导入 JSON。
- 新增 `test/workspace.test.mjs` 覆盖看板/页面数据层、日历跨机同步加解密、严格空仓库联合同步与 JSDOM 看板/Side Peek/大纲层级编号/思维导图交互；全量 137 项自动化测试通过三轮独立验收，Windows x64 发布包已核验不含 `data/` 且包含 `MulaNotes.Update.exe` 与工作台资源。未通过桌面或浏览器 UI 自动化操作实机窗口。
- Fixed empty-repository first-sync 409 in `src/github-sync.js` by bootstrapping the initial commit before any `POST /git/blobs` call, updated `cloud-desktop.cjs` to default to `electron.net.fetch` for Windows proxy support, and hardened the mock GitHub server in `test/github-sync.test.mjs` to return 409 on empty-repo Git Data POSTs.
- Added an independent Notion-style Boards & Pages Workspace (`workspace-store.cjs`, `workspace-preload.cjs`, `workspace.html`, `workspace.css`, `src/workspace.js`) launched via `Ctrl+Alt+B` without altering lightweight sticky windows; shares pure `<UUID>.md` notes, Tiptap Outline (`1. / 1.1 / 1.1.1`) and Mind Map, supports drag-and-drop columns, custom properties, Side Peek, nested Pages, Pop out Sticky, and atomic `workspace.json` GitHub sync.
- Added `calendar.cjs` cross-device cloud sync (`calendar-sync.json`) with HKDF-SHA256 + AES-256-GCM encryption for the Desktop OAuth client box plus note↔event links and unlink tombstones.
- Added `test/workspace.test.mjs`; all 137 tests passed three consecutive acceptance passes (`npm run verify`), and the Windows x64 archive was verified for required files, absence of `data/`, and SHA-256. No desktop or browser UI automation was used.

## 2026-12-19 · v1.17.0 · GitHub 私有仓库全自动云同步与取消手动备份 / Fully automatic GitHub private-repo sync & manual backup removal

- 新增 `src/github-sync.js`（`GitHubClient` + `GitHubSyncEngine`）并重构 `cloud-desktop.cjs`，以 GitHub Git Data API（Trees / Blobs / Commits / `PATCH /git/refs` 非强制快进 CAS）实现私有仓库全自动双向同步：便签以可读 `notes/<uuid>.md`、图片以 `notes/assets/<uuid>.<ext>`、元数据与删除墓碑以 `sync-meta.json` 原子提交，空闲时仅比对远端 commit SHA 即可跳过树与文件读取；连接前强制校验 `private === true`，凭据仅在主进程使用 Windows DPAPI 加密。
- 全链路取消手动备份：`index.html` / `src/renderer.js` / `preload.cjs` / `main.cjs` / `src/browser-entry.js` 移除 `cloudToggle`、`cloudNow`、`import`、`export`、`shareUpdate`、`shareDirtyHint`；`store.cjs`、`cloud-desktop.cjs` 与配置脚本不再生成 `.bak` 文件；`share-desktop.cjs` 与 `main.cjs` 在保存、改色调与外部磁盘变更时为已分享便签自动防抖更新公开链接，且退出应用前对未推送的云端变更执行有界冲刷（最多 4 秒）。
- 新增 `test/github-sync.test.mjs`（7 项全链路模拟 GitHub API、冲突重试、网页编辑回拉、加密配置与 UI 回归测试），更新 `store`、`live-sync`、`mobile`、`share` 测试；全量 134 项自动化测试通过三轮独立验收，Windows x64 发布包已验证包含 `src/github-sync.js` 与 `MulaNotes.Update.exe`、不含 `data/` 目录并核验 SHA-256。未通过桌面或浏览器 UI 自动化操作实机窗口。
- Added `src/github-sync.js` (`GitHubClient` + `GitHubSyncEngine`) and refactored `cloud-desktop.cjs` for fully automatic two-way sync to a private GitHub repository via Git Data API atomic commits (`notes/<uuid>.md`, `notes/assets/<uuid>.<ext>`, `sync-meta.json`) with non-fast-forward `422` CAS conflict retry, idle commit-SHA fast-path, direct web-edit detection, private-repo enforcement, and DPAPI-encrypted local credentials.
- Removed all manual backup flows across desktop and mobile: removed `cloudToggle`, `cloudNow`, `import`, `export`, `shareUpdate`, and `shareDirtyHint`; removed `.bak` generation in `store.cjs`, `cloud-desktop.cjs`, and setup scripts; added automatic debounced share republishing in `share-desktop.cjs` and bounded pre-quit cloud sync flushing in `main.cjs`.
- Added 7 isolated tests in `test/github-sync.test.mjs` and updated `store`, `live-sync`, `mobile`, and `share` suites; all 134 tests passed three consecutive acceptance runs (`npm run verify`), and the Windows x64 package was verified for required modules, absence of `data/`, and SHA-256. No desktop or browser UI automation was used.

## 2026-12-17 · v1.16.5 · 深紫图标与黑灰界面 / Deep purple icon and neutral dark UI

- 图标构建改用品牌标准和小尺寸两份 SVG，恢复 1.16.2 的界面色调和窗口背景。127 项测试通过。已检查图标预览、Windows 可执行文件内的 9 个尺寸、发布包数据排除和 SHA-256。未目视验收 Windows 图标缓存和运行中的窗口。
- The icon build uses the regular and small-size brand SVGs. Restored the UI palette and window backgrounds from 1.16.2. All 127 tests passed. Checked the icon preview, nine sizes embedded in the Windows executable, exclusion of user data and the package SHA-256 checksum. The Windows icon cache and live windows were not visually inspected.

## 2026-12-17 · v1.16.4 · 深紫底色 / Deep purple background

- 将 Tone 100% 的底色设为 `#170034`，同步窗口初始背景、滑杆和日历样式。127 项测试通过，覆盖 45 档深色亮度与正文对比度。已核对 Windows x64 包内配色、数据排除和 SHA-256。未目视检查运行中的窗口。
- Set the Tone 100% background to `#170034` and matched the initial window, slider and calendar colors. All 127 tests passed, including brightness and text contrast checks across 45 dark tones. Verified the Windows x64 package colors, exclusion of user data and SHA-256 checksum. Live windows were not visually inspected.

## 2026-12-17 · v1.16.3 · 暗紫色桌面主题 / Dark plum desktop theme

- 窗口与编辑器共用色调函数。保留原深浅阈值，所有 45 个深色档位均检查正文对比度和亮度顺序。127 项测试通过。已核对本地 Windows 安装包包含新的主题模块且未包含用户数据。未检查运行中的窗口外观，未发布远程版本。
- The window and editor share a tone function. The light/dark threshold is unchanged. Tests check text contrast and brightness order across all 45 dark steps. All 127 tests passed. The local Windows build includes the theme module and excludes user data. Live window appearance was not checked. No remote release was published.

## 2026-12-16 · v1.16.2 · 修复粘贴/拖入图片重复插入 / Fix duplicate image paste and drop

修复 `src/renderer.js` 中 `extractImageFiles(dataTransfer)` 同时遍历 `dataTransfer.files` 与 `dataTransfer.items` 导致的图片双份插入缺陷：在 Chromium/Electron 下，单次截图粘贴或文件拖拽会同时填充 `files` 和 `items`，且 `item.getAsFile()` 每次返回新的 `File` 包装实例，使原有的 `Set` 引用去重失效，导致每张图被保存两次并插入两个节点。现改为优先提取 `dataTransfer.files`（仅当 `files` 中不含图片时再回退读取 `dataTransfer.items`），并在单个列表内补充路径/文件名/大小/类型/修改时间签名去重，同时在粘贴捕获监听器中追加 `stopImmediatePropagation()`。在 `test/renderer.test.mjs` 新增模拟真实 Chromium 双重暴露的粘贴、单图拖拽与多图拖拽回归测试；全量 126 项自动化测试通过，Windows x64 发布包与移动端已重新构建并核验不含 `data/` 目录及 SHA-256；未通过桌面或浏览器 UI 自动化操作本机窗口，运行中的已安装实例需重启更新后生效。

Fixed duplicate image insertion in `src/renderer.js` (`extractImageFiles`): in Chromium/Electron, a single pasted or dropped image appears in both `dataTransfer.files` and `dataTransfer.items`, and `item.getAsFile()` returns a fresh `File` wrapper object on every call, defeating reference-only `Set` deduplication and saving/inserting every image twice. Updated `extractImageFiles` to prefer `dataTransfer.files` and fall back to `dataTransfer.items` only when no images were found in `files`, added metadata-key deduplication within the chosen list, and added `stopImmediatePropagation()` to the capture-phase paste handler. Added regression tests in `test/renderer.test.mjs` covering real Chromium dual `files`+`items` paste, single-image drop, and multi-image drop; all 126 automated tests passed, Windows x64 and mobile builds completed, and release archive contents, SHA-256, and absence of `data/` were verified. No desktop or browser UI automation was used; running installed windows require restart/update to activate.

## 2026-12-15 · v1.16.1 · 英文字体切换为 Sk-Modernist / Sk-Modernist English typography

内置 `assets/fonts/Sk-Modernist-{Regular,Bold,Mono}.otf` 字体资产并在 `style.css`、`schedule.css`、`web/mobile.css` 与 `src/mindmap-view.js` 测宽字体栈中将 `Sk-Modernist` 设为英文优先字体（Regular 映射 400–500、Bold 映射 600–900，中文无缝回退系统字体）。同步更新 `scripts/build-share.mjs` 与 `scripts/build-mobile.mjs` 打包字体，并重新部署 Vercel 公开分享页使访客端免装字体即可呈现一致排版。全量 125 项自动化测试通过，Windows x64 发布包已验证含字体文件且不含 `data/` 目录；未通过桌面或浏览器 UI 自动化验收实机界面，运行中的已安装窗口需重启更新后生效。

Bundled `assets/fonts/Sk-Modernist-{Regular,Bold,Mono}.otf` and placed `Sk-Modernist` first in the font stacks across `style.css`, `schedule.css`, `web/mobile.css`, and `src/mindmap-view.js` canvas measurement (400–500 mapped to Regular, 600–900 mapped to Bold, with CJK falling back cleanly to system fonts). Updated `scripts/build-share.mjs` and `scripts/build-mobile.mjs` to bundle the fonts and redeployed the Vercel share service so visitors see Sk-Modernist without local font installation. All 125 tests passed and the Windows x64 package was verified to contain the font files and exclude `data/`. No desktop or browser UI automation was used; running installed windows require restart/update to activate.

## 2026-12-15 · v1.16.0 · 免登录分享页 / Zero-login public share page

新增独立免登录只读分享页（`/s/<token>`）与手动快照发布机制，同时提供独立 Vercel Share Service（`share-service/`，基于私有 Vercel Blob，已部署至 `https://mulanotes-share.vercel.app` 并绑定 `notes.kuanfuweimu.com`）与 Cloudflare Worker（`cloud/shares.js` + `drizzle/0002_shares.sql`）双后端支持。分享页复用 `richExtensions()`（只读 Tiptap）与 `MindmapView`（`readOnly: () => true`），在页面内自由切换 Outline 与 Mind Map，保持层级编号（`1.` / `1.1` / `1.1.1`）、折叠状态、待办进度及明暗色调一致；图片按单条分享白名单受控读取，公开页面强制 `X-Robots-Tag: noindex, nofollow` 与 `Referrer-Policy: no-referrer`。桌面端通过 `share-desktop.cjs` 使用 Windows DPAPI 加密保存分享服务凭据，支持创建链接、检测本地变更后手动快照更新（原链接不变）与立即撤销。全量 125 项自动化测试通过，并在生产环境以合成便签完成免登录访问、图片白名单、手动快照更新及撤销全链路烟测（测试后已清理）；未通过桌面或浏览器 UI 自动化验收实机界面，运行中的已安装窗口需重启更新后生效。

Added a zero-login read-only share page (`/s/<token>`) with manual snapshot publishing across both a standalone Vercel Share Service (`share-service/` backed by private Vercel Blob, deployed to `https://mulanotes-share.vercel.app` with `notes.kuanfuweimu.com` attached) and the Cloudflare Worker (`cloud/shares.js` + `drizzle/0002_shares.sql`). The share page reuses `richExtensions()` (read-only Tiptap) and `MindmapView` (`readOnly: () => true`) so readers can switch between Outline and Mind Map while preserving hierarchical numbering (`1.` / `1.1` / `1.1.1`), branch folding, to-do progress, and light/dark tone. Image access is enforced by a per-share allowlist, and public share routes send `X-Robots-Tag: noindex, nofollow` and `Referrer-Policy: no-referrer`. Desktop credentials stay encrypted via Windows DPAPI in `share-desktop.cjs`, supporting publish, local-edit detection with manual snapshot updates (same URL), and immediate revocation. All 125 automated tests passed, and a live synthetic smoke test verified zero-login HTML/JSON reads, image allowlist enforcement, manual snapshot updates, and revocation (cleaned up afterward). No desktop or browser UI automation was used; running installed windows require restart/update to activate.

## 2026-12-14 · v1.15.1 · 缩小便签卡片尺寸 / Smaller All notes cards

根据用户截图反馈将 All notes 卡片进一步改小：桌面端 `#noteList` 最小列宽由 `150px` 降至 `112px`，`.noteCard` 比例由 `2:3` 改为 `5:6`，同步缩小圆角、内边距与标题/预览/日期字号；移动端 `web/mobile.css` 同步收紧。便签存储、大纲/导图层级编号及日历同步均保持不变。全量 120 项自动化测试通过，Windows x64 与移动端构建完成，已校验发布包版本、内容、SHA-256 及不含 `data/` 目录；未通过桌面或浏览器自动化验收实机界面，运行中的已安装窗口需重启更新后生效。

Made All notes cards smaller based on the user's screenshot: reduced desktop `#noteList` minimum column width from `150px` to `112px`, changed `.noteCard` aspect ratio from `2:3` to `5:6`, and scaled padding, border radius, and card typography accordingly; tightened `web/mobile.css` to match. Note storage, outline/mindmap numbering, and calendar sync remain unchanged. All 120 automated tests passed, Windows x64 and mobile builds completed, and release archive version, contents, SHA-256, and absence of `data/` were verified. No desktop or browser UI automation was used; running installed windows need a restart/update to activate.

## 2026-12-14 · v1.15.0 · 应用内日历 / Calendar window

新增独立日历窗口和受限的预加载接口，主进程仅返回当前时间范围所需的显示信息。日期计算按本地午夜切分，重叠日程按时间分栏，过期网络响应不会覆盖新日期。日历浏览与便签关联规则分开，查看受邀和重复日程无需扩大写入权限。

使用专用测试便签和一个私密、空闲、无提醒、无受邀人的真实事件验证了从便签改期、Google 端回读、反向改期和本地持久化。安装后以打包模块验证周视图查询和便签映射。三轮测试每轮通过 120 项，核验了 Windows 包内容及 SHA-256。窗口交互使用隔离 DOM 测试，未通过屏幕或浏览器自动化检查实机显示。

The separate calendar window uses a limited preload bridge. The main process exposes display data for the requested time range. Layout splits events at local midnight, places overlaps in lanes and rejects stale network results. Browsing invitations and recurring events is independent of note linking and requires no additional write access.

A dedicated note and one private, free event with no reminders or guests verified a note-side time change, Google readback, a reverse change and local persistence. The installed modules verified the weekly query and note mapping. All 120 tests passed in each of three runs. Windows package contents and SHA-256 were checked. Window interactions were tested in an isolated DOM. No screen or browser automation was used to inspect the installed window.

## 2026-12-14 · v1.14.1 · 修复重启更新 / Fix Restart to Update

将独立的 Windows 更新助手复制到保留的更新目录，避免锁定待替换的程序资源。主程序在关闭窗口前检查助手文件，日志分别记录启动请求、脚本启动和安装结果。构建使用 Windows 自带的 .NET Framework 4.x C# 编译器。

The standalone Windows helper runs from the preserved update directory so that program resources can be replaced. The app checks for the helper before closing windows. Logs distinguish the launch request, installer startup and installation result. The build uses the Windows .NET Framework 4.x C# compiler.

Windows 自动化测试 111/111 通过，覆盖 Electron 退出后安装、模拟程序重启、便签保留和文件占用时回滚。测试使用模拟数据，未操作桌面界面。

All 111 Windows tests passed, including installation after Electron exits, relaunch of a test executable, note preservation and rollback on a locked file. Tests used synthetic data without desktop UI automation.

## 2026-12-14 · v1.14.0 · Google Calendar 双向同步 / Two-way Google Calendar sync

桌面端以便签 ID 和 Google 账号标识关联主日历事件。时间栏与 Markdown 正文分开，避免意外上传正文或覆盖正在编辑的内容。只允许无受邀人、非重复的个人事件。授权采用系统浏览器、PKCE 和本机回调，Windows 加密存储仅留在主进程。按本机、上次同步与远端三版比较，写入时校验 ETag。断网后保留待提交记录，重试创建时复用事件 ID。

Windows 与移动端构建通过，三轮全量测试每轮通过 110 项，其中 14 项覆盖日历逻辑、本机回调、模拟 Google 请求和隔离 DOM 交互。已核验 Windows x64 包版本、内容和 SHA-256，未打包用户数据。未使用真实账号授权或写入日历，未通过桌面或浏览器自动化验收视觉效果。

The desktop app links a primary-calendar event to the note ID and Google account ID. A separate schedule above the Markdown keeps the body out of calendar requests and preserves ongoing edits. Only personal, non-recurring events without guests are eligible. OAuth uses the system browser, PKCE and a loopback callback. The main process handles encrypted storage on Windows. Reconciliation compares the local, last-synced and remote values and checks the ETag on writes. Offline changes persist and creation retries reuse the event ID.

The Windows and mobile builds passed. All 110 tests passed in each of three rounds, including 14 calendar tests for sync, loopback authorization, mocked Google requests and isolated DOM interactions. The Windows x64 package version, contents and SHA-256 were checked, with no user data included. Live account authorization and calendar writes were not tested. No desktop or browser automation was used for visual review.

## 2026-12-08 · v1.13.1 · 紧凑便签列表 / Compact note list

根据用户截图反馈收紧 All notes 的卡片间距、内边距、标题分隔与预览行距。保留 2:3 竖版比例、字号和便签存储逻辑；不修改用户便签。既有渲染与大纲测试 34 项通过，Windows 构建完成，包内版本/样式及不含便签 data/ 已核对；未通过桌面或浏览器自动化检查实际显示效果，运行中的已安装窗口尚未加载此次更新。

Reduced All notes card gaps, padding, title separation and preview line height based on the user's screenshot. Preserved the 2:3 portrait ratio, font sizes and note storage behavior; no user notes were edited. All 34 existing renderer/outline tests passed, the Windows build completed, and packaged version/styles and absence of note data/ were verified. Actual appearance was not checked through desktop or browser automation; running installed windows have not loaded this update.


## 2026-12-08 · v1.12.1 · 设备配对 / Device pairing

用户否决将个人笔记访问绑定 ChatGPT 账号。新增独立的设备授权：256 位随机一次性配对码、5 分钟过期、原子领取、逐设备撤销；配对链接的凭据放在 URL fragment，并在浏览器读取后清除。桌面显示二维码，手机可扫码或粘贴链接。服务器忽略 ChatGPT 用户身份，只接受桌面管理员密钥或已配对设备令牌。

The user rejected tying personal-note access to a ChatGPT account. Added independent device authorization: a random 256-bit one-time pairing code, 5-minute expiry, atomic claiming and per-device revocation. Pairing credentials use the URL fragment, cleared after reading. Desktop shows a QR code; mobile accepts scans or pasted links. The server ignores ChatGPT user identity and accepts only the desktop admin key or a paired device token.

验证：配对、重放、过期、跨域、撤销与手机凭据使用均有自动测试；真实站点使用平台服务通道验证配对设备同步、图片、并发冲突和删除。测试只创建合成便签。托管入口仍保持原访问策略，免 ChatGPT 登录仍待入口权限调整，不能将后端测试当成实际手机免登录验收。

Validation: automated tests cover pairing, replay, expiry, cross-origin rejection, revocation and mobile credential use. Live-site checks through the platform service gateway cover paired-device sync, images, concurrent conflicts and deletion, creating synthetic notes only. The hosting entry policy is unchanged; removing its ChatGPT login gate is still pending and backend checks do not establish an account-free phone flow.

## 2026-12-08 · v1.12.0 · 新窗口打开便签 / Open in new window

**需求**：用户希望为应用加入 `Open in new window` 功能，便于把多张已有便签并排开在独立窗口中同时查看和编辑。

**实现**：
- 渲染层与菜单（`index.html` / `style.css` / `src/renderer.js`）：复用主进程已有 `open` IPC，在 All notes 卡片右键菜单 `#cardMenu` 顶部新增 `#cardOpenWindow`（`Open in new window`），并支持对卡片直接 `Ctrl+点击` 或鼠标中键点击新窗口打开；打开后保持原窗口当前便签及未保存内容不变，同时收起原窗口的 All notes 抽屉以便并排查看。当前窗口正在编辑的未归档便签及 Web/移动端 PWA 自动隐藏该菜单项。
- 窗口定位与主进程（`window-bounds.cjs` / `main.cjs` / `package.json`）：提取纯函数 `resolveWindowBounds()`，若目标便签已有且未重叠当前窗口的屏内坐标则沿用原位置；否则优先在来源窗口右侧或左侧留出 `16px` 间隙并排放置，屏幕宽度不足时改为 `32px` 对角错开并限制在当前显示器工作区内，同时为 `new`、`open`、`import` 统一传入来源窗口。优化 `open` IPC 仅在目标便签处于归档状态时才写入 `archived: false`，避免打开未归档便签产生多余写盘和云同步脏标。

**验证**：新增 `test/window-bounds.test.mjs`（4 项测试）并更新 `test/renderer.test.mjs`、`test/mobile.test.mjs`，运行 `npm run verify`（构建 + 3 轮全量测试）共 91 项测试全部通过。未强杀用户正在运行的桌面进程；实机窗口弹出位置与多窗体验待用户在应用中更新到 v1.12.0 后确认。

**Request:** add Open in new window so existing notes can be viewed and edited side by side.

**Implementation:** the All notes card menu uses the existing `open` IPC and supports Ctrl-click and middle-click. It keeps the original note and unsaved input in their window while closing the drawer; the active unarchived note and mobile PWA hide the option. `resolveWindowBounds()` keeps suitable saved bounds or places a new window to the right/left with a 16px gap, falling back to a 32px cascade clamped to the display. New/import/open pass the source window. Opening an unarchived note no longer writes redundant metadata or marks it dirty for sync.

**Validation:** four placement tests plus renderer/mobile coverage; the original 91-test suite passed three runs before pairing coverage was added. No running desktop process was terminated. Actual window placement and multi-window interaction still require application-level verification.

---

## 2026-12-08 · v1.11.0 · 移动端与同步 / Mobile and sync

复用现有 Electron/Tiptap 编辑器，通过浏览器存储适配器增加 PWA；桌面仍保存原生 Markdown。未改动已有未跟踪 planner 工作。未取得 Supabase 配置，因此实际使用已连接的私有 Sites、D1 和 R2，避免交付不可用的空配置。

Reused the Electron/Tiptap editor through a browser storage adapter, retaining native desktop Markdown. Existing untracked planner work was left intact. With no configured Supabase service, the implementation uses connected private Sites, D1 and R2 instead of shipping an unconfigured backend.

同步使用服务器版本号和条件写入；下载期间再次检查本地状态，上传后不覆盖继续输入的内容。删除标记保留；冲突副本同时保留输入。修复元数据调整会导致浏览器假冲突的问题。Windows 凭据通过隐藏输入和一次性本机命名管道交给 Electron safeStorage 加密。

Sync uses server versions and conditional writes, rechecks local state after downloads and never overwrites input typed during an upload. Tombstones and conflict copies preserve intent and content. Fixed false browser conflicts after metadata changes. Windows credentials pass through hidden input and a one-shot local named pipe to Electron safeStorage encryption.

验证：87 项测试 × 3 次；真实 HTTPS 双客户端图片/冲突/删除测试；匿名访问与无设备密钥拒绝；生产依赖审计为 0。更新前备份安装版及便签，13 个便签/附件文件哈希未改变。未启动用户桌面界面或做真实手机触控验收。详细操作、限制和可重复验收入口见 docs/mobile-sync.md。

Validation: 87 tests × 3 passes; live HTTPS two-client image/conflict/deletion checks; rejection of anonymous requests and requests without a device key; zero production dependency audit findings. Installation and notes were backed up; hashes of all 13 note/attachment files remained unchanged. The user's desktop UI was not launched and physical-phone touch was not tested. See docs/mobile-sync.md for operation, limits and repeatable acceptance.

## 2026-12-07 · v1.10.3 · 思维导图分支分组间距与编号测宽修复

**反馈截图**：思维导图中相邻不同父分支的子树（如 `1.1.7` 与 `1.2.1`、`1.2.7` 与 `1.3.1`、`1.3.5` 与 `1.4.1`）之间间距与组内同级节点相同，缺少清晰的分组呼吸感；同时 `1.1.1 SeeDAO`、`1.1.2 SA`、`1.1.7 Tripo` 等短英文节点被折成两行并轻微裁切。

**原因**：`layoutMindmap()` 仅在叶子节点后固定累加 `ROW_GAP (8px)`，未在展开子树的兄弟分支边界追加分组间距。另外 `.mm-num` 使用 `font-variant-numeric: tabular-nums`，而 Canvas 2D `measureText("1.1.1")` 按比例宽度测量数字 `1`，比真实渲染窄近 10px，导致短英文标签宽度不足被挤成两行。

**实现**：
- `layoutMindmap()` 在同一父节点下的相邻子节点中，只要前一个或当前子节点包含展开的子节点，即额外累加分支间距（`BRANCH_GAP = 22px`，根节点一级分支 `TOP_BRANCH_GAP = 26px`）。
- `nodeBox()` 测量 `.mm-num` / `.mm-progress` 时将数字统一替换为 `'0'` 以对齐 `tabular-nums` 真实宽度，并新增 `countLines()` 按英文词与 CJK 字符逐行计算换行高度。

**验证**：新增 `test/outline.test.mjs` 布局测试验证分组间距显著大于同组间距且短编号节点保持单行，全部 70 项测试通过。真实窗口视觉效果待用户升级 v1.10.3 后实机确认。

---

## 2026-12-07 · v1.10.2 · 精简卡片右键菜单

**反馈**：All notes 卡片右键菜单只需要 `Archive` 和 `Delete`，不需要 `Open`。

**实现**：从 `#cardMenu` 移除 `#cardOpen` 按钮及绑定逻辑，仅保留 `Archive`（已归档列表中显示 `Restore`）与 `Delete`。

**验证**：更新 `test/renderer.test.mjs` 断言确认 `#cardMenu` 仅含 `cardArchive` 与 `cardDelete`，全部 69 项测试通过。

---

## 2026-12-07 · v1.10.1 · 修复自动更新 `app.asar` 句柄占用

**反馈**：v1.8.0 在实机点击在线更新到 v1.10.0 时报错 `EPERM: operation not permitted, rename '.../staged.tmp' -> '.../staged'`，重试时 PowerShell 清理 `staged.tmp\win-unpacked\resources\app.asar` 报文件被另一进程占用。

**原因**：`updater.cjs` 直接使用 `require('node:fs')`。在 Electron 打包进程中，`node:fs` 被 Electron 劫持以支持 `.asar` 虚拟文件系统；`resolveStagedAppRoot(stagedTmp)` 调用 `fs.existsSync('.../resources/app.asar')` 时触发 Electron 打开并长期缓存该 `.asar` 句柄，导致紧随其后的 `fs.renameSync(stagedTmp, stagedDir)` 立刻报 `EPERM`。纯 Node 测试环境没有 Electron 的 asar 补丁，因此未暴露。

**实现**：
- `updater.cjs` 优先加载 Electron 内置的 `original-fs`（纯 Node 环境回退 `node:fs`），避免对解压目录中的 `app.asar` 建立虚拟归档句柄。
- 每次下载使用带时间戳的独立临时解压目录 `staged.tmp-<ts>`，避免历史残留影响重试。
- 新增 `renameDirectoryWithRetry()`，在 `EPERM` / `EBUSY` / `EACCES` 时短暂退避重试，同时防御 Windows Defender 刚解压后的瞬时扫描锁。

**验证**：新增 `test/updater.test.mjs` 1 项重试回归测试，全部 69 项通过。实机升级后下次自动更新将走新逻辑。

---

## 2026-12-07 · v1.10.0 · 本地图片支持

**需求**：用户希望在便签中直接放入图片（之前因编辑器未接图片扩展、`requiresSource()` 拦截 `![` 且无本地图片加载协议而无法放图）。

**实现**：
- 存储与安全协议（`store.cjs` / `main.cjs` / `preload.cjs`）：新增 `NoteStore.saveImage()`，按魔数/MIME/后缀校验常见光栅格式（PNG / JPG / GIF / WebP / BMP / AVIF，拒绝 SVG 等潜在脚本格式，上限 20 MB），原子写入 `data/notes/assets/<UUID>.<ext>` 并返回相对路径 `assets/<UUID>.<ext>`；新增 `resolveAsset()` 严格校验路径及 `realpath` 归属 `data/notes/`。主进程注册特权协议 `note-asset://notes/...` 仅向窗口提供本地图片响应；新增 `save-image` 与 `pick-image` IPC，并在 `index.html` 将 CSP `img-src` 放宽为 `'self' data: note-asset:`（继续保持零外部图片网络请求）。
- 编辑器与 Markdown 往返（`src/editors.js` / `src/mindmap.js`）：编写块级原子节点 `NoteImage` 接入 `@tiptap/markdown` 的 `image` token 解析与序列化，渲染时通过 `resolveImageSrc()` 转为 `note-asset://notes/...` 并保留 `data-md-src`；细化 `requiresSource()` 仅拦截引用式图片及行内混排图片，标准独立行图片正常可编辑；思维导图 `leaf()` 将图片展示为不可误改的标签节点，`store.list()` 预览以 `[Image]` / `[Image: alt]` 展示。
- 交互与预览（`src/renderer.js` / `index.html` / `style.css`）：工具栏新增 `#insertImage` 按钮（不改变现有 `[data-format]` 集合）；捕获阶段监听 `#rich` 粘贴事件（纯图片剪贴板直接存盘插入）与 `#editorArea` / ProseMirror 拖拽落点插入（带拖拽虚线蒙层且防冒泡重复插入）；插图后自动将光标移至图片下方段落，避免连插多图时因 `NodeSelection` 覆盖前一张图；双击图片打开内置 `<dialog id="imageDialog">` 居中大图预览。

**验证**：新增 3 项测试（`test/store.test.mjs`、`test/editors.test.mjs`、`test/renderer.test.mjs`），全部 68 项测试通过。真实桌面窗口中的 `note-asset://` 渲染、截图粘贴与系统文件选择器需用户升级至 v1.10.0 后实机确认。

---

## 2026-12-07 · v1.9.0 · 便签删除与总列表卡片右键菜单

**需求**：之前应用只有归档没有删除键；用户希望补充删除能力，并在 All notes 总列表界面支持右键每张卡片直接删除。

**实现**：
- 存储层（`store.cjs`）：新增 `NoteStore.delete(id)`，先同步并经 `file(id)` 校验 UUID 与索引存在性，移除 `.md`（若尚在磁盘）与 `.md.bak`，清理 `meta` / `revisions` / `present` 并原子写入 `index.json`。
- 主进程与预加载（`main.cjs` / `preload.cjs`）：暴露 `delete` IPC；删除时优先调用 `shell.trashItem` 将 `.md` 移入 Windows 回收站（不支持回收站的介质回退到直接删除），再执行 `store.delete(id)`。若目标便签已在其他窗口打开，使用 `destroy()` 直接关闭该窗口以防 `beforeunload` 把旧文字重新写回；若删除的是当前窗口便签，则将当前窗口重绑到下一张未归档且未打开的便签（无候选时创建空白便签）。同步扩展 `archive` IPC 支持按 ID 在总列表内归档/恢复。
- 界面层（`index.html` / `style.css` / `src/renderer.js`）：保持全灰度视觉风格，在 `⋯` 菜单新增 `Delete this note`；为 All notes 每张 `.noteCard` 绑定 `contextmenu` 弹出浮层菜单（`Open` / `Archive` 或 `Restore` / 分割线 / 带垃圾桶图标的 `Delete`，视口边界自动钳制并高亮目标卡片）；`Esc` 优先关闭右键菜单而不关闭列表抽屉。删除当前便签期间通过 `deletingId` 同步拦截 `flush` 与 `synchronize`（同时将 `bind()` 改为同步进入回调体），避免 `blur` 竞态把刚删便签的未保存草稿重新写回。

**验证**：新增 `test/store.test.mjs` 与 `test/renderer.test.mjs` 共 2 项测试，全部 65 项通过。真实桌面窗口中的右键菜单定位与回收站行为待用户更新到 v1.9.0 后实机确认。

---

## 2026-12-07 · v1.8.0 · GitHub 自动更新

**需求**：为 Windows 便携版 Markdown Sticky 添加自动更新功能，能够从 GitHub Releases 自动检查、下载并安全升级，同时保护 `data/` 下的便签与未保存内容。

**实现**：
- 未引入依赖安装器或代码签名的 `electron-updater`（会与便携目录及无安装器设计冲突），改为基于 Node 内置能力编写 `updater.cjs`，直接对接 `kuanfuweimu/markdown-sticky` 的 GitHub Releases API。
- 下载与安全校验：流式下载 `MarkdownSticky-*-win-x64.zip` 到 `data/runtime/updates/`，强制比对 `SHA256SUMS.txt`（或资产 `digest`）的 SHA-256 校验和；解压前逐条校验压缩包路径，拒绝 `..`、绝对路径以及任何 `data/` 目录，校验完整后删除原 zip 以节省空间，并在下次启动时可恢复已就绪的更新包。
- 事务性替换与回滚：`apply-update.ps1` 通过 JSON 计划文件传参并使用文件独占锁防并发；先等待主进程及启动时记录的同目录旧子进程全部退出（若期间检测到用户新开进程则安全中止并保留已就绪包）；替换时完全跳过 `data/`，把旧程序文件同盘移动到临时回滚目录后再移入新文件，任一步骤失败均自动完整回滚；`Restart to update` 经由正常 `close()` 触发 `beforeunload` / `prepareClose()` 保存所有窗口，保存失败时自动取消重启。
- 界面保持全灰度极简风格：平时零打扰，有就绪/可下载更新时在工具栏下方展示单行横幅；`⋯` 菜单底部增加手动检查入口、当前版本号和 `Auto-update` 持久化开关（存放在 `data/runtime/updater-config.json`，不触碰 `data/index.json`）。

**验证**：新增 `test/updater.test.mjs` 8 项测试，全部 63 项测试通过（覆盖本地模拟 GitHub API、真实 zip 解压与 SHA-256 校验失败拒绝、含 `data/` 压缩包拦截、真实 Windows 独占锁触发自动回滚与解锁后替换，以及渲染层保存保护与开关交互）。真实窗口中的自动更新重启流需用户安装 v1.8.0 后在后续版本发布时实机确认。

---

## 2026-11-12 · v1.7.1 · 滚轮缩放与中键平移

**需求**：导图加入中键缩放效果。理解为鼠标滚轮直接缩放（多数导图软件的做法），同时让中键拖动用于平移。

**实现**：滚轮事件不再要求 Ctrl，沿用 v1.4.1 的平滑缩放与光标锚点；按行/页为单位的滚轮增量换算成像素；Shift+滚轮横向滚动；节点编辑时不拦截滚轮。中键 pointerdown 从任意位置开始平移，并阻止 mousedown/auxclick 默认行为以避免 Chromium 自动滚动。

**验证**：55 项测试通过，新增测试确认无修饰键滚轮放大、中键在节点上也能平移、中键不触发编辑。

---

## 2026-11-12 · v1.7.0 · 全列表编号与待办进度

**需求**：所有项目都要显示数字序列（用户定为应用铁律）；思考待办如何与折叠、编号结合；去掉 B 按钮。

**实现**：outlineNumbers 不再区分列表类型，所有列表项按层级编号；同一层相邻的列表共用序列，中间出现其他块（段落、标题）则重新开始，编号列表保留自定义起始号。CSS 隐藏圆点并在所有 li 上显示编号，待办勾选框保持在编号与文字之间，折叠箭头放在编号左侧。新增 todoProgress：对每个可折叠分支统计其隐藏范围内的 taskItem 数量与已完成数，在分支行尾用小部件显示 done/total，全部完成时加 ✓；徽章文字由 CSS 从 data 属性绘制，不进入文本内容。导图从插件状态读取同一份进度显示在节点上。规则写入 AGENTS.md。

**验证**：54 项测试通过，覆盖项目符号与待办的编号、分组重新编号、多层进度统计、完成状态，以及在导图勾选后进度更新。真实窗口效果需用户确认。

---

## 2026-11-12 · v1.6.1 · 页面缩放与导图全文

**反馈截图**：窗口内容整体放大，右上角按钮看不到；导图节点显示「工…」「LOGO修…」「素材…」。

**原因**：Electron 默认菜单的 View › Zoom 绑定 Ctrl+= / Ctrl+−，Chromium 也会响应 Ctrl+滚轮与双指缩放，于是导图缩放的同时整页也被放大。节点宽度用字符数估算，与实际字体不符，CSS 又用省略号截断，粗体根节点估算偏差更大。

**实现**：主进程换成仅含 Edit 的菜单（保留剪贴板和撤销快捷键，去掉缩放和 Ctrl+M），setVisualZoomLevelLimits(1,1)，并在 zoom-changed / 加载完成时复位到 100%。导图用 canvas measureText 按真实字体和字重测量，最大宽度 300px，超过则换行；布局按每个节点自己的高度堆叠，父节点对齐子节点中线，连线连到节点垂直中心。

**验证**：51 项测试通过，新增测试确认长文字换行、节点变高、宽度封顶、节点不重叠。真实窗口效果需用户确认。

---

## 2026-11-12 · v1.6.0 · 同窗口切换与内容预览

**反馈**：在 All notes 点便签会开新小窗口；希望显示内容预览。另外 v1.5.0 安装被中止（关闭后 2 秒内程序被重新打开，脚本按设计不做改动），所以层级编号尚未生效，本版一并安装。

**实现**：新增 switch IPC，把当前窗口重新绑定到目标便签（保存原便签窗口位置、更新置顶和背景色）；目标已在其他窗口打开时只聚焦那个窗口。渲染层 showNote() 销毁并重建编辑器、恢复该便签的色调和视图；切换前 prepareClose() 保存当前内容。store.list() 生成纯文本预览（去掉标题、列表、链接、强调等标记，待办转为 ☐/☑，最多 160 字）。

**验证**：50 项测试通过，覆盖同窗口切换不开新窗口、切换前保存、色调和视图跟随、预览内容和搜索。

---

## 2026-11-11 · v1.5.0 · 层级编号

**需求**：编号列表显示为 1.1、1.2、2.1.1 这样的层级结构。

**实现**：outline 插件新增 outlineNumbers(doc)，遍历文档，为编号列表项计算层级编号（尊重列表起始号；项目符号或待办列表下的编号列表重新开始），以节点装饰写入 data-num 和按编号长度计算的缩进宽度。CSS 隐藏浏览器原生编号，用 ::before 显示。编号放在插件状态中，导图读取同一份数据显示在节点前。不修改文档，因此 Markdown 文件保持标准格式。

**验证**：49 项测试通过，覆盖多层编号、起始号、项目符号下重新编号、文件格式不变及导图编号。真实窗口中的对齐仍需用户确认。

---

## 2026-11-11 · v1.4.2 · 关不掉窗口

**原因**：关闭按钮和 beforeunload 都要求 flush() 返回 true。flush 在 view.composing 为真时直接返回 false 并排队重试，这个检查在 dirty 判断之前，所以即使没有未保存内容，只要输入法处于组合状态就拒绝关闭。主进程 fadeClose 淡出后，beforeunload 取消关闭，400ms 后窗口淡入回来，看起来像关不掉。导图节点编辑中关闭时，输入框内容也不会保存。

**实现**：flush(force) 在关闭、归档和卸载时忽略组合状态，取编辑器当前 Markdown 保存。新增 prepareClose() 先提交导图中的节点编辑再强制保存；仅当磁盘保存真正失败时阻止关闭并抖动状态栏。普通自动保存仍等待组合结束，避免打断输入。

**验证**：47 项测试通过；新增测试模拟导图编辑中关闭和输入法卡在组合状态时关闭，均能保存并关闭。真实窗口仍需用户确认。

---

## 2026-11-11 · v1.4.1 · 平滑缩放

**原因**：setZoom 每次调用 render()，销毁并重建所有节点（还会重播淡入动画），且 CSS zoom 触发整页重新排版；滚轮每格固定 10%，没有缓动，也不以光标为中心。

**实现**：缩放只修改画布的 transform: scale，外层 sizer 按缩放后尺寸撑开滚动区域；目标值逐帧以 0.32 系数缓动，并按锚点调整 scrollLeft/Top，使光标下的内容保持不动。滚轮增量按指数映射，触控板小增量对应小步长。缩放时临时加 will-change，结束 120ms 后移除以重新清晰栅格化。重新渲染时保留滚动位置，节点淡入只在首次打开时播放。

**验证**：46 项测试通过，新增测试确认缩放分帧过渡、落在目标值、不重建节点、滚动区域随缩放更新。实际流畅度需在真实窗口确认。

---

## 2026-11-11 · v1.4.0 · 导图编辑修复、标题栏标题、默认深色

**反馈**：v1.3.0 安装后导图仍然无法编辑；文档没有可设置的标题；希望默认深色。

**原因**：拖动时在导图容器上调用 setPointerCapture。Chromium 会把捕获期间产生的 click/dblclick 转给捕获元素，双击的目标变成画布而不是节点，所以编辑从未触发。jsdom 不实现捕获重定向，测试直接派发 dblclick 到节点，因而没有发现。用户的便签都不是只读，排除了只读原因。

**实现**：拖动改为在 document 上监听 pointermove/up，不再捕获；在 pointerup 中自行判断同一节点 450ms 内的第二次点击为编辑，不依赖浏览器 dblclick；选中节点后直接输入字符即开始编辑；导图模式工具栏换成可见的编辑按钮。标题栏输入框直接编辑开头的 H1（无则插入，清空则删除），并同步窗口标题。store 新建便签 tone 默认 100，CSS 默认变量改为黑色避免启动闪白。

**验证**：45 项测试通过。新增测试经由 pointerdown/up 路径验证连点编辑，不依赖 dblclick。真实窗口内效果仍需用户确认。

---

## 2026-11-11 · v1.3.0 · 可编辑、可拖动的思维导图

**反馈**：导图无法移动，希望在导图中直接编辑。

**实现**

- src/mindmap-edit.js：新增子节点、同级、改名、删除、勾选、移动，全部写成编辑器事务，所以自动保存、可撤销，并即时反映到大纲。节点用文档位置标识；标题按章节范围（到下一个同级或更高标题）操作，列表项按所在列表操作，删除列表中唯一项时一并删除空列表。
- 拖放语义：标题只能放在标题前后或成为其子章节，移动时整体调整层级；列表项和段落可放到任何节点下（段落会包装成列表项）；不允许放进自身分支。编辑器末尾的空段落不随章节移动。
- src/mindmap-view.js 改为 MindmapView 类：按指针事件区分点击、拖动（5px 阈值，悬浮预览与插入线/子节点高亮，靠近边缘自动滚动）和空白处平移；行内输入框编辑，处理输入法组合；新建节点未输入内容时取消即删除。
- 导图编辑进行中，外部同步跳过重载，避免覆盖正在输入的文字。

**验证**：43 项测试通过；新增覆盖文档层编辑（各节点类型的增删改移与撤销）以及渲染层的键盘编辑、拖放、只读便签保护。jsdom 不做布局，拖放命中通过模拟 elementFromPoint 测试；真实窗口内的拖动手感尚需用户确认。

---

## 2026-11-11 · v1.2.0 · 浅色/深色切换

**实现**：沿用每张便签的 tone（0–100），不新增主题系统。src/tone.js 的 flipTone 取 100 − tone；若镜像后仍在同一侧（tone 45–55 一带）则切到 0 或 100，保证每次翻转。标题栏按钮显示将切换到的模式（浅色纸面显示月亮，深色显示太阳），Ctrl+Shift+L 同效，结果通过现有 meta 接口保存。

**验证**：35 项测试通过；新增覆盖 0–100 每个 tone 都会翻转明暗，以及按钮和快捷键切换并保存 tone。

---

## 2026-11-11 · v1.1.0 · 可折叠大纲与思维导图

**需求**：所有标题与列表默认可折叠、标题大小自动，类似幕布；并可一键切换思维导图视图。

**实现**

- 新增 ProseMirror 插件 src/outline.js：扫描可折叠块（有内容的顶层标题章节、含子列表的列表项），用节点装饰隐藏内容，用小部件放置折叠箭头。折叠状态只存于编辑器插件状态并随编辑映射位置，不进入文档，因此 Markdown 不变、不会触发保存。
- 折叠时把光标移到分支标题；其他操作把光标移入隐藏内容时自动展开，避免在看不见的位置输入。
- H 按钮按上方最近标题决定层级；Tab / Shift+Tab 作用于标题时调整层级，与列表缩进一致。
- src/mindmap.js 从同一文档生成树（H1 为根，标题按层级、列表按缩进）；src/mindmap-view.js 以列宽 + 叶行布局绘制 SVG 连线与按钮节点。导图节点携带文档位置，单击调用同一折叠命令，双击回到大纲并定位。
- 视图偏好以 view 元数据保存在 index.json；store 仅接受 outline/mindmap。
- Electron 默认菜单把 Ctrl+M 绑定为最小化，所以视图切换使用 Ctrl+Shift+M。

**验证**：33 项测试（新增 10 项）覆盖折叠检测、折叠不改 Markdown、点击箭头、光标自动展开、编辑后位置映射、自动标题层级、导图树与布局、渲染层视图切换与共享折叠、视图记忆，以及等待自动保存周期后无写入。测试使用 jsdom，没有接管用户屏幕；Electron 窗口中的实际视觉效果尚待用户在应用内确认。

**限制**：折叠状态在窗口关闭后不保留；导图为浏览/导航视图，编辑在大纲中完成；含表格/图片的只读便签同样可折叠与查看导图。

---

## 2026-10-31 · v1.0.1 · 运行期间同步外部便签

**问题与复现**

应用启动后，在 notes/ 中写入一份合法 UUID 文件名的 Markdown 文件。文件已存在，但打开 All notes 时列表不包含它。旧版仅在 NoteStore 构造时扫描文件夹，之后读取内存中的索引，且没有通知已打开窗口更新。

**实现**

- 存储层增加按需扫描和共享后台轮询，持久化新发现的便签，同时跳过已移除的文件。
- 主进程把文件变化及应用内创建、保存、归档通知发送给所有窗口；预加载层仅暴露受限的订阅回调和取消订阅方法。
- 渲染层刷新已经打开的列表，并在没有本地编辑时重新加载便签。等待 IPC 期间若开始输入，旧的响应不能覆盖新输入。
- 保存携带内容版本摘要；存在冲突或原文件已删除时把本地编辑保存为单独副本，并将当前窗口绑定到该副本。
- 测试发现初始化阶段的自动排版也会触发更新事件。现在排除加载中的更新与没有原始文档修改的事务，防止自动保存无意重写外部文件。

**验证**

23 项测试覆盖原有编辑能力、新文件发现、原子替换、后台通知、已打开列表刷新、干净窗口更新、输入冲突、延迟响应、文件删除、备份与元数据保留。测试使用临时目录和内存 DOM，没有接管用户屏幕。

**发布与限制**

源代码、更新日志和 Windows 发布包使用同一 v1.0.1 版本。构建输出和用户数据隔离。加载新应用代码需要一次重新启动；此后文件同步在运行期间自动完成。直接写入 notes/ 的文件使用现有 UUID.md 约定；任意文件名仍可通过 Import 导入。

**参考**

- [Electron IPC renderer API](https://www.electronjs.org/docs/latest/api/ipc-renderer)
- [Node.js file system API](https://nodejs.org/api/fs.html)

---

## English development log

### 2026-11-12 · v1.7.1 · Wheel zoom and middle-button pan

**Request.** Add middle-wheel zoom to the map. Read as the plain mouse wheel zooming (as in most mind-map apps), with middle-button drag panning.

**Implementation.** Wheel no longer requires Ctrl and reuses the v1.4.1 eased, cursor-anchored zoom; line/page delta modes convert to pixels; Shift+wheel scrolls sideways; wheel is ignored during a label edit. Middle-button pointerdown pans from anywhere, and mousedown/auxclick defaults are blocked so Chromium autoscroll never starts.

**Validation.** 55 tests pass, including unmodified wheel zoom, middle-button pan over a node, and no edit on middle click.

### 2026-11-12 · v1.7.0 · Numbers everywhere and to-do progress

**Request.** Every item must show a number (declared an app rule); combine to-dos with folding and numbering; remove the B button.

**Implementation.** outlineNumbers now numbers every list item regardless of list type. Adjacent lists at one level share a sequence; any other block between them restarts it; numbered lists keep a custom start. CSS hides bullets and shows the number on every li, with to-do checkboxes between number and text and the fold arrow left of the number. A new todoProgress counts taskItems and checked ones inside each foldable branch and shows done/total at the end of the branch's line, with ✓ when complete; the badge text is drawn by CSS from a data attribute so it never enters the text. The map reads the same progress from plugin state. The rule is recorded in AGENTS.md.

**Validation.** 54 tests pass, covering numbering of bullets and to-dos, restarts between groups, multi-level progress, completion, and progress updating after checking in the map. Real-window appearance still needs confirmation.

### 2026-11-12 · v1.6.1 · Page zoom and full map labels

**Feedback screenshot.** The whole window was magnified with the title-bar buttons off screen; map nodes read \### 2026-11-12 · v1.6.0 · Same-window switching and previews

**Feedback.** Clicking a note in All notes opened a new small window; previews were wanted. The v1.5.0 install had also aborted (the app was reopened within 2 seconds of closing, so the script made no changes by design), so numbering was not active yet; this version installs both.

**Implementation.** A new switch IPC rebinds the current window to the target note (saving the old note's bounds, updating always-on-top and background colour); if the target is already open elsewhere, that window is focused instead. The renderer's showNote() rebuilds the editor with the note's tone and view; prepareClose() saves first. store.list() builds a plain-text preview (heading, list, link and emphasis markers removed, to-dos as ☐/☑, up to 160 characters).

**Validation.** 50 tests pass, covering same-window switching without a new window, save before switch, tone and view following the note, previews and preview search.

### 2026-11-11 · v1.5.0 · Hierarchical numbering

**Request.** Show numbered lists as 1.1, 1.2, 2.1.1.

**Implementation.** The outline plugin adds outlineNumbers(doc), which walks the document and computes hierarchical numbers for ordered-list items (honouring start numbers; a numbered list under a bullet or to-do list restarts). Node decorations write data-num and a gutter width sized to the number. CSS hides the native markers and shows ::before. The numbers live in plugin state, and the mind map reads the same data for its nodes. The document is not modified, so the Markdown stays standard.

**Validation.** 49 tests pass, covering multi-level numbers, start numbers, restarts under bullets, unchanged file format and map numbers. Alignment in the real window still needs confirmation.

### 2026-11-11 · v1.4.2 · Window would not close

**Cause.** The close button and beforeunload both required flush() to return true. flush returned false whenever view.composing was true, and checked that before dirty, so an active IME composition refused to close even with nothing unsaved. After fadeClose faded the window out, beforeunload cancelled the close and the window faded back in 400ms later, looking stuck. Closing during a map label edit also dropped the typed text.

**Implementation.** flush(force) ignores composition on close, archive and unload and saves the editor's current Markdown. A new prepareClose() commits any map label edit, then force-saves; only a real disk save failure blocks closing, with a status shake. Regular autosave still waits for composition to end so typing is not interrupted.

**Validation.** 47 tests pass, including closing during a map edit and with a stuck IME composition; both save and close. Real-window behaviour still needs user confirmation.

### 2026-11-11 · v1.4.1 · Smooth zoom

**Cause.** setZoom called render(), destroying and rebuilding every node (replaying the fade-in), and CSS zoom forced a full relayout. Each wheel notch was a fixed 10% with no easing and no cursor anchor.

**Implementation.** Zoom changes only the canvas transform: scale; an outer sizer grows the scroll area to the scaled size. The value eases toward the target each frame (factor 0.32) while scrollLeft/Top keep the point under the cursor fixed. Wheel deltas map exponentially, so small trackpad deltas give small steps. will-change is set only while zooming and removed 120ms after, so text re-rasterizes sharply. Re-renders keep the scroll position, and the node fade-in plays only on first open.

**Validation.** 46 tests pass; a new test checks the zoom animates over frames, settles on target, does not rebuild nodes and resizes the scroll area. Smoothness in the real window still needs confirmation.

### 2026-11-11 · v1.4.0 · Map editing fix, title-bar title, dark default

**Feedback.** After installing v1.3.0 the map still could not be edited; notes had no settable title; dark should be the default.

**Cause.** Dragging called setPointerCapture on the map container. Chromium retargets click/dblclick generated during capture to the capturing element, so dblclick hit the canvas instead of the node and editing never started. jsdom does not implement that retargeting and the test dispatched dblclick directly on the node, so it passed. The user's notes were all editable, ruling out read-only mode.

**Implementation.** Drag tracking listens on document pointermove/up without capture. A second pointerup on the same node within 450ms starts editing, independent of dblclick; typing a character on a selected node also starts editing; the map toolbar shows visible edit buttons. A title-bar input edits the opening H1 (inserting or removing it as needed) and updates the window title. New notes default to tone 100 and CSS defaults are black to avoid a white flash.

**Validation.** 45 tests pass; the new test drives editing through pointerdown/up rather than dblclick. Behaviour in the real window still needs user confirmation.

### 2026-11-11 · v1.3.0 · Editable, draggable mind map

**Feedback.** The map could not be moved and should be editable in place.

**Implementation**
- src/mindmap-edit.js adds child, sibling, rename, delete, check and move, all as editor transactions, so they autosave, undo and update the outline. Nodes are identified by document position; headings act on their section (to the next heading of the same or higher level), list items on their list, and removing the only item in a list removes the empty list.
- Drop rules: headings go before/after headings or become a sub-section, shifting levels together; list items and paragraphs can go under any node (paragraphs are wrapped as list items); a node cannot be dropped into its own branch. The editor's trailing empty paragraph stays put.
- src/mindmap-view.js becomes a MindmapView class. Pointer events distinguish click, drag (5px threshold, floating preview, insertion line or child highlight, edge auto-scroll) and background panning. Inline input editing handles IME composition; a new node left empty is removed.
- While a map label is being edited, external sync skips reloading so typing is not overwritten.

**Validation.** 43 tests pass, including document-level edits for every node kind with undo, and renderer-level keyboard editing, drag and drop, and read-only protection. jsdom has no layout, so drop targeting is tested by stubbing elementFromPoint; drag feel in the real window still needs user confirmation.

### 2026-11-11 · v1.2.0 · Light/dark switch

**Implementation.** Reuses each note's existing tone (0–100) instead of adding a theme system. flipTone in src/tone.js returns 100 − tone, or 0/100 when the mirror stays on the same side (around 45–55), so every press flips. The title-bar button shows the mode it switches to (moon on light paper, sun on dark); Ctrl+Shift+L does the same, saving through the existing meta call.

**Validation.** 35 tests pass, including a check that every tone 0–100 flips, and button/shortcut switching that saves the tone.

### 2026-11-11 · v1.1.0 · Foldable outline and mind map

**Request.** Make every heading and list foldable with automatic heading sizes, like an outliner, plus a one-click mind map view.

**Implementation**
- A ProseMirror plugin (src/outline.js) finds foldable blocks (top-level heading sections with content, list items with nested lists), hides content with node decorations and places toggles as widgets. Fold state lives in plugin state and maps through edits; it never enters the document, so the Markdown is unchanged and no save is triggered.
- Folding moves the caret to the branch title; any other move into hidden content unfolds it so typing never lands somewhere invisible.
- The H button picks the level from the nearest heading above; Tab / Shift+Tab on a heading changes its level, matching list indentation.
- src/mindmap.js builds a tree from the same document; src/mindmap-view.js lays it out by column width and leaf rows with SVG links. Map nodes carry document positions, so click uses the same fold command and double-click returns to the outline at that block.
- The view preference is stored as view metadata in index.json; the store accepts only outline/mindmap.
- Electron's default menu binds Ctrl+M to Minimize, so the view toggle uses Ctrl+Shift+M.

**Validation.** 33 tests (10 new) cover fold detection, Markdown unchanged by folding, toggle clicks, caret auto-unfold, position mapping after edits, automatic heading level, mind-map tree and layout, renderer view switching with shared folds, remembered view, and no write after the autosave interval. Tests use jsdom, not the user's screen; the look inside the Electron window still needs confirmation in the app.

**Limitations.** Folds are not kept after a window closes. The mind map is a viewing/navigation view; editing happens in the outline. Read-only notes with tables or images can also fold and show the map.

### 2026-10-31 · v1.0.1 · Sync external notes while running

**Problem and reproduction.** After app startup, a Markdown file with a valid UUID filename was written into `notes/`. The file existed but All notes omitted it. Previously NoteStore scanned only during construction, then used its in-memory index without notifying open windows.

**Implementation**
- Storage adds on-demand scans and shared background polling, persists newly found notes and skips removed files.
- The main process broadcasts file changes and in-app creation, saving and archiving to all windows. Preload exposes only restricted subscribe/unsubscribe callbacks.
- The renderer refreshes open lists and reloads notes without local edits. A delayed IPC response cannot overwrite typing that began while waiting.
- Saving includes a content-revision digest. Conflicts or deleted originals preserve local edits as a separate copy and bind the current window to that copy.
- Tests found that initialization formatting also emitted update events. Loading updates and transactions without original-document changes are now excluded to prevent accidental autosave over external files.

**Validation.** 23 tests cover existing editing features, file discovery, atomic replacement, background notifications, open-list refresh, clean-window updates, edit conflicts, delayed responses, deletion, backups and metadata preservation. Tests use temporary directories and an in-memory DOM, not the user's screen.

**Release and limitations.** Source, changelog and Windows package all use v1.0.1. Build output is isolated from user data. One restart loads updated code; file sync then runs automatically. Files written directly into `notes/` follow the existing UUID.md convention; arbitrary filenames can be added through Import.

References: [Electron IPC renderer API](https://www.electronjs.org/docs/latest/api/ipc-renderer), [Node.js file system API](https://nodejs.org/api/fs.html).
