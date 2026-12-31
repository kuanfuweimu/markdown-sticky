# 更新日志

## 1.25.0 — 2027-01-01

- Ctrl+K 从便签、工作区和日程窗口打开全局搜索。输入标题、正文或路径片段，点击路径或用方向键和 Enter 跳转。移动端也可从列表、工作区和日程打开搜索。
- 每次打开时根据本地数据计算完整路径。同一笔记的页面和看板路径分别可选，看板定位到列和卡片，Refer 定位到画布中的卡片。
- 归档和只在历史版本中命中的正文以只读方式查看。搜索不会恢复归档、复制笔记或创建额外的同步记录。

## 1.24.1 — 2027-01-01

- 仅将有明确冲突来源、标题一致且没有独立归属的副本收在原稿的 Versions 入口。支持搜索历史文字、只读比对、选择并复制正文。
- 桌面与移动端使用同一规则，Sticky 自动选择和工作区导入列表跳过归并的副本。保留同步记录、附件与原始文件。
- 若原稿缺失、已归档或关联异常，仍可单独找到副本。独立同名笔记互不影响。

## 1.24.0 — 2027-01-01

- Sticky 单独收纳临时便签和待办。Notes 展示页面和看板笔记，搜索及归档按分区隔离。
- 新建 Notes 时可选根目录、父页或看板，列表和编辑器展示归属路径。支持把便签移入现有页面，保留原文件及附件。
- 桌面与移动端共用路径规则，移动或重命名父页后自动更新。

## 1.23.5 — 2026-12-29

- 修复空列表项（如 `2. `）与空父列表项（如 `1. \n   1. 子项`）被 `@tiptap/markdown` 解析成缺少 `<p>` 子节点的 `<li></li>`，导致该行高度为 0、闪烁光标错位叠在 `2.` 序号上的问题（在 `richExtensions` 新增 `SafeListItems` 自动补齐首段落，并在样式中保留列表项最小行高）。

- Fixed empty list items (e.g. `2. `) and empty parent items parsed by `@tiptap/markdown` into childless `<li></li>` nodes with 0px height, which caused the blinking caret to overlap on top of the `2.` marker (added `SafeListItems` normalization in `richExtensions` plus CSS `min-height`).

## 1.23.4 — 2026-12-29

- 精确垂直居中列表左侧折叠/展开箭头图标（SVG 几何中心归零至 `(6, 6)`，顶层父项 `.fold-toggle` 定位对齐 `top: .76em`、子级对齐 `top: .82em`），与序号和正文严格齐平。

- Vertically centered the left-gutter fold/expand chevron icon (true `(6, 6)` SVG path geometry with `top: .76em` on depth-0 parent rows and `top: .82em` on nested rows) so it aligns cleanly with item numbers and text.

## 1.23.3 — 2026-12-29

- 彻底修复 Electron `net.fetch` 缓存 GitHub `/git/ref/heads/main`（60 秒 `max-age`）导致刚写完的新内容在几秒后被旧提交倒灌回退（`Updated from file`）的根因 Bug：
  - `GitHubClient.request()` 强制设置 `cache: 'no-store'` 与 `Cache-Control: no-cache, no-store, max-age=0`，`getBranchHead()` 附带 `?_ts=` 防缓存时间戳；
  - `DesktopAdapter` 持久化近期 `seenCommits`，`GitHubSyncEngine` 拦截已越过的旧祖先提交与 `remote.version < base.version` 降级回写，杜绝任何代理缓存或副本延迟触发的内容回退。
- 修复列表父项为空时 `1.` 与子项 `1.1` 挤压在同一行的排版错位问题（为 `li[data-num] > p` 与直接嵌套子列表补齐行高占位）。

- Fixed the root cause of newly written notes suddenly reverting with `Updated from file` seconds after syncing (Electron `net.fetch` honoring GitHub's 60s `max-age` cache on `GET /git/ref/heads/main`):
  - `GitHubClient.request()` now enforces `cache: 'no-store'` + `Cache-Control: no-cache, no-store, max-age=0`, and `getBranchHead()` appends a `?_ts=` cache buster;
  - `DesktopAdapter` persists recent `seenCommits` and `GitHubSyncEngine` rejects stale ancestor commits and `remote.version < base.version` downgrades.
- Fixed empty parent list items collapsing `1.` and nested `1.1` onto the same line in both sticky and workspace CSS.

## 1.23.2 — 2026-12-29

- 修复大纲列表项与待办项左侧折叠/展开箭头被偏移裁切出可视区的问题（`.fold-toggle` 归位至编号左侧 `-22px`），展开状态常驻轻显、折叠状态高亮显示 `>` 展开图标。
- 修复写完内容后被后台同步或中文输入法自动覆盖/清空的严重数据丢失隐患：
  - `DesktopAdapter.readOne()` 改为实时读盘，消除异步云同步期间读取过期内存缓存导致新内容未保留冲突副本即被覆盖的问题；
  - `GitHubSyncEngine` 保护当前正在桌面编辑器打开的便签，双端冲突时把本地新写内容留在当前窗口、将远端旧版另存为独立冲突副本，杜绝后台同步倒灌覆盖当前视窗；
  - 移除 `compositionend` 同步触发 `synchronize()` 的竞态窗口，在主便签与 Workspace 中统一以 ProseMirror `cleanDoc` 基线校验未落盘输入，避免中文输入法提交瞬间被旧文件重载清空；
  - `save` IPC 校验目标笔记 ID、干净保存不再回声触发自身窗口重载，Workspace 冲突保存同步保留原有看板/页面归属。

- Fixed clipped left-gutter fold/expand chevrons on numbered lists and tasks (`.fold-toggle` aligned at `-22px` next to the item number) with persistent subtle visibility when expanded and high-contrast chevron indicator when collapsed.
- Fixed critical post-edit overwrite/wipe races across sync, IME, and editor reload:
  - `DesktopAdapter.readOne()` now reads fresh bytes from disk instead of stale in-memory cache during async cloud downloads;
  - `GitHubSyncEngine` preserves active local typing in place when a currently open note conflicts with remote, saving the remote version as a conflict copy;
  - Deferred post-`compositionend` sync past ProseMirror's flush window and guarded `synchronize()` / `refreshIfClean()` with an immutable ProseMirror `cleanDoc` baseline;
  - Validated target note ID on `save` IPC, suppressed self-echo reload after clean saves, and preserved Workspace board/page links on conflict copies.

## 1.23.1 — 2026-12-28

- 修复 All notes 默认 All 视图隐藏文件夹内普通便签的问题，同时保持纯 Workspace Pages 默认隐藏；归档或删除后自动选取优先普通便签与文件夹便签，不再跳过文件夹便签而反复新建空白页。
- 保留桌面主便签 1.22.2 工具栏设计，为移动端便签补充工具栏本地选图入口并同步更新文档。修复 Refer 待办勾选聚焦期间进度与删除线滞后、手动检查更新吞掉错误信息、删除最后一个文件夹后 Board 自动复活、新建仅大小写不同的文件夹产生重复标签，以及移动端切换页签后残留文件夹栏与浮层菜单的问题。
- 补齐移动端 Refer 删除画板、管理连线（标签/虚实线/删除）、删除单条任务、清除卡片颜色与 Sub-board 同步改名；补齐移动端 Board 按列名与属性显示名搜索、Select 选项新增、Pages 移除/删除与分享单端更新自动拉取；优化桌面源码模式实时标题、窄窗标题栏防溢出、Move page 按钮样式与离线 PWA 字体预缓存。

- Restored foldered notes in the default All notes view while keeping standalone Workspace Pages hidden by default; archive and delete auto-selection now falls back to foldered notes instead of spawning blank Untitled notes.
- Kept the 1.22.2 desktop sticky toolbar design, added a local image picker button to the mobile Notes toolbar, and aligned README docs. Fixed Refer to-do checkbox feedback while focused, manual update check error reporting, last-folder Board resurrection, case-duplicate ghost folders, and mobile folder bar/popover leaks across tabs.
- Added mobile Refer board deletion, line editing/style/deletion, task deletion, tint clearing, and synced Sub-board renaming; aligned mobile Board search with column and option labels, added Select option creation, Pages removal/deletion, and single-side share auto-pull; refined Source-mode live titles, narrow titlebar overflow, Move page button styling, and offline PWA font caching.

## 1.23.0 — 2026-12-28

- 手机可编辑 Refer 画布和管理看板、页面。两端同时修改画布时保留冲突副本。文件夹可以改名或移除，笔记和页面保留。桌面便签和手机支持编辑 Markdown 原文。
- 桌面增加检查更新、自动更新开关和定位另一编辑窗口的入口。Refer 支持卡片配色、虚线、列内排序、修改链接和重试预览。
- 统一筛选、操作确认、分享页用语和只读提示。按服务能力显示登录编辑和设备配对入口。

- Edit Refer canvases and manage boards and pages on mobile. Concurrent canvas edits retain a conflict copy. Rename or remove folders while keeping notes and pages. Edit Markdown source on desktop and mobile.
- Check for updates, control automatic updates or locate another editor on desktop. Refer adds card colors, dashed lines, column ordering, URL editing and preview retries.
- Filters, confirmations, share copy and read-only guidance are more consistent. Sign-in and pairing appear on compatible services.

## 1.22.1 — 2026-12-28

### 中文

- 工作区切换页面和关闭侧栏前先保存。保存失败时保留草稿。表格源码、画布待办和日程详情在刷新时保留输入。
- 删除前确认并保存，回收站失败时保留文件。归档的工作区笔记可以恢复。桌面分享检测网页版本冲突，允许选择版本并保留副本。
- 支持全文搜索、看板改名、按列名筛选、插图和有序列表。修复文件夹跨端同步、页签标题、色调和等待上传提示。
- 移动版补齐文件夹和缩进操作。网页编辑与分享服务的新版保护需要对应服务部署后生效。
- Windows x64 压缩包不含数据目录。使用自动更新时保留现有数据。手动更新请先正常退出，只替换程序文件。

### English

- Workspace saves before changing pages or closing a side panel. Failed saves retain drafts. Source edits, Refer tasks and calendar text survive refreshes.
- Confirm and save before recycling notes. A failed recycle keeps the file. Archived workspace notes can be restored. Desktop sharing detects web conflicts and keeps both versions when resolving them.
- Search full text, rename boards, filter by column label and use visible image and numbered list controls. Folder sync, tab titles, tone and pending upload feedback are improved.
- Mobile adds folder and indentation controls. Web editor and server protections require a matching service deployment.
- The Windows x64 archive excludes user data. Automatic updates preserve the existing library. For manual upgrades, quit normally and replace only application files.

## 1.21.6 — 2026-12-25

- **Workspace 侧边栏与交互全面优化**：
  - 彻底移除侧边栏 `REFER` 与 `PAGES` 叶子项前的装饰性小圆点（`.navLeafDot`），列表层级更纯净利落；同时将工具栏无序列表图标升级为纯净 SVG，清理工作台冗余中点分隔符。
  - 显著加大侧边栏分组头 `REFER` / `BOARDS` / `PAGES` 的 `+` 新建按钮（由原先继承 `10.5px` 的小字符升级为 `18px` 高清加粗 SVG 图标与 `30px` 圆形点击热区），同步放大行内子页 `+` 与看板列头 `+` 按钮。
  - 修复侧边栏多个看板撑满时挤压 `PAGES` 区域与底部页面被截断的问题，改为 `.sideBody` 统一流畅滚动，顶部品牌栏与底部按钮保持固定。
- **Workspace 补齐 Markdown Source 编辑模式 & 修复代码块只读误判**：
  - 修复 `requiresSource()` 未跳过围栏代码块与行内代码导致含 `<tag>` 或 `|` 的技术文章被误判为只读的问题。
  - 为 Workspace 全页与侧边预览抽屉补齐完整的 Markdown **Source** 原地编辑与实时预览切换，含表格/HTML 的文档不再被锁死为只读，点击 `Edit source` 即可原地编辑并自动同步。
- **修复三处数据保存可靠性隐患与一处云端分享鉴权漏洞**：
  - 修复 Workspace 异步保存期间继续打字可能丢失尾字（`dirtySeq` 并发追踪）、冲突保存后未同步更新 `noteId`、以及关闭窗口 `beforeunload` 异步保存来不及落盘（新增同步 `ws-save-note-sync`）的问题。
  - 为 Workspace 顶部删除笔记按钮补齐确认弹窗，防止误触删文。
  - 加固分享服务 Google 登录白名单校验为 Fail-Closed（未配置允许邮箱时拒绝登录），并将管理密钥哈希比对改为恒定时间比较。

## 1.21.0 — 2026-12-21

- **Workspace 新增对齐 Milanote 的「Refer」视觉参考画板（情绪板 / 灵感板）**：
  - 侧边栏新增独立 **REFER** 分区（支持多画板与无限层级嵌套子画板、拖拽重排与顶栏面包屑返回），完全不干扰原有看板与便签。
  - **无限自由画布与左侧纯图标工具栏**：支持 **Note**（双击空白处即放）、**Link**（粘贴任意公开 URL 生成单一不可拆解的书签卡片，自动读取 Windows 系统代理抓取 OG 标题/简介与封面图并双击浏览器打开）、**Image**（剪贴板粘贴、从资源管理器直接拖入多张图片或弹窗选择，自动存入 `data/notes/assets/` 并支持双击全屏灯箱预览）、**To-do**（实时 `done/total` 进度清单）、**Column**（Milanote 标志性竖向堆叠栏，卡片拖入自动排列、拖出恢复自由摆放）、**Sub-board**（嵌套子画板卡片，双击进入）、**Color Swatch**（HEX 色卡与一键复制色值）以及 **Line**（卡片间贝塞尔箭头连线与双击标签）。
  - 支持框选多选、拖拽吸附参考线、拖动右下角调整卡片尺寸（图片保持比例）、一键 **Tidy** 整理成网格、平滑锚点缩放（`Ctrl+滚轮`，适配 Windows 高 DPI 缩放比）、`Space` 拖动平移、右键菜单与完整 `Ctrl+Z` / `Ctrl+Shift+Z` 撤销重做。
  - **全自动云同步**：所有 Refer 画板结构（`workspace.json`）及引用的本地图片/外链封面（`notes/assets/*`）均随私有 GitHub 仓库双向同步，移动端 `BrowserWorkspace` 合并时完整保留 Refer 数据。
- **Added Milanote-aligned Visual Refer Boards (Moodboards) to MulaNotes Workspace**:
  - Added a dedicated **REFER** section in the Workspace sidebar with nested sub-boards, drag-reordering, and breadcrumb navigation.
  - Built an infinite freeform visual canvas with an icon-only Milanote tool dock: **Notes** (double-click empty canvas to drop), **atomic non-editable Link cards** (paste URLs with SSRF-safe & Windows system-proxy metadata/cover fetching, double-click to open), **Image cards** (paste/drag-drop/pick saved under `data/notes/assets/` with full-size Lightbox), **To-do cards**, **Column stack containers** (drag cards in/out), **Sub-board tiles**, **Color Swatch cards**, and **SVG Connector Lines**, plus marquee multi-select, snap guides, Tidy Grid, Windows-DPI-calibrated `Ctrl+Wheel` zoom, and full Undo/Redo.
  - Extended GitHub Cloud Sync (`src/github-sync.js`) and `BrowserWorkspace` to automatically sync Refer boards and their referenced image assets across devices.

## 1.20.4 — 2026-12-20

- 主屏幕版竖屏时，Notes、Board 和 Calendar 的底栏按钮更靠近屏幕底部。底部安全区为 34 CSS 像素时，按钮下方留白从 40 缩到 26 像素，按钮高度保持不变。笔记列表下沿跟随底栏。
- Lowered the Home Screen tabs in portrait, keeping the same tap targets and aligning the notes drawer with the bar.

## 1.20.3 — 2026-12-20

- 调整主屏幕版 MulaNotes 的页面高度，修复部分 iPhone 竖屏下底部导航栏下方多出一条空白的问题。Notes、Board、Calendar 共用同一套高度计算，并保留 Home 指示条的安全距离。
- 从后台返回、切换横竖屏或收起键盘后重新计算可用高度。普通浏览器标签页继续使用浏览器提供的可视范围。
- Corrected the extra bottom gap in the iPhone Home Screen layout. Notes, Board and Calendar share the same viewport sizing and recover after rotation, resume and keyboard dismissal.

## 1.20.2 — 2026-12-20

- **调整桌面端与移动端看板状态圆点配色**：
  - `In progress`（进行中）改为绿色圆点（`#3cc47c`），`Done`（已完成）改为中性灰色圆点，`Not started / To do` 保持空心灰圈。
- **Updated Board status indicator dot colors across desktop and mobile**:
  - Switched `In progress` to green (`#3cc47c`) and `Done` to neutral gray while keeping `Not started / To do` as a hollow ring.

## 1.20.1 — 2026-12-20

- **修复 iPhone 17 等 iOS 灵动岛机型独立 PWA 底部画面被裁切的问题**：
  - 将移动端主视口由易受 iOS `black-translucent` 高度错算影响的 `height: var(--app-height)` 改为 `position: fixed; inset: 0` 贴合真实屏幕边缘，仅在软键盘真正弹起（`kb-open`）时切换为键盘可视高度并自动隐藏底部导航栏，收起键盘后即时复位。
  - 完善 iPhone 顶部灵动岛（`env(safe-area-inset-top)`）、底部 Home Indicator（`env(safe-area-inset-bottom)` 及独立 PWA 模式兜底安全留白）和弹窗安全区高度适配。
  - 移动端全部输入/选择控件统一采用 `16px` 字号并补充 `maximum-scale=1`，彻底避免 iOS 聚焦输入框时触发页面放大导致底部和右侧画面被裁切。
- **Fixed bottom viewport clipping on iPhone 17 / iOS standalone PWA**:
  - Replaced `height: var(--app-height)` on `body` with `position: fixed; inset: 0` to eliminate iOS `black-translucent` / `100dvh` height miscalculations, applying keyboard height (`kb-open`) only while the soft keyboard is open and hiding the bottom tab bar during typing.
  - Hardened Dynamic Island (`safe-area-inset-top`), Home Indicator (`safe-area-inset-bottom` with standalone fallback), and modal safe-area spacing, and standardized mobile form controls to `16px` with `maximum-scale=1` to prevent iOS focus auto-zoom.

## 1.20.0 — 2026-12-20

- **移动端 PWA 新增完整 Board（看板与 Pages）与 Calendar（日历）视图，全自动双向云同步**：
  - 手机端底部新增 iOS Liquid Glass 导航栏（**Notes** / **Board** / **Calendar**），单手一键切换便签、看板工作台与日历。
  - **移动端 Board & Pages**：接入私有 GitHub 仓库 `workspace.json` 双向同步，支持多看板切换、横向滑动分栏看板与列快速跳转、搜索筛选、按任意单选属性分组、卡片详情弹层一键切换状态列与编辑属性（Priority、Tags、Due date、Checkbox、Text）、新建看板/列/卡片、嵌套 Pages 树浏览与新建，以及直接进入共享 Tiptap 大纲（完整保留 `1. / 1.1 / 1.1.1` 层级编号）与思维导图编辑（附一键返回 Board/Pages 横条）。
  - **移动端 Calendar**：支持 **Agenda（月历网格 + 日程圆点 + 当日与近期日程列表）**、**Day（24 小时时间轴）**、**3 Days（三日时间轴）** 与 **Linked（仅看关联便签日程）** 筛选；点击日程可查看并编辑日程正文内容（经 GitHub 同步由桌面端自动回写 Google Calendar），关联便签一键跳转打开。
  - **桌面端日历快照云同步增强**：`calendar.cjs` 新增前后 120 天（-30d ~ +90d）Google Calendar 日程快照同步至私有仓库 `calendar-sync.json`（不含参与者及 OAuth 令牌），并自动消化移动端写回的日程正文编辑（`pendingContentEdits`）。
- **Added full Mobile PWA Board (Kanban & Pages) and Calendar views with automatic two-way cloud sync**:
  - Added a neutral iOS Liquid Glass bottom tab bar (**Notes** / **Board** / **Calendar**) for one-handed mobile switching.
  - **Mobile Board & Pages**: two-way `workspace.json` GitHub sync with multi-board tabs, horizontally swipeable snap columns, column jump pills, search & group-by switching, card detail sheet with 1-tap column/status moves and property editing, nested Pages tree, and seamless opening in the shared Tiptap Outline (`1. / 1.1 / 1.1.1`) & Mind Map editor with a back strip.
  - **Mobile Calendar**: **Agenda** (month grid with event dots + daily/upcoming list), **Day**, and **3 Days** timeline views plus **Linked** filter, two-way event content editing (flushed to Google Calendar via Desktop), and one-tap jump to linked notes.
  - **Desktop Calendar snapshot sync**: `calendar.cjs` now syncs a rolling 120-day Google Calendar snapshot (`eventsSnapshot`, excluding attendees/tokens) into private `calendar-sync.json` and automatically flushes mobile `pendingContentEdits` back to Google Calendar.

## 1.19.0 — 2026-12-19

- **日历日程支持正文内容双向同步，精简详情弹窗**：
  - 移除日历日程详情弹窗中的 `Open in Google ↗` 按钮。
  - 每个日程弹窗内新增可编辑的 `Content` 文本区与 `Save` 按钮（支持 `Ctrl+S` / `Ctrl+Enter`），读取 Google Calendar 的日程描述并直接通过 Google Calendar API 反向写回同步（受邀/只读日程自动以只读展示，遇到 ETag 冲突自动重试一次）。
- **修复工作台（Workspace）顶栏控件重叠的 UI 问题**：
  - 修复 `workspace.css` 缺少 `[hidden]{display:none !important}` 导致看板模式下同时显示页面工具栏（`Mind map` / `Pop out Sticky` / `+ Subpage`）并挤压标题与 `Group / Status` 下拉框重叠的问题。
  - 优化 `.topContext` 与 `.boardTitleInput` 自适应收缩与省略样式，窄窗口下看板标题也不会与右侧控件重叠。
- **Two-way editable Calendar event content & streamlined event modal**:
  - Removed the `Open in Google ↗` button from the Calendar event details dialog.
  - Added an editable `Content` textarea and `Save` button (`Ctrl+S` / `Ctrl+Enter`) to every Calendar event, reading and patching Google Calendar `description` two-way (with read-only mode for locked/non-owned events and automatic 412 ETag retry).
- **Fixed Workspace top bar overlap**:
  - Added `[hidden]{display:none !important}` in `workspace.css` so hidden `#pageControls` / `#boardControls` never render simultaneously and crush the top bar.
  - Made `.boardTitleInput` shrink gracefully (`width:100%; min-width:0; text-overflow:ellipsis`) so long board titles never collide with `Group / Status` controls.

## 1.18.5 — 2026-12-19

- 调亮应用图标的紫色底色至 `#4C1D95`（描边 `#6D28D9`），在 Windows 深色任务栏与开始菜单小尺寸下也能一眼辨识为清晰的紫色，界面仍保持黑灰极简主题不变。
- Brightened the app icon purple background to `#4C1D95` (stroke `#6D28D9`) so it reads unmistakably purple at small sizes on a dark Windows taskbar while keeping the neutral dark UI unchanged.

## 1.18.4 — 2026-12-19

- **彻底解决大批量便签同步触发 GitHub 403 二级限流的问题**：所有 `.md` 便签与 JSON 配置改为通过 GitHub `POST /git/trees` 内联 `content` 分块批量提交（每块 ≤150 条 / ≤3 MB），429 条便签从 430+ 次请求骤降至 3~5 次请求，不再触发二次限流；同时准确区分 HTTP 403 限流与 401 令牌失效提示。
- **Eliminated GitHub 403 secondary rate limits during large note syncs**: switched Markdown notes and JSON metadata from per-file `POST /git/blobs` to chunked inline `content` entries in `POST /git/trees` (≤150 files / ≤3 MB per chunk), cutting 429-note pushes from 430+ API calls to ~5 calls, and distinguished 403 rate limits from invalid-token errors.

## 1.18.3 — 2026-12-19

- 移除 `⋯` 菜单底部的 `Check for updates` 按钮和 `Auto-update` 复选框，默认始终开启后台自动更新（启动后与每小时静默检测下载，就绪后自动在退出时或点击横幅完成更新）。
- Removed the `Check for updates` button and `Auto-update` checkbox from the `⋯` menu; automatic background updates are now always enabled by default (checking after launch and hourly).

## 1.18.2 — 2026-12-19

- **修复数百条便签/卡片下切换窗口严重卡顿的问题（性能数量级优化）**：
  - `store.cjs` 引入基于 `mtimeMs + size` 的内存缓存与 `readCached()`，未修改的文件不再重复读盘与计算 SHA-256。
  - 消除 `workspace-store.cjs`、`cloud-desktop.cjs` 与 `src/github-sync.js` 中循环调用 `store.read()` 触发的 $O(N^2)$ 全目录同步（429 条便签时从单次切窗约 36 万次同步读盘降至近零读盘、毫秒级响应）。
  - 云同步批量写入 `cloud-state.json` 合并为单次落盘，并对 GitHub blob 上传引入 8 路并发，大幅提升几百条便签批量同步速度。
- **Fixed severe UI freeze when focusing MulaNotes with hundreds of notes/cards**:
  - Added `mtimeMs + size` stat caching and `readCached()` in `store.cjs` so unchanged `.md` files are never re-read or re-hashed.
  - Eliminated $O(N^2)$ directory rescans in `workspace-store.cjs`, `cloud-desktop.cjs`, and `src/github-sync.js` (reducing 429-note focus/snapshot cycles from ~365k synchronous disk reads to milliseconds).
  - Batched `cloud-state.json` base writes into a single atomic flush and added 8-way bounded concurrency for GitHub blob uploads.

## 1.18.1 — 2026-12-19

- 修复 Google Calendar 跨设备云同步 OAuth 客户端字段名校验（`client_id` / `client_secret`），确保导入 Desktop JSON 后自动加密写入 `calendar-sync.json` 并在其他设备正确解密恢复。
- 修复 Google Calendar 授权与 API 请求（`google-calendar.cjs`）默认使用 Electron `net.fetch`，自动兼容 Windows 系统代理，解决代理环境下无法连接 Google 授权/日历接口的问题。
- Fixed Google Calendar cross-device OAuth client box field validation (`client_id` / `client_secret`) so imported Desktop JSON syncs and decrypts cleanly across devices via `calendar-sync.json`.
- Updated `google-calendar.cjs` to default to Electron `net.fetch` so Google OAuth and Calendar API requests automatically respect Windows system proxy settings.

## 1.18.0 — 2026-12-19

- 新增独立 **Workspace 工作台窗口（Notion 式 Database Board 看板 + 嵌套 Page 页面）**，与轻便签窗口彻底隔离、互不干扰：
  - 点击标题栏看板图标或按 **Ctrl+Alt+B** 打开独立大窗，左侧折叠导航管理多个 **Boards** 与可无限嵌套的 **Pages** 树。
  - **Board 看板**：支持按任意单选属性分组（默认 `Status`：To do / In progress / Done，可切换按 `Priority` 或自定义属性分组）、拖拽卡片跨列与排序、新增/重命名/删除列、自定义属性（Select、Multi-select 标签、Date、Text、Checkbox）、筛选搜索及实时待办进度角标（如 `1/2` / `✓`）。
  - **Side Peek 侧滑抽屉 & Full Page 页面**：点击卡片以侧边抽屉打开，一键展开为全页或 **Pop out Sticky（弹出为桌面置顶便签）**；底层复用共享的 `<UUID>.md` 文件、Tiptap 大纲（完整保留 `1. / 1.1 / 1.1.1` 层级编号与折叠）与思维导图，无 YAML frontmatter 污染；普通 `Ctrl+N` 便签不会挤占看板，需要时可在便签 `⋯ → Add to Board / Pages` 或工作台「Add from Sticky Notes」一键双向关联。
- **Google Calendar 跨设备云同步**：通过私有 GitHub 仓库自动同步日程关联与本地加密的 Desktop OAuth 客户端配置（`calendar-sync.json`，使用 AES-256-GCM 密文存储，绝不明文上云），换电脑同步后无需重复申请或导入 JSON，直接点 Sign in 即可恢复所有关联。
- **修复 GitHub 空仓库首次同步报错（HTTP 409）与系统代理兼容**：在全新空仓库首次推送前先自动初始化首个 commit 再上传 blob，桌面端优先使用 Electron `net.fetch` 自动遵循 Windows 系统代理；`workspace.json` 与 `calendar-sync.json` 同步纳入原子提交。
- Added an independent **Workspace window (Notion-style Database Boards & nested Pages)** cleanly separated from lightweight Sticky Note windows:
  - Open via the title-bar board icon or **Ctrl+Alt+B**; manage multiple Boards and nested Pages in a collapsible sidebar.
  - **Boards**: group by any Select property (default `Status` or `Priority`), drag-and-drop cards across columns and reorder, add/rename/delete columns, define custom properties (`select`, `multi_select`, `date`, `text`, `checkbox`), filter cards, and display live to-do progress badges.
  - **Side Peek & Full Page**: click any card for Side Peek, expand to Full Page, or **Pop out Sticky** to open the exact same `.md` file as a floating sticky window; reuses Tiptap Outline (`1. / 1.1 / 1.1.1` hierarchical numbering) and Mind Map with zero YAML frontmatter clutter; plain sticky notes stay out of boards until explicitly attached.
- **Cross-device Google Calendar sync**: automatically syncs note↔event links and an AES-256-GCM encrypted OAuth Desktop client box (`calendar-sync.json`) through your private GitHub sync repo so switching computers does not require re-creating or re-importing OAuth JSON.
- **Fixed empty GitHub repo first-sync 409 error & system proxy support**: bootstraps the initial commit before creating Git blobs on empty repositories and defaults desktop cloud requests to Electron `net.fetch` for Windows system proxy compatibility; `workspace.json` and `calendar-sync.json` commit atomically alongside notes.

## 1.17.0 — 2026-12-19

- 新增 **GitHub 私有仓库全自动云同步**（`src/github-sync.js`）：在 `⋯ → Cloud sync` 填写私有仓库与访问令牌（通过 Windows DPAPI 本地加密保存，拒绝公开仓库防泄漏）即可全程自动同步所有 `.md` 便签与图片附件。应用启动、编辑保存、色调/归档/删除变更、外部文件修改、切回窗口、后台轮询（每 30 秒）及退出前均自动同步；支持单次原子提交、空仓库自动初始化、远端无改动快速跳过、网页端直接修改自动拉取，以及并发冲突保留双版本副本。
- 全面取消手动备份入口与冗余操作：
  - 移除 Cloud sync 对话框中的手动开关（`Enable cloud sync` / `Pause sync`）与 `Sync now` 按钮，连接后全程自动同步。
  - 移除 `⋯` 菜单中的 `Import .md file` 与 `Export .md file` 手动导入/导出项。
  - 停止每次保存生成本地 `.md.bak` 备份文件，由原子写盘与 GitHub 版本历史替代。
  - 公开分享页取消手动 `Update snapshot` 按钮与脏标提示，已分享便签在本地编辑或改色调后自动同步更新到原链接。
- Added **fully automatic GitHub private-repository cloud sync** (`src/github-sync.js`): connect a private repository and personal access token under `⋯ → Cloud sync` (encrypted locally via Windows DPAPI; public repositories are rejected) to automatically sync all `.md` notes and image attachments on launch, edits, tone/archive/delete changes, external disk updates, focus, background polling (every 30s), and before quit. Uses atomic Git commits, empty-repo bootstrapping, idle commit-SHA fast-path, direct GitHub web-edit pull detection, and 3-way conflict preservation.
- Removed all manual backup workflows:
  - Removed the manual Cloud sync toggle (`Enable cloud sync` / `Pause sync`) and `Sync now` button; syncing runs automatically whenever connected.
  - Removed `Import .md file` and `Export .md file` from the `⋯` menu.
  - Stopped writing local `.md.bak` files on save, relying on atomic disk writes and GitHub commit history.
  - Removed the manual `Update snapshot` button and dirty hint in the Share dialog; edits to shared notes now auto-sync to the existing share link.

## 1.16.5 — 2026-12-17

- 仅应用图标使用深紫底色 `#170034`，保留原有的白色 m 和书脊。桌面编辑器、列表、菜单和日历恢复 1.16.2 的黑灰深色主题。各条便签的亮度设置不变。
- Only the app icon uses the deep purple background `#170034`, with the original white m and book spine. The desktop editor, list, menus and calendar return to the black and gray dark theme from 1.16.2. Saved note brightness settings are unchanged.

## 1.16.4 — 2026-12-17

- 桌面版默认深色背景改为 `#170034`。编辑器、笔记列表、菜单和日历采用同一套深紫配色。浅色模式和各条笔记已保存的亮度不变。
- The default desktop dark background is now `#170034`. The editor, note list, menus and calendar share the same deep purple palette. Light mode and saved per-note brightness settings are unchanged.

## 1.16.3 — 2026-12-17

- 桌面深色模式采用暗紫底色与浅色文字，覆盖编辑器、笔记列表、菜单和日历。保留浅色模式、亮度滑杆和每条笔记的原有色调值。
- The desktop dark theme now uses dark plum backgrounds and light text in the editor, note list, menus and calendar. Light mode, the tone slider and saved per-note values remain available.

## 1.16.2 — 2026-12-16

- 修复粘贴或拖入图片时重复插入两张相同图片并保存两份素材文件的问题：在 Chromium/Electron 中，同一张图会同时出现在 `dataTransfer.files` 与 `dataTransfer.items` 中且 `item.getAsFile()` 返回不同对象引用，原引用去重失效；现优先读取 `files`（无图片时再回退 `items`）并补充签名去重。
- Fixed pasting or dropping images inserting two identical copies and saving duplicate asset files: Chromium/Electron exposes the same image in both `dataTransfer.files` and `dataTransfer.items` with distinct `File` wrapper instances from `item.getAsFile()`, bypassing reference-only deduplication; now prefers `files` with fallback to `items` and key-based deduplication.

## 1.16.1 — 2026-12-15

- 英文字体切换为 **Sk-Modernist**（内置 `Sk-Modernist-Regular`、`Sk-Modernist-Bold` 及行内代码 `Sk-Modernist-Mono`），同步覆盖桌面主窗口、日历窗口、思维导图节点测宽、移动端 PWA 与公开分享页；中文继续平滑回退系统字体。
- Switched Latin/English typography to **Sk-Modernist** (bundled `Sk-Modernist-Regular`, `Sk-Modernist-Bold`, and `Sk-Modernist-Mono` for inline code) across the desktop app, calendar window, mind map canvas text measurement, mobile PWA, and public share page, with clean CJK system fallback.

## 1.16.0 — 2026-12-15

- 新增免登录只读分享页（`/s/<token>`）：点击工具栏链接图标或 `⋯ → Share link` 可将当前便签发布为公开只读快照链接，访客无需任何账号登录即可查看。
- 分享页原生支持 **Outline（大纲）与 Mind Map（思维导图）实时切换**，完整保留层级编号（`1.` / `1.1` / `1.1.1`）、分支折叠、待办进度统计、明暗主题切换、图片灯箱预览与一键复制 Markdown。
- 采用**手动快照更新**机制：本地编辑不会自动泄漏到公开页面，直到你手动点击 **Update snapshot**（保持原链接不变）；支持一键 **Stop sharing** 立即撤销链接，图片按单条分享白名单受控访问且全站设置 `noindex` / `no-referrer`。
- Added a zero-login read-only share page (`/s/<token>`): click the toolbar link button or `⋯ → Share link` to publish a read-only snapshot link that anyone can open without signing in.
- The share page supports live switching between **Outline** and **Mind Map**, preserving hierarchical numbering (`1.` / `1.1` / `1.1.1`), branch folding, to-do progress badges, light/dark toggle, image lightbox preview, and one-click Copy Markdown.
- Uses **manual snapshot updates**: local edits stay private until you click **Update snapshot** (keeping the same URL); **Stop sharing** revokes access immediately, images are restricted per-share via an asset allowlist, and share pages send `X-Robots-Tag: noindex, nofollow` and `Referrer-Policy: no-referrer`.

## 1.15.1 — 2026-12-14

- 缩小 All notes 便签卡片尺寸：桌面端卡片网格最小宽度 `150px → 112px`，比例由 `2:3` 调整为更紧凑的 `5:6`，同步微调内边距与字号（窄窗下同屏可一次看到更多便签）；移动端同步收紧卡片网格。便签存储与其余功能不变。
- Made All notes cards smaller: reduced desktop minimum column width from `150px` to `112px` and changed card aspect ratio from `2:3` to a more compact `5:6`, with matching padding and typography adjustments so more notes fit on screen at once; tightened mobile card sizing to match. Note storage and other features are unchanged.

## 1.15.0 — 2026-12-14

Windows 版新增应用内日历窗口。点击标题栏日历图标或按 **Ctrl+Alt+C**，查看 Google 主日历的日、三日或周视图。小月历和当天议程帮助定位日期，时间轴区分全天、跨午夜和重叠事件。点击 **Linked to notes** 筛选已关联日程，在详情中点 **Open note** 回到便签。邀请和重复日程也可查看，双向编辑仍限符合条件的个人日程。

Windows gains a calendar window. Click the title-bar calendar or press **Ctrl+Alt+C** to see your primary Google calendar in day, three-day or week view. Navigate with the mini month and daily agenda. The timeline handles all-day, overnight and overlapping events. Filter with **Linked to notes** and choose **Open note** in event details. Invitations and recurring events are visible. Two-way editing remains limited to eligible personal events.

## 1.14.1 — 2026-12-14

修复 Windows 版点击 **Restart to Update** 后程序退出、更新未安装且窗口没有重新打开的问题。独立助手会等待主程序退出，完成替换后按请求重新启动。便签格式不变。 本版保留 1.14.0 的 Google Calendar 双向同步。

Fixed a Windows issue where **Restart to Update** closed MulaNotes without installing the update or reopening the app. A standalone helper waits for the app to exit, replaces the program files and relaunches it when requested. The note format is unchanged. This release retains two-way Google Calendar sync from 1.14.0.

## 1.14.0 — 2026-12-14

- Windows 版支持 Google Calendar 双向同步。每张便签可新建或关联主日历中一个无受邀人、不重复的个人日程，支持编辑日程标题、时间和全天日期。同步范围不含便签正文和图片。
- Google OAuth 桌面客户端 JSON 由使用者导入。凭据与关联在本机加密，支持离线重试、冲突选择和解除关联。应用运行时约每分钟检查更新。
- Added two-way Google Calendar sync on Windows. Each note can create or link one personal, non-recurring event without guests on the primary calendar. Edit event titles, times and all-day dates. Note bodies and images stay out of Calendar.
- Import your own Google OAuth Desktop app JSON. Credentials and links are encrypted locally, with offline retries, conflict choices and unlinking. The app checks for changes about once a minute while running.

## 1.13.1 — 2026-12-08

- 收紧 All notes 列表：卡片间距 14→8px、内边距 14→10px，标题间隔与预览行距同步缩小；保留 2:3 卡片比例和原有字号。
- Tightened All notes: reduced card gaps from 14 to 8px and padding from 14 to 10px, with closer title spacing and preview line height; retained the 2:3 card ratio and font sizes.


## 1.13.0 — 2026-12-08

- 品牌更名为 **MulaNotes**（原 Markdown Sticky），同步更新桌面窗口标题、开始菜单入口、打包可执行文件（`MulaNotes.exe`）、自动更新器与移动端 PWA 名称及 `manifest.webmanifest`。
- Rebranded the app to **MulaNotes** (formerly Markdown Sticky) across window titles, Start menu shortcut, Windows executable (`MulaNotes.exe`), auto-updater, and the mobile PWA manifest.
- 全新单色极简书脊线 `m` 图标（基于精修 `Suisse Works Bold` 字形轮廓，16–32px 独立小尺寸光学衬线加厚母版），替换全套 `icon.ico`（9 档分辨率）、`icon.png` 及 PWA `icon-192.png` / `icon-512.png`，保留内部本地存储键名与现有笔记/云同步数据完全兼容。
- Replaced all desktop and PWA icons (`icon.ico` across 9 sizes with optical small-size serif weighting, `icon.png`, `icon-192.png`, `icon-512.png`) with the new monochrome book-spine `m` mark based on refined `Suisse Works Bold` outlines, while preserving all internal storage keys and existing local/cloud note data.

## 1.12.1 — 2026-12-08

- 云端数据授权改为设备配对，ChatGPT 身份不再授予笔记或图片访问权限。电脑生成 5 分钟有效的一次性二维码/链接；手机保存独立设备凭据；电脑可撤销设备。
- Cloud data authorization now uses device pairing; ChatGPT identity no longer grants note or image access. Desktop generates a single-use QR code/link valid for 5 minutes; mobile stores its own credential, revocable from desktop.
- D1 只保存配对码与设备令牌的 SHA-256 摘要，配对码使用唯一约束防止并发重放；保留现有版本冲突处理、离线保存及 Windows 凭据加密。
- D1 stores only SHA-256 digests of pairing codes and device tokens, with a unique constraint preventing concurrent replay. Existing version-conflict handling, offline saving and Windows credential encryption remain in place.
- 配对后端已在当前受保护站点上线并通过真实 HTTPS 验证；托管入口的 ChatGPT 登录门禁仍未移除，因此尚未完成手机免账号访问。
- The pairing backend is deployed and verified over real HTTPS on the currently protected Site. The hosting gateway still requires ChatGPT sign-in, so account-free mobile access is not yet complete.

## 1.12.0 — 2026-12-08

### 新功能 / Added

- 在 All notes 列表中支持**新窗口打开（Open in new window）**：右键任意非当前窗口的便签卡片可选择 **Open in new window**，也可以直接 `Ctrl+点击` 或鼠标**中键点击**卡片在新窗口打开；归档便签同样支持一键恢复并在新窗口打开。移动端 PWA 自动隐藏该选项。
- Added **Open in new window** in All notes: right-click any note card (other than the active unarchived note) and choose **Open in new window**, or `Ctrl+click` / middle-click a card directly; archived notes are restored and opened in a new window. Hidden automatically in the single-window mobile PWA.
- 优化多窗口弹出定位（`window-bounds.cjs`）：若目标便签已有未重叠的屏内位置则保持原位；若无保存位置或会盖住当前窗口，优先并排贴放在原窗口右侧/左侧，空间不足时再按对角线错开并钳制在工作区内；同时仅在便签确实处于归档状态时才写入 `archived: false`，避免无谓触发云同步脏标。
- Improved multi-window placement (`window-bounds.cjs`): keeps non-overlapping on-screen saved bounds, otherwise places the new window side-by-side (right/left) or diagonally cascaded within the display work area; `open` IPC now only writes `archived: false` when the note is actually archived.

### 维护 / Maintenance

- 新增 `test/window-bounds.test.mjs`（4 项窗口定位测试）并扩展 `test/renderer.test.mjs` 与 `test/mobile.test.mjs`，全部 91 项测试通过三轮独立验收。
- Added `test/window-bounds.test.mjs` (4 placement tests) and expanded `test/renderer.test.mjs` and `test/mobile.test.mjs`; all 91 tests passed three consecutive acceptance passes.

## 1.11.0 — 2026-12-08

### 移动端与私有云 / Mobile and private cloud

- 新增复用 Tiptap、大纲、思维导图及层级编号的移动 PWA，包含本机保存、离线应用缓存、触控缩放和图片存储。
- Added a mobile PWA sharing Tiptap, outline, mind map and hierarchical numbering, with local saves, offline app caching, touch zoom and image storage.
- 新增私有 Sites D1 / R2 同步、版本条件写入、冲突副本、删除标记、图片传输和故障重试；桌面凭据使用 Windows 加密，上传由 Cloud sync 开关控制。
- Added private Sites D1 / R2 sync, versioned conditional writes, conflict copies, tombstones, image transfer and failure retries. Desktop credentials use Windows encryption; Cloud sync controls uploading.
- 新增自动验收循环，87 项测试连续通过三次，真实 HTTPS 双客户端及访问控制验证通过。物理手机触控和 PWA 安装未实机验证。
- Added an automated acceptance loop: 87 tests passed three times, plus live HTTPS dual-client and access-control checks. Physical-phone touch and PWA installation remain unverified.
- 使用方法、容量、隐私与部署限制见 [移动端与同步](docs/mobile-sync.md)。
- See [Mobile and sync](docs/mobile-sync.md) for use, capacity, privacy and deployment limits.

## 1.10.3 — 2026-12-07

### 改进

- 思维导图分支分组间距：不同父分支的子树之间新增明显纵向间隔（同级展开分支额外 `+22px`，顶层大分支额外 `+26px`），同组叶子节点仍保持紧凑 `8px`，让各分支块一目了然。

### 修复

- 修复思维导图中带层级编号（如 `1.1.1`）的短英文节点折行并轻微重叠的问题：测宽时按 `tabular-nums` 等宽数字 `0` 估算编号宽度，并改为按词/字逐行计算换行行数与节点高度。

### 维护

- 新增 1 项思维导图分组间距与短编号节点布局测试，共 70 项通过。

## 1.10.2 — 2026-12-07

### 调整

- 精简 All notes 卡片右键菜单：去掉与左键重复的「Open」，仅保留 **Archive / Restore** 与 **Delete**。

## 1.10.1 — 2026-12-07

### 修复

- 修复自动更新解压后重命名 `staged.tmp → staged` 偶发/必现 `EPERM` 及重试清理 `app.asar` 被占用的问题：在 Electron 中改用 `original-fs` 绕过 asar 虚拟文件系统句柄缓存，每次下载使用独立临时目录，并对目录重命名增加瞬时占锁重试。

### 维护

- 新增 1 项瞬时占锁重试测试，共 69 项通过。

## 1.10.0 — 2026-12-07

### 新功能

- 支持在便签中插入和编辑图片：直接 `Ctrl+V` 粘贴截图或图片、将本地图片文件拖进窗口，或点击工具栏图片按钮选择多张图片（支持 PNG / JPG / GIF / WebP / BMP / AVIF，单张上限 20 MB）。
- 图片以标准本地相对路径保存：文件自动原子写入 `data/notes/assets/<UUID>.<ext>`，Markdown 内记录标准 `![](assets/...)`，其他 Markdown 编辑器同样可读，并随 `data/` 一起备份与升级保留；应用内通过受限的 `note-asset://` 协议安全加载，不发起外部网络请求。
- 支持点击选中图片按 `Backspace` / `Delete` 删除、按 `Enter` 在图下换行、双击图片全窗大图预览；连插多图自动顺延光标不覆盖上一张。
- 含标准块级图片的便签不再被锁定为只读，All notes 预览显示 `[Image]`（或 alt 说明），思维导图中以图片节点展示；仅含表格、原始 HTML、脚注、引用式图片或行内混排图片的文件继续保持只读以防丢失内容。

### 维护

- 新增 3 项测试（涵盖图片本地存取与路径穿越拦截、Markdown 往返解析、工具栏插图/拖拽/粘贴全链路），共 68 项通过。

## 1.9.0 — 2026-12-07

### 新功能

- All notes 总列表中的每张便签卡片支持右键菜单：可直接打开、归档/恢复或删除该便签，右键时高亮当前选中卡片，按 `Esc` 优先关闭菜单而不关闭列表，方便连续整理多张便签。
- 在 `⋯` 菜单中新增「Delete this note」删除按钮，可直接删除当前便签。
- 删除便签时优先通过系统回收站移入回收站（Windows Recycle Bin），同时清理 `.md.bak` 与 `index.json` 索引；若该便签正于其他窗口打开会立即安全关闭且不回写草稿，若删除的是当前窗口便签则自动切换到下一张便签（无剩余便签时新建空白便签）。

### 维护

- 新增 2 项测试（覆盖存储层删除与路径校验、列表右键删除/归档与 `⋯` 菜单删除及防草稿回写保护），共 65 项通过。

## 1.8.0 — 2026-12-07

### 新功能

- 新增基于 GitHub Releases 的自动更新：启动后后台检查最新版本，静默下载 Windows 压缩包并强制校验 SHA-256（来自 `SHA256SUMS.txt` 或 GitHub 资产摘要），安全解压校验（禁止路径穿越与 `data/` 目录）后在窗口顶部出现简洁提示条。
- 支持一键「Restart to update」重启更新：先按正常关闭流程保存所有窗口中的未保存文字与导图编辑，退出后由独立更新助手安全替换程序文件并自动重启；不主动忽略提示时也可在正常退出应用后静默应用。
- 替换过程完全排除 `data/` 文件夹，仅同盘原子移动程序文件；若遇到文件占用或失败会自动回滚到旧版本，避免损坏程序或丢失便签。
- 在 `⋯` 菜单底部新增「Check for updates」按钮（显示当前版本）与「Auto-update」开关，可随时手动检查或关闭后台自动更新。

### 维护

- 新增 8 项自动更新测试（含版本比较、校验和拒绝、禁止 `data/` 压缩包拦截、真实 Windows 文件锁回滚及渲染层 UI 测试），共 63 项通过。

## 1.7.1 — 2026-11-12

### 改进

- 思维导图里直接滚动鼠标滚轮即可缩放（以光标为中心，平滑过渡），不必按 Ctrl；Shift+滚轮横向滚动。
- 按住鼠标中键拖动可平移画布，在节点上也可以；中键不会触发浏览器的自动滚动。

## 1.7.0 — 2026-11-12

### 新功能

- 所有列表项都显示层级编号（1. / 1.1 / 1.1.1），包括项目符号和待办；大纲与导图一致。中间隔着段落或标题时重新从 1 开始。
- 待办与折叠结合：包含待办的分支在行尾显示完成进度（如 2/5），统计分支内全部待办，全部完成显示 ✓；导图节点同样显示，勾选后实时更新。

### 调整

- 工具栏去掉 B（加粗）按钮；Ctrl+B 仍可用，已有的粗体不受影响。

### 维护

- 新增 3 项测试，共 54 项通过。编号规则写入 AGENTS.md。

## 1.6.1 — 2026-11-12

### 修复

- 整个窗口被放大、右上角按钮跑出窗口：Ctrl+= / Ctrl+− 和 Ctrl+滚轮会同时触发浏览器自带的页面缩放。现在页面固定 100%，缩放只作用于思维导图。
- 思维导图节点文字被截断成「工…」「素材…」：改为按真实字体测量宽度，长文字自动换行，节点高度随内容变化，始终显示全文。

## 1.6.0 — 2026-11-12

### 改进

- All notes 中点击便签在当前窗口打开，不再弹出新的小窗口；切换前自动保存。若该便签已在其他窗口打开，则切到那个窗口。
- All notes 显示两行内容预览（去掉 Markdown 符号，待办显示 ☐/☑），搜索也匹配预览内容；当前便签有边框标记。

### 维护

- 新增 2 项测试，共 50 项通过。

## 1.5.0 — 2026-11-11

### 新功能

- 嵌套编号列表显示层级编号 1. / 1.1 / 2.1.1，思维导图节点同样显示。编号随增删、缩进、拖动自动更新；只影响显示，文件仍为标准 Markdown。

### 维护

- 新增 2 项测试，共 49 项通过。

## 1.4.2 — 2026-11-11

### 修复

- 窗口有时点 × 关不掉：输入法处于组合状态（中文输入时常见，失去焦点后可能卡住）时，保存会一直等待，关闭被取消，窗口淡出后又弹回来。现在关闭时直接保存当前显示的文字并关闭；导图中正在编辑的节点也会先保存。只有真正的保存错误才会阻止关闭，并在状态栏提示。

## 1.4.1 — 2026-11-11

### 修复

- 导图缩放不流畅：以前每次缩放都重建整张导图并用 CSS zoom 重新排版。现在用 GPU 变换缩放、逐帧缓动，以鼠标位置为中心，触控板双指缩放连续跟手；缩放结束后文字重新清晰渲染。节点淡入只在首次打开导图时播放。

## 1.4.0 — 2026-11-11

### 新功能

- 标题栏可直接设置便签标题，保存为第一个 # 标题，同时作为列表名称和导图中心。
- 新便签默认深色；已有便签保持原色调。
- 导图模式下工具栏显示「＋ Child / ＋ Sibling / Rename / Delete」按钮。

### 修复

- 导图双击无法编辑：拖动用的指针捕获会把双击事件转给画布。改为在文档上监听拖动，并增加## 1.3.0 — 2026-11-11

### 新功能

- 思维导图可直接编辑：Tab 加子节点、Enter 加同级、双击/F2 改名、Delete 删除整枝、空格折叠、方向键选择、勾选待办。
- 拖动节点移动：拖到节点上成为子节点，拖到上/下边缘调整顺序；标题连同章节移动并自动调整层级。
- 拖空白处平移画布，Ctrl+滚轮缩放，Ctrl+Z / Ctrl+Y 撤销重做。
- 导图编辑即普通文档修改：自动保存为 Markdown，大纲同步更新。

### 维护

- 新增 8 项导图编辑测试，共 43 项通过。

## 1.2.0 — 2026-11-11

### 新功能

- 标题栏新增浅色/深色切换按钮（Ctrl+Shift+L）：按当前色调镜像切换，保持对应深浅；中间色调直接切到纯白或纯黑，确保每次都翻转。每张便签记住自己的选择，仍可用 Tone 滑块微调。

### 维护

- 新增 2 项测试，共 35 项通过。

## 1.1.0 — 2026-11-11

### 新功能

- 幕布式可折叠大纲：标题折叠整个章节，带子项的列表项折叠子列表；Ctrl+↑/↓ 折叠或展开光标处分支，加 Shift 作用于全部。光标移入折叠内容时自动展开。
- 标题大小自动：H 按钮按上下文选择层级（首个标题为 H1，其余跟随上方章节），Tab / Shift+Tab 在标题上降级/升级；H3–H6 字号层次更清晰。
- 一键思维导图视图（导图按钮或 Ctrl+Shift+M）：H1 为中心，标题与列表分支展开；单击折叠，双击跳回大纲，Ctrl+= / − / 0 缩放。两种视图共享折叠状态，每张便签记住上次视图。
- 折叠与视图切换只改变显示，不改写 Markdown 文件。

### 维护

- 新增 10 项大纲与导图测试，共 33 项通过。

## 1.0.1 — 2026-10-31

### 修复

- 程序运行期间新增 Markdown 便签后，“全部便签”列表不更新的问题；现在约一秒内自动发现新文件，列表已打开时也会刷新。
- 外部修改的便签会同步到未编辑的窗口；外部删除文件不会让整个列表加载失败。
- 外部修改与尚未保存的输入冲突时保留两份：外部文件不被覆盖，本地输入保存成标记为 Local copy 的新便签。
- 编辑器初始化、恢复选择区时的自动排版不再被误判为用户编辑，避免仅打开便签便重写文件。

### 维护

- 新增文件同步和并发编辑回归测试，共 23 项测试通过。
- 构建输出改为独立 release/，避免打包过程接触已安装程序的数据目录。
- 建立 GitHub 源码、开发日志和版本发布流程；发布包不包含个人便签。

安装本次修复后需要重新启动一次程序以加载新代码；之后新增或修改便签不需要重启。

## 1.0.0 — 2026-10-26

- 首个本地版本：即时 Markdown 排版、Tab 缩进、列表续写、待办复选框、多窗口、置顶、灰度主题及本地自动保存。

---

## English changelog

### 1.7.1 — 2026-11-12

**Improvements**
- In the mind map the plain mouse wheel zooms toward the cursor with easing, no Ctrl needed; Shift+wheel scrolls sideways.
- Hold the middle button and drag to pan, even over a node; the middle button no longer starts Chromium autoscroll.

### 1.7.0 — 2026-11-12

**Features**
- Every list item shows a hierarchical number (1. / 1.1 / 1.1.1), bullets and to-dos included, in the outline and the map. A paragraph or heading between lists restarts at 1.
- To-dos meet folding: branches containing to-dos show done / total (e.g. 2/5) at the end of their line, counting all to-dos inside, with ✓ when complete; map nodes show the same and update as you check items.

**Changes**
- Removed the B (bold) toolbar button; Ctrl+B still works and existing bold text is unchanged.

**Maintenance**
- Added 3 tests; all 54 pass. The numbering rule is recorded in AGENTS.md.

### 1.6.1 — 2026-11-12

**Fixes**
- The whole window got magnified and the title-bar buttons went off screen: Ctrl+= / Ctrl+− and Ctrl+wheel also triggered Chromium's page zoom. The page now stays at 100% and zoom applies only to the mind map.
- Mind-map labels were cut off (\### 1.6.0 — 2026-11-12

**Improvements**
- Clicking a note in All notes opens it in the same window instead of a new small window, saving first. If that note is already open elsewhere, that window comes forward.
- All notes shows a two-line content preview (Markdown markers removed, to-dos as ☐/☑); search matches previews too; the current note is outlined.

**Maintenance**
- Added 2 tests; all 50 pass.

### 1.5.0 — 2026-11-11

**Features**
- Nested numbered lists show hierarchical numbers 1. / 1.1 / 2.1.1, also on mind-map nodes. Numbers update with every insert, indent and drag; display only, the file stays standard Markdown.

**Maintenance**
- Added 2 tests; all 49 pass.

### 1.4.2 — 2026-11-11

**Fixes**
- The × button sometimes failed to close a window: during an IME composition (common with Chinese input, and it can stick after focus is lost) saving waited indefinitely, the close was cancelled and the window faded back in. Closing now saves the text as shown and closes; an open mind-map label edit is committed first. Only a real save error keeps the window open, with a status message.

### 1.4.1 — 2026-11-11

**Fixes**
- Mind-map zoom was choppy: each step rebuilt the whole map and relaid it out with CSS zoom. Zoom now uses a GPU transform eased per frame, anchored at the cursor, with continuous trackpad pinch; text re-sharpens when zooming stops. Node fade-in plays only when the map first opens.

### 1.4.0 — 2026-11-11

**Features**
- Set the note title in the title bar. It is saved as the first # heading and names the note in All notes and the mind-map root.
- New notes start dark; existing notes keep their tone.
- In mind-map view the toolbar shows ＋ Child / ＋ Sibling / Rename / Delete buttons.

**Fixes**
- Double-click did not edit map nodes: the pointer capture used for dragging retargeted dblclick to the canvas. Drag tracking now listens on the document, and clicking a node twice or typing on a selected node also starts editing.

**Maintenance**
- Added 3 tests; all 45 pass.

### 1.3.0 — 2026-11-11

**Features**
- Editable mind map: Tab adds a child, Enter a sibling, double-click/F2 renames, Delete removes a branch, Space folds, arrow keys select, task checkboxes toggle.
- Drag nodes to move them: onto a node to nest, onto its top/bottom edge to reorder. Heading sections move whole and take the new level.
- Drag the background to pan, Ctrl+wheel to zoom, Ctrl+Z / Ctrl+Y to undo and redo.
- Map edits are ordinary document edits: they autosave as Markdown and update the outline at once.

**Maintenance**
- Added 8 mind-map editing tests; all 43 pass.

### 1.2.0 — 2026-11-11

**Features**
- Light/dark switch in the title bar (Ctrl+Shift+L). It mirrors the current tone so the shade carries over; mid tones jump to pure white or black so every press flips. Each note keeps its choice; the Tone slider still fine-tunes.

**Maintenance**
- Added 2 tests; all 35 pass.

### 1.1.0 — 2026-11-11

**Features**
- Outliner-style folding: headings fold their section, list items with children fold their sub-list. Ctrl+Up/Down fold or open the branch at the caret, with Shift for everything. Moving the caret into folded content opens it.
- Automatic heading size: the H button picks the level from context (first heading H1, later ones match the section above); Tab / Shift+Tab on a heading moves it down / up a level. H3–H6 sizes now step down clearly.
- One-click mind map view (map button or Ctrl+Shift+M): the H1 is the root, headings and lists branch out. Click to fold, double-click to jump back to the outline, Ctrl+= / − / 0 to zoom. Both views share folds; each note remembers its last view.
- Folding and switching views only change the display and never rewrite the Markdown file.

**Maintenance**
- Added 10 outline and mind-map tests; all 33 pass.

### 1.0.1 — 2026-10-31

**Fixes**
- New Markdown notes created while the app is running now appear in All notes within about one second, even when the list is already open.
- External changes refresh clean windows; externally deleted files no longer break loading of the whole list.
- Conflicting external edits and unsaved typing retain both versions: the external file is preserved and local typing becomes a new note marked Local copy.
- Automatic formatting during editor initialization or selection restoration no longer counts as user editing, preventing files from being rewritten merely by opening them.

**Maintenance**
- Added file-sync and concurrent-edit regressions; all 23 tests passed.
- Builds now use a separate `release/` directory so packaging does not touch installed user data.
- Established GitHub source, development-log and versioned-release workflows. Release archives exclude personal notes.

Relaunch once after installing this fix to load the new code. Subsequent note creation and edits do not require a restart.

### 1.0.0 — 2026-10-26

First local version: instant Markdown formatting, Tab indentation, list continuation, to-do checkboxes, multiple windows, always-on-top, grayscale themes and local autosave.
