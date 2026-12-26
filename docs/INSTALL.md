# Flow 进度插件安装指南（供 AI agent 逐步执行）

本文写给要在一台机器上自动安装 Flow 进度插件（`allanpk716.flow`）的 agent。从上往下执行；
每一步都有「检查 → 期望结果 → 不满足时怎么办」。遇到第一个不满足的检查就停下来修，修好再继续。

> **批准规则**：插件会运行代码，首次安装 Orca 一定返回 `approval_required`。批准等于授予下文
> 「第 3 步」列出的权限。只有用户已经明确要求安装**这个插件**时才可以直接批准；否则先把权限
> 清单给用户确认。fingerprint 只能用于 Orca 当次返回的那个插件和版本，不要复用到别的插件或版本。

## 0. 先判断这台机器能不能用

插件只在 **Orca 桌面版**里运行，读取**注册在 Windows 本机**的 git 项目；Windows 上还会读取
**已连接 WSL2 environment** 里的 git 项目。

| 机器形态 | 能否安装 | 面板能否看到 Flow |
|---|---|---|
| macOS，Orca 桌面版 | 能 | 能（原始开发与验收平台） |
| Windows，Orca 桌面版，项目注册在 Windows 本机（路径形如 `C:\...`） | 能 | 能；「复制」按钮使用 `clip.exe` |
| Windows，Flow 项目在 WSL2 host 里（orca-workflow 在 Windows 上的官方用法） | 能（装在 Windows 桌面版上） | 能：面板显示各 WSL environment 的项目；未连接的 environment 显示分节级提示（2026-12-23 真机验收通过） |
| 只有 headless `orca serve`（无桌面版） | 不能 | — |

如果用户的 Flow 都在 WSL2 里，不需要在 Windows 侧放 flowctl.mjs、`git` 或 `gh`；按 orca-workflow 的
[Windows 从零安装](https://github.com/allanpk716/orca-workflow/blob/main/docs/setup/windows.md)在 WSL 里装好
即可，那篇的第 7 步就是安装本插件。

判断项目注册在哪：运行 `orca repo list --json`，列出的 `path` 是 Windows 路径（`C:/...` 或
`C:\...`）的就是本机项目。WSL 里的项目不会出现在这个列表里。

## 1. 前置检查

下面的命令都在 **Orca 桌面版所在的系统**里执行：Windows 上用 cmd 或 PowerShell，不要在 WSL 里执行。

| 检查 | 期望 | 不满足时 |
|---|---|---|
| `orca status --json` | `result.app.running` 为 `true`，`result.runtime.appVersion` ≥ `1.4.259` | 启动 Orca 桌面版（`orca open`），或升级 Orca |
| `orca plugin list --json` | `ok: true` | 返回插件系统关闭时，运行 `orca plugin system on` |
| `git --version`（只有本机项目需要） | 打印版本 | 安装 Git（Windows 装 Git for Windows） |
| `gh auth status`（只有用 GitHub Tracker 的本机项目需要；文件 Tracker 和 WSL 项目不需要） | 已登录 github.com | `gh auth login`，然后 `gh auth setup-git` |
| Windows 本机 flowctl.mjs 存在（见下；只有本机项目需要） | `node <路径> version` 打印 `orca-workflow v…` | 本机项目显示「未找到 orca-workflow」；如果没有任何 WSL 项目，整面板显示该引导 |
| WSL flowctl.mjs 存在（WSL 项目需要） | 在 WSL 里 `node ~/.claude/skills/flow/flowctl.mjs version` 打印 `orca-workflow v…` | 在 WSL 里按 orca-workflow 的 `docs/setup/windows.md` 安装，或在插件设置里填 `wslFlowctlPath` |

**PATH 注意**：插件 worker 继承 Orca 桌面版**启动时**的 PATH，并从中调用 `gh`、`git`、`orca`。
如果是在 Orca 启动之后才装的 `gh`/`git`，必须完全退出并重开 Orca。

### 放置 flowctl.mjs

插件不自带 Flow 逻辑，而是 `import` orca-workflow 的 `skills/flow/flowctl.mjs`，读取其中的
`statusModel`（只读，调用时 `cleanup: false`）。默认位置：

- macOS：`~/.claude/skills/flow/flowctl.mjs`
- Windows：`%USERPROFILE%\.claude\skills\flow\flowctl.mjs`

macOS：在 orca-workflow 仓库根目录执行 `./install.sh`，它会创建上面这个软链。

Windows：orca-workflow 的 `install.sh` 不支持原生 Windows。请在 Windows 侧克隆，再建目录
junction（不需要管理员权限）：

```bat
git clone https://github.com/allanpk716/orca-workflow.git %USERPROFILE%\orca\orca-workflow
if not exist "%USERPROFILE%\.claude\skills" mkdir "%USERPROFILE%\.claude\skills"
mklink /J "%USERPROFILE%\.claude\skills\flow" "%USERPROFILE%\orca\orca-workflow\skills\flow"
node "%USERPROFILE%\.claude\skills\flow\flowctl.mjs" version
```

`%USERPROFILE%\.claude\skills\flow` 已经存在时不要覆盖，先运行 `node …\flowctl.mjs version`
确认它可用。副作用：这个目录同时也是 Windows 原生 Claude Code 的 skill 目录，`/flow` 会出现在
Windows 原生 Claude Code 里。orca-workflow 不支持原生 Windows 运行 `/flow`，请告诉用户只把它当
数据源，不要在原生 Windows 里执行 `/flow`。不想要这个副作用，就把 flowctl.mjs 放到别处，再到
Orca 插件设置里填 `flowctlPath`（只能在 GUI 里改，没有 CLI，见第 5 节）。

WSL 用户不需要执行上面的 Windows junction 步骤。进入对应发行版，在 orca-workflow 仓库根目录
运行 `./install.sh`；install.sh 建立的 `~/.claude/skills/flow/flowctl.mjs` 就是插件的默认
`wslFlowctlPath`。插件会用 `wsl.exe -d <发行版> --cd <项目路径>` 在 WSL 里执行该文件。

## 2. 安装

```sh
orca plugin install allanpk716/flow-orca-plugin --json
```

首次安装必然以退出码 3 结束，返回：

- `ok: false`
- `error.code: "approval_required"`
- `error.data.approvalFingerprint`，形如 `ap1-…`
- `error.data.grants`：权限清单
- `error.data.command`：带 `--approve` 的完整重跑命令

按开头的批准规则确认后，执行 `error.data.command`，也就是：

```sh
orca plugin install allanpk716/flow-orca-plugin --json --approve <approvalFingerprint>
```

成功时返回：`ok: true`，`result.pluginKey` 为 `"allanpk716.flow"`，`result.plugin.status` 为
`"running"`。fingerprint 只由插件内容和权限决定，同一个 commit 在不同机器上相同。

Windows 上解析 JSON 输出的注意事项：

- cmd 里用 `&` 串联命令时，`%ERRORLEVEL%` 在解析阶段就展开了，拿不到真实退出码。请以 JSON
  里的 `ok` 为准。
- Windows PowerShell 5.1 的 `ConvertFrom-Json` 经常会被中文输出和管道编码弄坏。请先把输出重定向到
  文件，再用 node 解析：

  ```bat
  orca plugin install allanpk716/flow-orca-plugin --json > %TEMP%\flow-install.json 2>&1
  node -e "const j=JSON.parse(require('fs').readFileSync(process.env.TEMP+'/flow-install.json','utf8'));console.log(j.ok,j.error&&j.error.code,j.error&&j.error.data&&j.error.data.approvalFingerprint)"
  ```

## 3. 批准时授予的权限

`trusted-worker`：在 Orca 所在机器上以当前用户身份运行一个独立的 Node.js 进程。能力包括
`workspace:read`、`workspace:write`（只用来打开 workspace）、`agent:read`、`notifications:show`、
`storage:own`、`settings:own`。贡献的界面：右侧栏面板「Flow 进度」、状态栏项「Flow 空闲」、命令
「Flow 进度：打开面板」。插件不执行任何 `/flow` 写命令。

## 4. 验证

1. `orca plugin list --json`：`allanpk716.flow` 的 `status` 为 `running`。显示 `idle` 也正常，表示
   worker 正等着下一次事件或请求。
2. 读插件快照，这是判断数据是否拿到的最可靠方式。

   快照文件位置：
   - macOS：`~/Library/Application Support/orca/plugins-data/allanpk716.flow/storage.json`
   - Windows：`%APPDATA%\orca\plugins-data\allanpk716.flow\storage.json`

   读取命令（Windows 示例；macOS 把路径换成上面的即可）：

   ```bat
   node -e "const j=JSON.parse(require('fs').readFileSync(process.env.APPDATA+'/orca/plugins-data/allanpk716.flow/storage.json','utf8'))['flow.lastSnapshot'];console.log(new Date(j.refreshedAt).toISOString(),JSON.stringify(j.error),JSON.stringify(j.totals));for(const p of j.projects)console.log(p.name,p.activeCount,p.error)"
   ```

   期望 `error` 为 `null`。`projects` 里只列有 Flow、有待处理动作或刷新失败的项目，没有活跃 Flow
   的仓库不会出现。
3. 截图（可选）：`orca plugin shot allanpk716.flow --panel flow --width 420 --json`。这个命令要求
   Orca 窗口里当前开着一个 workspace，否则报 `invalid_argument … none is showing`。可以先运行
   `orca worktree activate --worktree path:<某个本机仓库路径> --json`。状态栏截图用
   `orca plugin shot allanpk716.flow --status-bar --json`。

快照里的错误怎么处理：

| 现象 | 含义 | 处理 |
|---|---|---|
| `error.kind: "flowctl_missing"` | 找不到或无法 import flowctl.mjs | 回到「放置 flowctl.mjs」，然后按第 5 节触发刷新 |
| `hostErrors` 里某项为「…未连接：在 Orca 里连接该 WSL host 后自动恢复」 | 对应 WSL environment 未连接 | 在 Orca 里连接该 WSL host；连接后刷新会自动恢复 |
| 项目 `error` 含 `none of the git remotes … point to a known GitHub host` | 该仓库不在 GitHub 上（例如内网 GitLab） | 在该仓库运行 `/flow tracker files` 改用文件 Tracker；不用 Flow 就忽略，或在 Orca 里隐藏该项目 |
| 项目 `error: "no git remotes found"` | 本地仓库没配 remote | 同上 |
| 项目 `error` 含 `gh` 认证错误 | Orca 进程看不到已登录的 gh | 在 Orca 所在系统里运行 `gh auth login`，然后重启 Orca |

## 5. 装完以后再补 flowctl、改 PATH 或改设置：触发刷新

刷新节奏：有活跃 Flow 的仓库每 60 秒刷新一次，空闲仓库每 5 分钟探测一次。补装 flowctl 后，按下面
任一方式立即刷新：

- 在 Orca 右侧栏「Flow 进度」面板里点「刷新」。
- 纯 CLI：先运行 `orca plugin disable allanpk716.flow`，再运行
  `orca plugin enable allanpk716.flow --json`。后者会再次返回 `approval_required`，fingerprint
  与安装时相同；带上 `--approve <fingerprint>` 重跑即可。重新激活后，worker 会立即刷新一轮。

实测（Orca 1.4.316）：`orca plugin restart allanpk716.flow` 和 `orca plugin open allanpk716.flow`
都不会让 worker 立即重新跑一轮，快照不会更新。不要靠这两个命令来验证。

`flowctlPath` 设置：在 Orca 的插件设置里找「Flow 进度」→「flowctl.mjs 路径」，填绝对路径。
留空时使用上面的默认位置。CLI 目前没有修改插件设置的命令。

`wslFlowctlPath` 设置：在 Orca 的插件设置里找「Flow 进度」→「WSL 里 flowctl.mjs 路径」。
留空时，每个 WSL 发行版都使用 `~/.claude/skills/flow/flowctl.mjs`；填写时使用 WSL 里的
POSIX 绝对路径，`~/` 会按 `$HOME` 展开。该设置对每个发行版生效。

## 6. 升级与卸载

- 仓库发布 `vX.Y.Z` tag 之前，不带版本的安装会**固定在当时的 commit**。这时
  `orca plugin update allanpk716.flow` 返回 `status: "pinned"`，不会升级；用 `@main` 重新安装同一份
  内容也只会返回 `approval: "kept"`，仍然固定在原 commit。
- 发布 tag 之后：运行 `orca plugin update allanpk716.flow --json`。新版本权限变化时会再要求
  `--approve`。
- 卸载：`orca plugin uninstall allanpk716.flow`（2026-12-26 在 Windows、Orca 1.4.316 上实测可用）。

## 7. 已知限制（Windows 相关）

- WSL 项目要求该发行版里的 orca-workflow 支持 `flowctl status --json`（orca-workflow `71c95cb` 起）；
  旧版会让对应分节显示 JSON 解析失败。
- WSL environment 在 Orca 里显示「启动失败」、插件提示「未连接」时，插件无能为力：需要在 Orca 设置 →
  远程主机里重新连接。实测 NUC10 的原因是 WSL 里残留一个 Orca 不认的 orcad（提示
  `An orcad … is running in this distro but is not the recorded one`），要先结束它再点「连接」。
- Windows 本机旧版 flowctl 副本 + 旧版 gh 会让每个本机项目报 `Unknown JSON field: "parent"`；更新
  Windows 侧 orca-workflow 副本即可，或删掉它只用 WSL（本机 flowctl 缺失时插件只隐藏本机项目）。
- 非 GitHub 仓库和没有 remote 的仓库会以「刷新失败」分节出现在面板里，属于噪音，不影响其他项目。
- 面板里出现「#N 已中断 → /flow resume N」：如果这个 Flow 的 coordinator 跑在另一台机器上，本机
  看到的就是「已中断」。这是 statusModel 按本机 Orca 状态给出的判断，不代表 Flow 真的停了。

## 附：Windows 实测记录（2026-12-26，v0.5.1）

Orca for Windows 1.4.323，NUC10（Win11）。先卸载旧插件，再从 GitHub 重装并批准，状态 `running`。新建的
WSL2 发行版里跑一个文件 Tracker 的 Flow，Windows 侧没有 flowctl、也不需要 `gh`：快照 `error: null`、
`hostErrors` 为空，`demo` 分节的 `hostLabel` 是 `Ubuntu-flow (WSL)`，正确显示 `stage:review`、票 1/1、
coordinator 在线，以及 orca-workflow 版本 v1.6.1。没装 orca-workflow 的另一个发行版只在自己的分节里提示
「WSL 里未找到 orca-workflow」，不影响其他项目。

## 附：Windows 实测记录（2026-12-23，v0.4.0）

插件 `wsl-projects` 分支 `5473faf`（v0.4.0）；orca-workflow `windows-plugin-bridge` 分支 `71c95cb`；
Orca for Windows 1.4.316；本地目录安装，pluginKey `local.flow`。

- **train3060**（Win10，`Ubuntu-24.04 (WSL)` 已连接）：快照 `error: null`；`flow-toy-wsl29`（GitHub
  Tracker）分节 `hostLabel = Ubuntu-24.04 (WSL)`，动作 `/flow merge 1`；`flow-accept-files`（文件
  Tracker，无 remote）分节可见 Flow #1；`wslWorkflows` 显示 `71c95cb`；未连接的
  `Ubuntu-24.04-2 (WSL)` 显示一行「未连接」提示。全量刷新间隔约 68 秒，单个 WSL 项目
  `status --json` 1–3 秒。
- **NUC10**（Win11，WSL 环境桥断开、Windows 侧无 flowctl）：快照 `hostErrors` 为
  `Ubuntu-24.04 (WSL)` 的「未连接：在 Orca 里连接该 WSL host 后自动恢复」，整面板显示「未找到
  orca-workflow」引导，没有逐项目的错误噪音。
- 首轮发现并已修复：插件 worker 的 cwd 是 Orca 安装目录，Windows 先搜当前目录，`spawn('orca')` 命中
  桌面版 `Orca.exe`（报 `Cannot find module …\orca\host`）；WSL 调用改在用户主目录 spawn。
  `wsl.exe` 必须用 `--exec`，否则发行版默认 shell 会先展开脚本。

## 附：Windows 实测记录（2026-12-21）

插件版本 0.1.0，commit `144867671d2c`；Orca for Windows 1.4.316。

- **NUC10**（Win11）：从 GitHub 安装并批准成功；没有 flowctl 时，面板正确显示「未找到
  orca-workflow」引导。在 Windows 侧克隆 orca-workflow 并建 junction，把它注册为本机项目后，面板
  正确显示 `orca-workflow` 分节：#84（review，票 3/3）、#89（design），以及两条「已中断 → /flow
  resume」动作，截图显示筛选 chips 与卡片正常。在 WSL host 上执行
  `orca plugin list` 返回 `Plugin service is not available on this runtime`。
- **train3060**（Win10）：从 GitHub 安装并批准成功，fingerprint 与 NUC10 相同。默认路径下已有
  flowctl.mjs 副本。插件对 36 个本机项目中所有 git 项目跑了 statusModel：GitHub 仓库正常返回（当时
  无活跃 Flow），10 个内网 GitLab 或无 remote 的仓库各自报错，没有影响整体刷新；状态栏显示
  「Flow 空闲」。
