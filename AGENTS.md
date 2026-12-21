# Markdown Sticky maintenance

- This is the source for the user's existing Markdown Sticky desktop app. Inspect the current app/source state and preserve the user's notes before changing or installing anything.
- Do not use desktop/browser UI automation, screenshots, mouse or keyboard simulation on the user's computer. Use code, CLI, file operations and isolated tests.
- Default to D: on the user's Windows PC. Keep the desktop app and its entire sibling data/ folder together on D:, including notes, attachments, workspace, calendar, sync state, caches and updates. Verify the active executable and data path before any upgrade or migration. Preserve the existing library if the path changes.
- Keep development files, release assets and temporary checkouts (including gh-pages) on D:. Set TEMP and TMP only for the relevant child processes when needed. Leave system-wide paths alone. **Strictly prohibit local disk backups** (never create `MulaNotes Backups` / `before-*` backup copies on disk; rely on Git history, GitHub Releases, and cloud sync instead).
- User preference confirmed on 2026-10-31: after every software update, increment the appropriate version, update CHANGELOG.md and DEVLOG.md, run the relevant tests, commit and push the source to GitHub, and publish a versioned GitHub Release with the Windows build and release notes. Keep the existing repository visibility unless the user requests a change.
- Repository: https://github.com/kuanfuweimu/markdown-sticky. Do not silently switch repositories or discard another collaborator's changes.
- Never commit or upload personal note content, data/index.json, runtime caches, login credentials, or machine-specific private paths. Use synthetic fixtures in tests and logs.
- Build into release/, never into an installed app folder containing data/. A release archive must not contain a data/ directory. Never create local disk backups before replacing app resources.
- **User acceptance rule (confirmed 2026-12-21)**: The acceptance standard is that when the user opens MulaNotes on this PC (`D:\MulaNotes\MulaNotes.exe`), it is already the latest version. Never stop at source/release and ask "let me know if you want to update". Always directly install the new build into `D:\MulaNotes\` (strictly preserving `D:\MulaNotes\data\`), gracefully closing any running `MulaNotes.exe` first so sync flushes cleanly, then replacing the app files and relaunching the updated app.
- App rule (user, 2026-11-12): every list item — numbered, bullet or to-do — shows a hierarchical number (1. / 1.1 / 1.1.1) in both the outline and the mind map. Never remove or bypass this; numbers are display-only and the Markdown stays standard.
- Maintain live discovery of UUID-named Markdown files, automatic list updates, and revision checks that preserve both versions when external changes conflict with unsaved typing.

---

## 中文维护规则

- 这是用户现有 Markdown Sticky 桌面应用的源码。修改或安装前检查当前应用及源码，保留用户便签。
- 不使用桌面/浏览器 UI 自动化、截图、鼠标或键盘模拟；使用代码、CLI、文件和隔离测试。
- 在用户的 Windows 电脑上默认使用 D 盘。桌面程序和同级 data/ 一起保留在 D 盘，涵盖笔记、附件、工作区、日历、同步状态、缓存与更新。升级或迁移前核对实际运行路径与数据目录，切换路径时保留原笔记库。
- 开发文件、发布包和临时检出目录（包括 gh-pages）也放在 D 盘。按需只为相关子进程设置 TEMP 和 TMP，保持系统全局路径不变。**严禁创建本地备份目录**（禁止生成 `MulaNotes Backups` / `before-*` 等任何本地备份副本；依托 Git、GitHub Release 与云同步）。
- 2026-10-31 用户确认：每次软件更新后递增适当版本，更新 CHANGELOG.md 和 DEVLOG.md，运行相关测试，提交推送并发布包含 Windows 构建与说明的版本化 GitHub Release。除非用户要求，不改变仓库可见性。
- 仓库为 https://github.com/kuanfuweimu/markdown-sticky；不得悄悄切换仓库或丢弃其他协作者修改。
- 不提交或上传个人便签、data/index.json、运行缓存、登录凭据或机器特定私有路径。测试与日志使用合成数据。
- 构建到 release/，不构建到包含 data/ 的安装目录。发布包不能含 data/；严禁在替换应用资源前做本地磁盘备份。
- **本机更新验收铁律（2026-12-21 用户确认）**：最终验收标准就是用户直接打开电脑上的 `D:\MulaNotes\MulaNotes.exe` 即为最新版本。不得停在源码/Release 并反问“需要说一声”；必须先优雅关闭运行中的 `MulaNotes.exe`（让同步落盘），保留 `D:\MulaNotes\data\` 原封不动，直接将新版文件替换进 `D:\MulaNotes\`，通过 `Start-Process explorer.exe '"D:\MulaNotes\MulaNotes.exe"'` 脱离命令行 Job Object 启动，并在下一条独立命令中二次核验 `MainWindowHandle != 0` 与版本号一致。
- 应用铁律（用户，2026-11-12）：所有列表项（编号、项目符号、待办）在大纲和思维导图中都显示层级编号（1. / 1.1 / 1.1.1），不得移除或绕过；编号只影响显示，Markdown 保持标准格式。
- 保留 UUID Markdown 自动发现、列表自动更新及修订检查；外部修改与未保存输入冲突时必须保留两份。
