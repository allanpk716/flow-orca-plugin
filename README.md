# Flow Orca 插件

orca-workflow 的 Flow 进度 Orca 侧边栏插件：在一个面板里只读查看**多个仓库**的 Flow
状态（需要你处理 / 运行中 / 未接手 / 等待中），点击项目分节和 Flow 卡片直接跳转到对应
Orca workspace。面板 UI 按 mockit 拍板的 A 方案（按项目分组）定稿，见 `mock/`。

状态：v0.5.2。相对 v0.5.1：orca-workflow 因有 Flow 在跑被拒绝升级后，可在面板里二次确认并强制升级。
v0.5.1：修复 worker 里版本查询与升级失败——Orca 用 bun 编译的运行时托管
插件 worker，`process.execPath` 不再是 node，会把 flowctl 参数当 orca CLI 命令解析；现在先探测可用的
node（当前进程不是 bun 运行时用自身，PATH 上的 node，macOS 再退到 Orca 应用自带 Electron 的 node 模式），
成功结果缓存、失败给出可操作的行错误。v0.5.0：面板新增「版本与升级」分节（#118 规格、#119 实现），详情见下
一段。v0.4.0：Windows 面板可显示已连接 WSL2 environment 里的 git 项目，
本机 flowctl 缺失时不再影响 WSL 项目，复制命令适配 Windows/Linux；有 Flow 的分节排在刷新失败的分节前面。2026-12-23 在
train3060、NUC10 真机验收通过（见 `docs/INSTALL.md` 附录）。v0.3.0：面板底部显示 Flow 插件版本与本机 orca-workflow（flowctl）版本
（#116）。v0.2.0 相对 v0.1.0：面板排版改进（Flow 信息不换行、
分节分隔线，#113）、遵守 GitHub 限流冷却与自适应节流、statusModel 调用传入仓库路径作为
cwd。

面板底部的版本信息以「版本与升级」分节展示（#118 规格、#119 实现）：默认收起，节头显示
「N 个可升级」徽章和「检查更新」；展开后逐行列出本机插件、本机 orca-workflow 和每个有项目的
WSL environment 的当前版本、最新版本与较新版本。worker 启动时对每个 host 各运行一次
`flowctl version --json`，之后每 6 小时一次，「检查更新」带 `--refresh`；本机查询用 node
子进程运行 flowctl.mjs，Windows 本机没有 flowctl 时插件行改显示可复制的
`orca plugin update allanpk716.flow`。开发检出、版本早于 v1.4.0 和查询失败都会在对应行给出
说明。可升级的行点「升级」先出现确认区，确认后 worker 运行 `flowctl upgrade
workflow|plugin --json`（升级期间暂停对应 host 的刷新，结束后重读版本并完整刷新）；插件自升级
先把 `pendingPluginUpgrade` 记录写进插件 storage，重载后的新 worker 据此显示一次「面板插件已从
a 升到 b」，10 分钟内版本没变则提示结果未知。orca-workflow 因本机有 Flow 在跑（或无法确认）被拒绝后，
该行会提供「强制升级」；二次确认后 worker 以 `flowctl upgrade workflow --force --json` 重跑，本机和
WSL 都支持，运行中的 Flow 可能在中途换用新版本 flowctl。新版本申请权限时面板只展示权限列表和可复制的
`--approve` 命令，绝不代用户批准。

## 安装

**给 agent 的逐步安装指南（含 Windows）见 [`docs/INSTALL.md`](docs/INSTALL.md)。** 平台支持：
macOS 可以完整使用。Windows 桌面版能显示**注册在 Windows 本机**的项目和已连接 WSL2
environment 里的 git 项目（WSL 里需要 orca-workflow 含 `flowctl status --json` 的版本）；「复制」按钮使用 `clip.exe`。Linux 桌面版
会尝试 `wl-copy` 和 `xclip`。

正式安装（发布后可用）：

```sh
orca plugin install allanpk716/flow-orca-plugin
orca plugin update allanpk716.flow
```

首次安装运行代码的插件时，Orca 会返回 `approval_required` 并给出绑定当前插件、文件和
权限的 fingerprint。**由使用者确认后**，按提示带 `--approve <fingerprint>` 重跑；不要
把 fingerprint 交给其他插件或版本。

开发时可以从本地目录安装：

```sh
orca plugin install /path/to/flow-orca-plugin
```

同样先确认 `approval_required` 里列出的访问范围，再用 Orca 返回的 fingerprint 重跑。
插件设置里的 `flowctlPath` 留空时，默认使用
`~/.claude/skills/flow/flowctl.mjs`；也可以填写 orca-workflow 的
`skills/flow/flowctl.mjs` 实际路径。
WSL 项目不需要 Windows 侧 flowctl；插件设置里的 `wslFlowctlPath` 留空时，默认在每个
WSL 发行版里使用 `~/.claude/skills/flow/flowctl.mjs`。

## 与 orca-workflow 的关系

- 本插件是 [orca-workflow](https://github.com/allanpk716/orca-workflow) 的伴生插件：
  只读展示 Flow 状态，不执行任何 `/flow` 写命令；数据来自同一个 `statusModel`。
- 刷新节奏：活跃仓库每 60 秒刷新；GitHub 额度偏低时按 flowctl 的 `throttle.intervalMs`
  放慢（不低于 60 秒）；整机 GitHub 限流冷却中暂停对应仓库请求，到恢复时间后继续，
  并继续展示本地快照数据。`agent.status.changed` 触发的单仓库刷新至少间隔 15 秒。
- **终端 Watch 不受影响**：`/flow watch` 照常可用。手机版 Orca 不支持插件面板，在手机
  上请继续用终端 Watch 看进度。
- Windows 覆盖本机（local host）注册且未隐藏的 git 项目，以及 Orca 已连接 WSL2
  environment 里的 git 项目；其他远程主机上的仓库后续再支持。
- 命令复制支持 macOS（`pbcopy`）、Windows（`clip.exe`）和 Linux（`wl-copy` /
  `xclip -selection clipboard`）；失败时通知里会带命令原文。

## 开发

```sh
orca plugin types . --json
npx -p typescript tsc -p . --noEmit
orca plugin test . --json
orca plugin validate . --json
orca plugin check . --json
```

`orca plugin test` 会运行 worker 与面板测试；`orca plugin check` 会校验 manifest 并渲染
每个 check 场景。

## 截图

九个 deterministic 场景：

```sh
orca plugin shot . --scenario normal --panel flow --width 420
orca plugin shot . --scenario empty --panel flow --width 420
orca plugin shot . --scenario flowctl-missing --panel flow --width 420
orca plugin shot . --scenario repo-failed --panel flow --width 420
orca plugin shot . --scenario github-cooldown --panel flow --width 420
orca plugin shot . --scenario wsl --panel flow --width 420
orca plugin shot . --scenario upgrades --panel flow --width 420
orca plugin shot . --scenario upgrades-current --panel flow --width 420
orca plugin shot . --scenario upgrade-refused --panel flow --width 420
```

安装后的真机面板和状态栏：

```sh
orca plugin shot local.flow --panel flow --width 420
orca plugin shot local.flow --status-bar
```

`--act` 可以驱动筛选 chips 和跳转按钮，例如：

```sh
orca plugin shot local.flow --panel flow --act '[{"press":{"text":"待处理 1"}}]'
```

注意：Orca 的截图 harness 故意不替真人打开外链；链接按钮调用 `shell.openExternal`
由面板测试覆盖，链接目标再用本机浏览器打开验证。

## 本机验收记录

2026-12-21 在 macOS 本机 Orca 上完成：

- 从本地目录安装 `local.flow` 0.1.0，并只用 Orca 返回的 fingerprint 批准本插件。
- 终端 `/flow` 与面板口径一致：
  - `orca-workflow`：一条待决 Gate action（复制 `/flow switch term_…`），`#84` 处于
    `review`，票 `3/3`。
  - `proxy-hub`：只有未接手 `#63`，按「活跃仓库」定义不显示项目分节。
  - `ssh-manager-mcp`：只有未接手 `#371`、`#373`，同样不显示项目分节。
  - 当前面板另显示本仓库的 `#1` Flow；截图见 `.orca/shots/local-flow-live.png`。
- 逐项验证：项目分节与 Flow 卡片跳转、待处理/运行中筛选 chips、命令复制与通知、
  `shell.openExternal` 链接目标、状态栏文案和颜色。截图路径：
  `.orca/shots/local-flow-filter-actions.png`、
  `.orca/shots/local-flow-filter-running.png`、
  `.orca/shots/local-flow-open-project.png`、`.orca/shots/local-flow-open-flow.png`、
  `.orca/shots/local-flow-copy-command.png`、`.orca/shots/local-flow-status-bar.png`。
- `orca-workflow` 终端 `/flow watch` 正常刷新 `#84 review` 状态。
- 验收发现初始 GitHub 刷新较慢会让 worker 超过 Orca 激活时限；已改为激活先就绪、首轮
  刷新后台执行，并有测试覆盖。

截图由本机命令生成，`.orca/` 不入库；上面的路径用于追溯当时验收结果。

## mock 拍板记录

2026-12-21 mockit 提交 `km2jy9` 三方案（A 按项目分组 / B 项目卡片总览 /
C 行动优先），裁决选中 **A**，无批注。候选页面存于 `mock/`，其中
`mock/variant-a.html` 是定稿依据。
