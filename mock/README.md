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

## Flow #113 面板显示改进（2026-12-23）

1. mockit `d916bx`《Flow #113 面板显示改进 · 三方案拍板》：裁决 **choose 候选 2（B · Flow 归组）**。
   用户批注：「倾向于这个方案，但是待处理的显示看起来很难看，很突兀，如何跟运行中的项目看起来没有那么突兀」。
   - `113-variant-a.html`：边框卡片 + 琥珀色实心当前阶段徽章 + action 统一列在 Flow 卡片之后（未中选）
   - `113-variant-b.html`：**中选结构**。action 放进所属 Flow 的边框组块；当前阶段用实心 accent 徽章；未接手和等待中放进灰底弱化块
   - `113-variant-c.html`：分节整卡 + 浅底 Flow 卡片 + 「需要你处理」小标题（未中选）
2. mockit `gx9q4c`《候选 B 的待处理（action）弱化 · 三变体》：裁决 **choose 候选 3（b3 · 灰底子块）**，无批注。
   - `113-variant-b1.html`：action 作为卡片内的几行，前面加「待处理」小徽章（未中选）
   - `113-variant-b2.html`：action 文字不着色，紧急度靠组块边框颜色表示（未中选）
   - `113-variant-b3.html`：**定稿**。action 放进组块底部的灰底子块，只有图标着 tone 色

定稿＝`113-variant-b3.html`。所有候选都只用 Orca 组件能实现的效果（5 个 tone，Box 的边框、底色、圆角，Badge，Separator），全面板文字不截断。

## Flow #118 版本与升级（2026-12-24）

mockit `drg5gf`《Flow #118 面板「版本与升级」· 三方案拍板》：裁决 **choose 候选 3（c · 底部独立可折叠分节）**，无批注。

- `118-variant-a.html`：版本页脚原地展开，加「有新版本」徽章（未中选）
- `118-variant-b.html`：顶部 info Callout 提示加底部常驻的版本详情（未中选）
- `118-variant-c.html`：**定稿**。所有项目分节之后加「版本与升级」分节，默认收起，节头带「N 个可升级」徽章和「检查更新」。展开后用表格式行显示「对象 | 当前 | 最新 | 操作」，较新版本放在行下的灰字里。升级确认区和结果提示都在对应行下方。原来的灰字版本页脚删除。
