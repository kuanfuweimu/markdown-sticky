# MulaNotes

Source and releases: [kuanfuweimu/markdown-sticky](https://github.com/kuanfuweimu/markdown-sticky). See [CHANGELOG.md](CHANGELOG.md) for version history and [DEVLOG.md](DEVLOG.md) for development decisions and validation.

Local Markdown sticky notes for Windows with instant formatting: type `# `, `1. `, `- ` or `- [ ] ` and the heading, numbered list, bullet or to-do appears right away, like the everyday editing in Typora.

## Use

**Versions** on a library card opens the original and saved conflict copies for read-only comparison. Search includes their text. Independently filed notes keep their own cards.

Open **MulaNotes** from the Start menu, or double-click `win-unpacked/MulaNotes.exe`. Local editing needs no Node.js or internet connection. The app keeps a Start menu entry pointing at wherever this folder lives.

| Action | Shortcut |
| --- | --- |
| Indent / outdent list item | Tab / Shift+Tab |
| Continue list or numbering | Enter |
| End a list | Enter on an empty item |
| Global search across Sticky, Notes, Boards and Refer. Click a full path or use ↑ ↓ and Enter. | Ctrl+K |
| New note | Ctrl+N |
| Save | Ctrl+S (saving is automatic) |
| Bold | Ctrl+B (no toolbar button) |
| Undo / redo | Ctrl+Z / Ctrl+Shift+Z |
| Leave the editor | Esc, then Tab |
| Fold / open branch at caret | Ctrl+↑ / Ctrl+↓ |
| Fold / open everything | Ctrl+Shift+↑ / Ctrl+Shift+↓ |
| Heading down / up a level | Tab / Shift+Tab on a heading |
| Outline ↔ mind map | Ctrl+Shift+M |
| Zoom mind map | Mouse wheel (toward the cursor) or Ctrl+= / Ctrl+− / Ctrl+0 |
| Pan mind map | Drag the background, or hold the middle button and drag |
| Light ↔ dark | Ctrl+Shift+L |

## Numbering and to-dos

Every list item shows a hierarchical number, 1. → 1.1 → 1.1.1, whether it is a numbered item, a bullet or a to-do, in both the outline and the mind map. Tab goes one level deeper. To-dos keep their checkbox after the number. Any foldable branch that contains to-dos shows done / total (for example 2/5) at the end of its line, counting every to-do inside it; it turns into ✓ when all are done and updates as you check items, also in the mind map. The numbers are display only; the file keeps standard Markdown numbering, so other editors still read it.

## Title

Click the title at the top left of the window to name the note. It is stored as the note's first `# ` heading, so it also names the note in Library and becomes the centre of the mind map. Clearing it removes that heading.

## Outline and mind map

Every note is a foldable outline, in the spirit of outliner apps. Headings fold their whole section and list items with children fold their sub-list, from the arrow that appears in the left gutter. Folded branches show a … marker. The **H** button picks the heading size for you: the first heading becomes the title (H1), later ones match the section above; Tab / Shift+Tab move a heading down or up a level.

The map button next to ⋯ (or Ctrl+Shift+M) switches the same note to a mind map: the opening H1 is the root, headings branch by level and list items by indentation. The map is fully editable: click to select, **Tab** adds a child, **Enter** a sibling, double-click or **F2** renames, **Delete** removes a branch, **Space** folds, arrow keys move the selection. Drag a node onto another to make it a child, or onto its top/bottom edge to reorder; heading sections move whole and take the new level. Drag the background to pan, Ctrl+wheel to zoom, Ctrl+Z to undo. Map edits save to the same Markdown file and show up in the outline at once. Folding is shared by both views and never changes the file. Each note remembers which view it was last in.

## Workspace (Boards & Pages)

Click the board icon in the title bar or press **Ctrl+Alt+B** to open the independent Workspace window, keeping lightweight sticky windows uncluttered.

- **Boards**: Organize cards in Kanban columns grouped by any Select property (default `Status` or `Priority`), drag and drop across columns or reorder, add/rename/delete columns, define custom properties (`Select`, `Multi-select`, `Date`, `Text`, `Checkbox`), filter cards, and track live to-do progress (`2/5` / `✓`).
- **Pages & Side Peek**: Click any card to inspect and edit in Notion-style **Side Peek**, expand to **Full Page**, or click **Pop out Sticky** to open that exact `.md` note in a floating sticky window. Build nested page hierarchies in the sidebar. Every page reuses MulaNotes' Tiptap Outline (`1. / 1.1 / 1.1.1`) and Mind Map with zero YAML frontmatter clutter.
- **Sticky note isolation**: Plain sticky notes created with `Ctrl+N` stay out of your boards until you explicitly attach them via **⋯ → Add to Board / Pages** or **Add from Sticky Notes** in Workspace. All workspace structure (`workspace.json`) and Google Calendar links/OAuth client config (`calendar-sync.json`, encrypted) sync automatically with your private GitHub repository.

## Google Calendar on Windows

Click the calendar icon in the title bar or press **Ctrl+Alt+C**. After sign-in you can also choose **⋯ → Google Calendar → View calendar**. The separate window follows the light or dark theme of the note that opened it. Its day, three-day and Monday-based week views display the primary calendar, including invitations and recurring events. The visible window checks for changes about once a minute.

- Use **T** for today, **D** for day, **3** for three days, **W** for week and the arrow keys to move between periods. Pick a date in the mini month for that day's agenda. Click a date heading to zoom into that day.
- Choose **Linked to notes** to filter events. Select an event for details and use **Open note** to edit its schedule from the linked note. **Open in Google** is available from the linked note. Viewing an event does not link it or change it.

### First connection

Open **⋯ → Google Calendar**. For the first connection, [create or select a Google Cloud project](https://console.cloud.google.com/projectcreate), [enable Google Calendar API](https://console.cloud.google.com/apis/library/calendar-json.googleapis.com), and configure [Branding](https://console.cloud.google.com/auth/branding). For a personal account choose **External** and add your email under [Audience → Test users](https://console.cloud.google.com/auth/audience). In [Clients](https://console.cloud.google.com/auth/clients) choose **Create client → Desktop app → Create → Download JSON**. Use **Import JSON** in MulaNotes, then sign in through your browser. Keep this file private. External projects in Testing generally require [signing in again after seven days](https://developers.google.com/identity/protocols/oauth2#expiration).

- Choose **New event** or **Link existing** and a date. Each note links to one personal, non-recurring event without guests on your primary calendar. The note title pre-fills a new event. The event title remains independent of your Markdown heading.
- Click the schedule above the note, edit its title or times, and select **Save & sync**. Timed events use local time. All-day events include the displayed end date. Google changes arrive on startup, about every minute while running, or via **Sync now**. Offline saves retry. Choose **Keep MulaNotes** or **Use Google** for conflicting edits.
- The app requests Google account identity and permission to edit events on calendars you own. It uses the primary calendar only. Note text, images and arbitrary dates in Markdown are outside calendar sync. Windows encrypts credentials and schedules locally in `data/calendar.enc`. Calendar links do not sync through the mobile app.
- **Unlink** removes the local link and pending edits. Archiving a note pauses sync. Removing a note does not delete its event. **Disconnect** forgets local sign-in tokens and pauses links. To revoke Google access, visit [Google Account connections](https://myaccount.google.com/connections).

## Tone

The whole interface is grayscale. The sun/moon button in the title bar (Ctrl+Shift+L) flips a note between light and dark in one click and keeps a matching shade (Silver ↔ Graphite, Mist ↔ near-black). Open ⋯ and drag the **Tone** slider from white (0%) to black (100%), or pick a preset. New notes start dark (100%). Each note remembers its own tone; text switches to light ink on dark paper.

## Data & Automatic Cloud Sync

Notes live in `win-unpacked/data/notes/`, one UTF-8 `.md` file each, written atomically with no `.md.bak` clutter. `index.json` stores tone, window position and other settings.

Connect a **private GitHub repository** under **⋯ → Cloud sync** to keep every note and image synced automatically. Once connected, MulaNotes syncs on launch, after edits, on tone/archive/delete changes, on window focus, every 30 seconds in the background, and before quitting—no manual backup, export, or sync button is required. Notes are stored as readable `notes/<UUID>.md` files and `notes/assets/` images with full Git commit history; conflicting concurrent edits are preserved as separate copies. Public repositories are rejected and access tokens are encrypted locally via Windows DPAPI.

New and changed note files are discovered while the app runs, within about a second. Library refreshes automatically, including when its list is already open. A clean open note updates from disk without saving the old text back over it. If an external edit conflicts with your unsaved typing, both are kept: the external file stays intact and your typing is saved to a separate note marked **Local copy**. An externally removed note disappears from the list; typing into its still-open window saves a separate copy.

For code or AI tools writing directly to this folder, use UTF-8 and the app's `<UUID>.md` filename convention; write to a temporary file and rename it into place. No manual index edit or app restart is needed.

Library shows a short preview of each note; search matches titles and previews. Clicking a note opens it in the same window (if it is already open in another window, that window comes forward). Right-click any note card in Library to open it in a new window (or Ctrl+click / middle-click a card), archive/restore, or delete it; you can also delete the current note from the ⋯ menu. Deleted `.md` files are moved to the Windows Recycle Bin. Use ＋ or Ctrl+N for a new window. Closing a window keeps its content; reopen it from Library. Archiving never deletes the file; turn on "Show archived notes" in Library and click a note to restore it.

### Search and organization

Use **Sticky** for reminders and short-lived tasks. **Notes** contains filed pages and board cards. Each section has its own search and archive. In Notes, **+ Note** lets you choose the root, a parent page or a board. Use the location menu to file a sticky and keep its original text and attachments. Edit a board title to rename it and filter cards by column or option label. **Saved locally** confirms local storage. Check **Cloud sync** for upload status.

Drag the bottom-right handle in **Refer** to resize a card. Note, link and swatch cards support separate width and height adjustments. Images keep their aspect ratio. Ctrl + wheel zooms the canvas.


## Updates

The packaged app checks GitHub Releases automatically in the background (starting shortly after launch and hourly), downloads new `win-x64` packages into `data/runtime/updates/`, verifies the SHA-256 checksum against `SHA256SUMS.txt` (or the GitHub asset digest), and rejects any archive containing path traversal or a `data/` directory.

When an update is ready, a compact banner offers **Restart to update**. Clicking it saves every open note before closing, replaces only the application files while leaving `data/` untouched (rolling back automatically if a file is locked), and relaunches the new version. Use **Check for updates** to check immediately. **Auto-update** controls background checks.

Use **Toggle Markdown source** to edit raw Markdown on desktop or mobile. In **Library**, select a folder to rename it or remove the folder and its board while retaining notes and pages. In **Pages**, use **Move** to choose a parent or return to the root.

## Scope

Supports headings, bold, italic, strikethrough, bulleted and numbered lists, nested to-dos, local images (paste with Ctrl+V or drop image files in sticky notes, or use the image button in Workspace and mobile Notes; saved under `data/notes/assets/` as standard Markdown links; double-click an image to preview full size), quotes, links and code. Notes with tables, raw HTML, footnotes or inline-mixed images (usually imported files) open read-only so they are never rewritten and nothing is lost.

Motion follows macOS conventions: enter animations ease out, exits are shorter and ease in, and the system "reduce motion" setting is respected.

Notes stay on this computer by default. Optional cloud sync uploads notes and images only after it is enabled; paired mobile devices can then sync. GitHub update checks run automatically. No tray icon, auto-start or installer; the app is not commercially code-signed.

## Development

Node.js 24+: `npm ci` → `npm run build` → `npm test`. `npm run icon` regenerates the icon. Before `npm start`, run `node node_modules/electron/install.js` to download the runtime. `npm run package` builds the Windows x64 folder.

---

## 中文完整说明

源码与发布：[kuanfuweimu/markdown-sticky](https://github.com/kuanfuweimu/markdown-sticky)。版本历史见 [CHANGELOG.md](CHANGELOG.md)，开发决策与验证见 [DEVLOG.md](DEVLOG.md)。

这是 Windows 本地 Markdown 便签，支持即时排版：输入 `# `、`1. `、`- ` 或 `- [ ] ` 后立即呈现标题、编号、项目符号或待办，类似 Typora 的日常编辑体验。

### 使用

从开始菜单打开 **MulaNotes**，或双击 `win-unpacked/MulaNotes.exe`。本地编辑不需要 Node.js 或网络。开始菜单入口会指向该文件夹的所在位置。

| 操作 | 快捷键 |
| --- | --- |
| 列表缩进 / 减少缩进 | Tab / Shift+Tab |
| 继续列表或编号 | Enter |
| 结束列表 | 在空项目上按 Enter |
| 新便签 | Ctrl+N |
| 保存 | Ctrl+S（也会自动保存） |
| 加粗 | Ctrl+B（工具栏不再有按钮） |
| 撤销 / 重做 | Ctrl+Z / Ctrl+Shift+Z |
| 离开编辑器 | Esc，再按 Tab |
| 折叠 / 展开光标所在分支 | Ctrl+↑ / Ctrl+↓ |
| 全部折叠 / 全部展开 | Ctrl+Shift+↑ / Ctrl+Shift+↓ |
| 标题降级 / 升级 | 在标题上按 Tab / Shift+Tab |
| 大纲 ↔ 思维导图 | Ctrl+Shift+M |
| 缩放思维导图 | 鼠标滚轮（以光标为中心）或 Ctrl+= / Ctrl+− / Ctrl+0 |
| 平移思维导图 | 拖动空白处，或按住鼠标中键拖动 |
| 浅色 ↔ 深色 | Ctrl+Shift+L |

### 层级编号与待办

所有列表项（编号、项目符号、待办）都显示层级编号 1. → 1.1 → 1.1.1，大纲和思维导图都一样；按 Tab 进入下一级。待办的勾选框放在编号后面。包含待办的可折叠分支会在行尾显示完成进度（例如 2/5），统计其中所有待办；全部完成时显示 ✓，勾选时实时更新，导图中同样显示。编号只影响显示，文件仍是标准 Markdown 编号，其他编辑器照常可读。

### 标题

点窗口左上角的标题即可给便签命名。标题保存为便签的第一个 `# ` 标题，因此也是 Library 里的名字和思维导图的中心。清空即删除该标题。

### 大纲与思维导图

每张便签都是可折叠大纲，类似幕布。标题折叠整个章节，带子项的列表项折叠其子列表，点击左侧出现的箭头即可；折叠后显示 … 标记。**H** 按钮自动决定标题大小：第一个标题为主标题（H1），之后的标题跟随上方章节层级；在标题上按 Tab / Shift+Tab 降级或升级。

⋯ 左边的导图按钮（或 Ctrl+Shift+M）把同一张便签切换成思维导图：开头的 H1 为中心，标题按层级分支，列表按缩进分支。导图可以直接编辑：单击选中，**Tab** 加子节点，**Enter** 加同级，双击或 **F2** 改名，**Delete** 删除整枝，**空格** 折叠，方向键移动选择。把节点拖到另一个节点上成为它的子节点，拖到上/下边缘则调整顺序；标题会连同整个章节移动并自动调整层级。拖空白处平移，Ctrl+滚轮缩放，Ctrl+Z 撤销。导图里的修改保存到同一个 Markdown 文件，大纲同步显示。折叠状态两种视图共享，不会修改文件。每张便签记住上次使用的视图。

### Workspace 工作台（Boards 看板 & Pages 页面）

点击标题栏看板图标或按 **Ctrl+Alt+B** 打开独立工作台大窗，与轻便签窗口彻底分离、互不干扰。

- **Boards 看板**：支持多看板、按任意单选属性分组（默认 `Status` / `Priority`）、卡片拖拽跨列与排序、新增/重命名/删除列、自定义属性（单选、多选标签、日期、文本、复选框）、搜索筛选与实时待办进度角标（`2/5` / `✓`）。
- **Pages 嵌套页面与 Side Peek**：点击看板卡片以 Notion 式侧边抽屉打开，一键展开全页或 **Pop out Sticky** 弹出为桌面置顶便签；左侧栏支持无限嵌套子页面。所有页面复用 MulaNotes 的 Tiptap 大纲（完整保留 `1. / 1.1 / 1.1.1` 层级编号）与思维导图，底层仍是纯净 `.md` 文件。
- **与便签零冲突**：随手 `Ctrl+N` 建的普通便签不会挤占看板；需要时可通过便签 `⋯ → Add to Board / Pages` 或工作台「Add from Sticky Notes」一键双向关联。工作台结构（`workspace.json`）与日历关联/加密 OAuth 客户端配置（`calendar-sync.json`）随 GitHub 私有仓库全自动云同步。

### Windows 版 Google Calendar

点击标题栏日历图标或按 **Ctrl+Alt+C**。登录后也可以选择 **⋯ → Google Calendar → View calendar**。独立窗口沿用打开它的便签的浅色或深色模式。日、三日、周视图展示 Google 主日历，包括受邀及重复日程。周一为每周起点，窗口可见时约每分钟刷新。

- 按 **T** 回到今天，**D**、**3**、**W** 分别切换日、三日、周视图，左右方向键切换时段。在小月历点选日期查看当天议程，点击时间轴顶部的日期进入单日视图。
- 选择 **Linked to notes** 筛选已关联日程。点开日程详情后可通过 **Open note** 回到便签修改日程。**Open in Google** 位于已关联便签的日程中。浏览日程不会自动关联或修改事件。

#### 首次连接

打开 **⋯ → Google Calendar**。首次连接时，[创建或选择 Google Cloud 项目](https://console.cloud.google.com/projectcreate)，[启用 Google Calendar API](https://console.cloud.google.com/apis/library/calendar-json.googleapis.com)，配置 [Branding](https://console.cloud.google.com/auth/branding)。个人账号选 **External**，在 [Audience → Test users](https://console.cloud.google.com/auth/audience) 添加自己的邮箱。在 [Clients](https://console.cloud.google.com/auth/clients) 选择 **Create client → Desktop app → Create → Download JSON**。在 MulaNotes 中点击 **Import JSON**，再通过浏览器登录。请妥善保管文件。处于 Testing 状态的 External 项目通常需要[七天后重新登录](https://developers.google.com/identity/protocols/oauth2#expiration)。

- 选择 **New event** 新建，或点 **Link existing** 按日期选择。每张便签可关联主日历中一个自己创建、无受邀人且不重复的日程。新建时预填便签标题，之后日程标题与 Markdown 标题各自独立。
- 点击便签上方时间栏，修改日程标题或时间后点 **Save & sync**。定时事件显示本地时间，全天事件包含界面所选的结束日。启动时、运行期间约每分钟及点击 **Sync now** 时检查 Google 端更新。离线保存后自动重试。两端冲突可选 **Keep MulaNotes** 或 **Use Google**。
- 应用请求 Google 账号身份及编辑自有日历事件的权限，仅使用主日历。日历同步不包含正文、图片或 Markdown 中随手写下的日期。Windows 在本机加密保存凭据和日程到 `data/calendar.enc`。关联信息不通过移动端同步。
- **Unlink** 移除本地关联和待提交的修改。归档便签会暂停同步。删除便签保留 Google 日程。**Disconnect** 清除本地登录令牌并暂停关联。需要撤销 Google 授权时可打开 [Google Account connections](https://myaccount.google.com/connections)。

### 色调

界面为灰度。标题栏的太阳/月亮按钮（Ctrl+Shift+L）一键切换浅色/深色，并保持对应深浅（Silver ↔ Graphite，Mist ↔ 近黑）。打开 ⋯，将 **Tone** 滑块从白色（0%）拖到黑色（100%），或选择预设。新便签默认深色（100%）。每张便签分别保存色调；深色纸面会使用浅色文字。

### 数据与全自动云同步

便签位于 `win-unpacked/data/notes/`，每张为一个 UTF-8 `.md` 文件，采用原子写盘且不再生成 `.md.bak` 备份文件。`index.json` 保存色调、窗口位置等设置。

在 **⋯ → Cloud sync** 连接**私有 GitHub 仓库**后，所有便签与图片会在启动、编辑、改色调/归档/删除、切回窗口、后台轮询（每 30 秒）及退出前全程自动同步，无需任何手动备份、导出或手动点击同步。云端以可读的 `notes/<UUID>.md` 与 `notes/assets/` 形式保存并自带完整 Git 版本历史；并发修改自动保留冲突副本，拒绝公开仓库，访问令牌使用 Windows DPAPI 本地加密。

应用运行期间约一秒内发现新增及修改的文件；Library 即使已打开也会刷新。没有本地编辑的便签从磁盘更新，不会把旧文字写回。外部修改与未保存输入冲突时保留两份：外部文件保持不变，本地输入保存为 **Local copy** 新便签。外部删除的文件从列表消失；在它仍打开的窗口输入，会保存独立副本。

代码或 AI 工具直接写入该目录时，使用 UTF-8 和 `<UUID>.md` 文件名，先写临时文件，再重命名到目标位置。不必手改索引或重启。

Library 显示每张便签的内容预览，搜索同时匹配标题和预览。点击便签会在当前窗口打开（如果已在其他窗口打开，则切到那个窗口）；右键任意便签卡片可选择在新窗口打开（或直接 Ctrl+点击 / 中键点击卡片）、归档/恢复或删除，也可以在 ⋯ 菜单中删除当前便签。删除的 `.md` 文件会移入 Windows 回收站。需要新空白窗口用 ＋ 或 Ctrl+N。关窗不会删除内容，可在 Library 重开。归档不删除文件；开启 Show archived notes 后点击便签即可恢复。

### 搜索与整理

**Sticky** 收临时便签和待办，**Notes** 收页面和看板笔记。搜索和归档按当前分区显示。通过 **+ Note** 选择根目录、父页面或看板。在便签的位置菜单中选择归属即可转入 Notes，原文和附件不变。编辑看板标题可以改名，按列名或属性选项显示名可筛选卡片。**Saved locally** 只确认本地保存，云同步进度见 **Cloud sync**。

在 **Refer** 中拖动右下角把手改变卡片尺寸。便签、链接和色卡可分别调整宽高，图片随宽度等比变化。Ctrl + 滚轮只改变画布视图。

### 自动更新

打包版应用会在启动后及每小时自动检查 GitHub Releases；发现新版本后静默下载 `win-x64` 压缩包到 `data/runtime/updates/`，强制比对 `SHA256SUMS.txt`（或资产摘要）的 SHA-256 校验和，并拒绝包含路径穿越或 `data/` 目录的压缩包。

更新就绪后会显示一行简洁提示，点击 **Restart to update** 会先保存全部已打开便签再退出，只替换程序文件而不触碰 `data/` 目录（遇到文件占用等失败会自动回滚到旧版），随后自动重启进入新版本。使用 **Check for updates** 立即检查，**Auto-update** 控制后台检查。

桌面和手机都可通过 **Toggle Markdown source** 编辑原文。在 **Library** 中选中文件夹即可改名，移除文件夹及关联看板时会保留笔记和页面。在 **Pages** 中使用 **Move** 选择父页或返回顶层。

### 范围

支持标题、粗体、斜体、删除线、无序/有序列表、嵌套待办、本地图片（桌面便签支持 `Ctrl+V` 粘贴截图或拖入图片文件，工作区与移动端便签另提供工具栏选图按钮，自动保存到 `data/notes/assets/` 并写入标准 Markdown 路径，双击图片可查看大图）、引用、链接及代码。含表格、原始 HTML、脚注或行内混排图片的便签（通常来自导入）以只读方式打开，避免重写或丢失内容。

动效遵循 macOS 习惯：进入缓出，退出更短且缓入，并尊重系统“减少动态效果”设置。

便签默认保存在本机；开启可选云同步后才上传便签和图片，配对手机可参与同步。GitHub 更新检查自动运行。没有托盘图标、自启动或安装器，也没有商业代码签名。

### 开发

Node.js 24+：`npm ci` → `npm run build` → `npm test`。`npm run icon` 重建图标。运行 `npm start` 前用 `node node_modules/electron/install.js` 下载运行时。`npm run package` 构建 Windows x64 文件夹。

## 移动端与私有云 / Mobile and private cloud

在 GitHub Pages 版的 **Cloud sync** 中填写和电脑相同的私有仓库、分支以及可读写仓库内容的令牌。只有支持配对的服务才显示配对入口。移动端 **Refer** 可查看、缩放和编辑画布。两端同时修改同一画布时，请检查标有 (conflict) 的版本。详见 [移动端与同步](docs/mobile-sync.md)。

On GitHub Pages, open **Cloud sync** and use the same private repository and branch as your computer with a token that can read and write repository contents. Pairing appears only on compatible services. Use **Refer** to view, zoom and edit boards on mobile. Review any (conflict) copies after editing a board on two devices. See [Mobile and sync](docs/mobile-sync.md).
