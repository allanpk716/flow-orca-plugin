# Flow Orca 插件

orca-workflow 的伴生 Orca 插件：在一个侧边栏面板里只读展示本机和 Windows 已连接 WSL environment 中多个仓库的 Flow 状态。Flow、Flow ID、Coordinator、Gate、Watch、Ticket、Stage 等术语以 orca-workflow 的 `GLOSSARY.md` 为准，本文件只收插件自己的词。

## Language

**面板**（Flow 进度面板）:
插件在 Orca 右侧栏提供的「Flow 进度」视图，汇总所有显示中的仓库。
_Avoid_: 看板, dashboard（终端里的看板叫 Watch）

**项目分节**:
面板里一个仓库对应的一节，节头是项目名、（WSL 项目的 environment 标签）、活跃数和跳转入口，下面是该仓库的 Flow 组块、未接手行和等待中行。
_Avoid_: 项目卡片, repo 卡

**Flow 卡片**:
项目分节里一个运行中（`flow:active`）Flow 的卡片，展示阶段进度、当前阶段时长、票进度和 Coordinator 徽章。
_Avoid_: 任务卡

**Flow 组块**:
项目分节里一个 Flow 的整块：它的 Flow 卡片，连同属于这个 Flow 的 action 行。action 所属的 Flow 不在运行中时，这些 action 行单独成一个组块。
_Avoid_: Flow 分组, Flow 卡片（卡片只是组块里的一部分）

**action 行**:
一条「需要你处理」的事项，来自 flowctl 状态模型的 action，属于某个 Flow，显示在该 Flow 的组块里；按 tier 标出紧急度，可带命令或链接。
_Avoid_: 待办, todo

**活跃仓库**:
最近一次成功的 `statusModel` 里至少有一个 `flow:active` / `flow:ready` Flow 或一条 action 的仓库；面板只为活跃仓库显示项目分节。刷新失败本身不会把仓库变成活跃。
_Avoid_: 有效仓库

**空闲仓库**:
本机已注册、但当前没有 Flow 也没有 action 的 git 仓库；不显示，只低频探测是否变为活跃仓库。
_Avoid_: 沉睡仓库, 不活跃仓库

**WSL environment**:
Orca for Windows 里 `kind: "environment"`、`id` 以 `wsl:` 开头的 environment host。插件用 Orca CLI 枚举其中的 git 项目，并在对应发行版内运行 flowctl。
_Avoid_: WSL 插件宿主

**GitHub 冷却**:
GitHub 整机限流冷却。冷却期间面板不再调用该仓库的 `statusModel`，继续展示本地快照，并显示恢复时间。
_Avoid_: 断网, 仓库暂停

**GitHub 节流**:
GitHub 额度偏低时 flowctl 返回的刷新建议。活跃仓库刷新间隔取 60 秒与建议间隔中的较大值。
_Avoid_: 限速, 退避

**数据生成时间**:
GitHub 冷却中本地快照的生成时间（`cache.generatedAt`）；没有快照时不显示。
_Avoid_: 刷新时间

**版本与升级分节**:
面板最底部、所有项目分节之后的一节，默认收起，节头带「N 个可升级」徽章和「检查更新」。展开后逐行列出每个升级对象的当前版本、最新版本、较新版本和升级操作。它取代了原来的版本页脚。
_Avoid_: 版本页脚, 关于页, 更新提示

**升级对象**:
版本与升级分节里的一行：本机面板插件、本机 orca-workflow，或某个 WSL environment 里的 orca-workflow。每个升级对象单独查询版本、单独升级。
_Avoid_: 组件, 目标

**可升级**:
升级对象的最新发布版本比当前版本新，并且 flowctl 给出了升级命令；开发检出、版本过旧或查询失败的对象不算可升级。
_Avoid_: 有更新, 过期

**升级确认区**:
点「升级」后出现在该升级对象行下方的内联区块，写明从哪个版本升到哪个版本和注意事项，用户点「确认升级」才真正升级。
_Avoid_: 确认弹窗, 对话框

**强制升级**:
orca-workflow 普通升级因本机有 Flow 在跑（或无法确认）被拒绝后，结果行提供的二次确认操作；确认后用 `--force` 重跑升级。工作区未提交改动、开发检出和插件升级不提供。
_Avoid_: 忽略运行中 Flow, 强制更新
