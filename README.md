# Flow Orca 插件

orca-workflow 的 Flow 进度 Orca 侧边栏插件：在一个面板里看**多个仓库**的 Flow
状态（需要你处理 / 运行中 / 未接手 / 等待中），点击项目和 Flow 卡片直接跳转到
对应 Orca workspace。面板 UI 已按 mockit 拍板的 A 方案（按项目分组）定稿，见
`mock/`。

状态：立项中（issue #1），尚未发布。首个可用版本发布后安装方式：

```sh
orca plugin install allanpk716/flow-orca-plugin   # 首次，按提示带 --approve <fingerprint> 重跑
orca plugin update allanpk716.flow                # 之后取最新的 vX.Y.Z tag
```

## 与 orca-workflow 的关系

- 本插件是 [orca-workflow](https://github.com/allanpk716/orca-workflow) 的伴生
  插件：只读展示 Flow 状态，不执行任何 `/flow` 命令；数据来自各仓库的 GitHub
  Issues（`flow:active` / `flow:ready` 标签）和 Orca 的 workspace / agent 状态。
- **终端 Watch 不受影响**：`/flow watch` 的终端看板照常可用。手机版 Orca 不支持
  插件面板，在手机上请继续用终端 Watch 看进度。
- 第一版只覆盖本机（local host）注册的项目；远程主机上的仓库后续再支持。

## 开发

```sh
orca plugin types . --json
npx tsc -p .
orca plugin test . --json
orca plugin validate . --json
orca plugin check . --json
```

面板场景截图（可用后）：

```sh
orca plugin shot . --scenario normal --panel flow
```

如果插件尚未获得本机授权，Orca 会返回 `approval_required`（退出码 3）。不要自动
批准，由使用者确认后再处理。

## mock 拍板记录

2026-12-21 mockit 提交 `km2jy9` 三方案（A 按项目分组 / B 项目卡片总览 /
C 行动优先），裁决选中 **A**，无批注。候选页面存于 `mock/`，其中
`mock/variant-a.html` 是定稿依据。
