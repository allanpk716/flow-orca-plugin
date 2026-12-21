# mock 候选与拍板记录

2026-12-21 mockit 提交 `km2jy9`《Flow 进度 Orca 插件面板 · 三方案拍板》，
裁决 **choose 候选 1（A · 按项目分组）**，无批注。

三个候选同一套示例数据（orca-workflow / proxy-hub / ssh-manager-mcp，含运行中、
待处理、未接手、等待中各类状态），可直接打开交互：

- `variant-a.html` — **中选定稿**：汇总条 + 筛选 chips（全部 / 待处理 / 运行中）
  + 按 repo 分节；flow 卡片含四阶段进度（feature：设计→实现→审查→PR；fix：
  诊断→…）、票进度、coordinator 徽章（在线 / 已中断 / 讨论中）；action 行按
  tier 着色，命令可复制、PR 可跳浏览器；未接手 / 等待中弱化。点击卡片跳项目。
- `variant-b.html` — 顶部项目状态点阵 + 高密度项目卡（未中选）。
- `variant-c.html` — 跨项目“需要你处理”置顶的行动优先布局（未中选）。

阶段名、票进度、coordinator 标签与 flowctl `statusModel` 的字段一一对应。
