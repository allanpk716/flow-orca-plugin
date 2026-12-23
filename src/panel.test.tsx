import { assert, mockHost, mount, test, type TreeSnapshot } from 'orca/testing'
import { parseSnapshot } from './aggregate'
import {
  emptySnapshot,
  flowctlMissingSnapshot,
  githubCooldownSnapshot,
  githubThrottleSnapshot,
  GITHUB_COOLDOWN_UNTIL,
  GITHUB_DATA_GENERATED_AT,
  GITHUB_THROTTLE_RESET_AT,
  KNOWN_WORKFLOW_VERSION,
  normalSnapshot,
  projectListFailedSnapshot,
  repoFailedSnapshot,
  WSL_WORKFLOW_VERSION,
  wslSnapshot
} from './fixtures'
import * as panel from './panel'
import type { FlowPanelSnapshot } from './protocol'
import { PLUGIN_VERSION } from './version'

const knownFooterText = `Flow 插件 v${PLUGIN_VERSION} · ${KNOWN_WORKFLOW_VERSION}`
const unknownFooterText = `Flow 插件 v${PLUGIN_VERSION} · orca-workflow 版本未知`

function snapshotHost(snapshot: FlowPanelSnapshot, requests: Record<string, unknown> = {}) {
  return mockHost({
    requests: {
      'flow.getState': () => snapshot,
      'flow.open': () => ({ opened: true }),
      'flow.copy': () => ({ copied: true }),
      'flow.refresh': () => snapshot,
      ...requests
    }
  })
}

function clockText(at: number): string {
  return new Date(at).toLocaleTimeString('sv-SE', {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit'
  })
}

type TreeNode = TreeSnapshot | string

function subtreeWithKey(root: TreeNode, key: string): TreeSnapshot | null {
  if (typeof root === 'string') return null
  if (root.key === key) return root
  for (const child of root.children ?? []) {
    const match = subtreeWithKey(child, key)
    if (match !== null) return match
  }
  return null
}

test('renders Flow groups with their actions and orphan action groups', async () => {
  const opened: unknown[] = []
  const host = mockHost({
    requests: {
      'flow.getState': () => normalSnapshot(),
      'flow.open': (input: { projectId: string; flowId?: number }) => {
        opened.push(input)
        return { opened: true }
      },
      'flow.refresh': () => normalSnapshot()
    }
  })
  const view = await mount(panel, { host })

  assert.ok(view.find({ text: '2 个项目 · 3 件待处理 · 4 个 Flow 运行中' }))
  assert.ok(view.find({ text: 'alpha-repo' }))
  assert.ok(view.find({ text: '5 活跃' }))
  assert.ok(view.find({ text: 'proxy-hub' }))
  assert.ok(view.find({ text: '1 活跃' }))

  const flow7 = view.find({ testId: 'flow-group-p-alpha-7' })
  if (flow7 == null) throw new Error('missing flow group for #7')
  assert.ok(flow7.text.includes('#7 修复问候语输出'))
  assert.equal(flow7.text.includes('#12 PR 已关闭未合并'), false)
  assert.equal(flow7.text.includes('到 Coordinator 标签页回答'), false)

  const flow8 = view.find({ testId: 'flow-group-p-alpha-8' })
  if (flow8 == null) throw new Error('missing flow group for #8')
  assert.ok(flow8.text.includes('#8 增加导出按钮'))
  assert.ok(flow8.text.includes('到 Coordinator 标签页回答'))
  assert.ok(flow8.text.includes('/flow switch term_8'))
  assert.equal(flow8.text.includes('#12 PR 已关闭未合并'), false)
  assert.equal(flow8.text.includes('#131 PR 待合并'), false)

  const flow15 = view.find({ testId: 'flow-group-p-alpha-15' })
  if (flow15 == null) throw new Error('missing flow group for #15')
  assert.ok(
    flow15.text.includes(
      '面板显示改进：每个 Flow 的信息文字不能换行，需要把面板左右拉伸到最大才能看全文字；各 Flow 之间以及与待关注条目之间缺少明显分隔，内容容易混着看'
    )
  )

  const orphan12 = view.find({ testId: 'orphan-actions-p-alpha-12' })
  if (orphan12 == null) throw new Error('missing orphan action group for #12')
  assert.ok(orphan12.text.includes('#12 PR 已关闭未合并'))
  const orphan131 = view.find({ testId: 'orphan-actions-p-alpha-131' })
  if (orphan131 == null) throw new Error('missing orphan action group for #131')
  assert.ok(orphan131.text.includes('#131 PR 待合并'))
  assert.equal(orphan131.text.includes('#8 增加导出按钮'), false)

  assert.ok(view.find({ testId: 'flow-group-p-proxy-31' }))
  assert.ok(view.find({ text: 'fix' }))
  assert.ok(view.find({ text: 'feature' }))
  // fix #7 is in implement: diagnose is done, implement is current.
  assert.ok(view.find({ text: '✓ 诊断' }))
  assert.ok(view.find({ type: 'Badge', text: '● 实现' }))
  assert.ok(view.find({ text: '审查' }))
  assert.ok(view.find({ text: 'PR' }))
  // feature #8 is in design.
  assert.ok(view.find({ type: 'Badge', text: '● 设计' }))
  assert.ok(view.find({ text: '→' }))
  // fix #31 is in diagnose.
  assert.ok(view.find({ text: '诊断' }))
  assert.ok(view.find({ text: '在线' }))
  assert.ok(view.find({ text: '讨论中' }))
  assert.ok(view.find({ text: '已中断' }))
  assert.ok(view.find({ text: '■■■■□□□□□□□□□□ 4/14' }))
  assert.ok(view.find({ text: '■■□□□ 2/5' }))
  assert.ok(view.find({ role: 'button', text: '刷新' }))
  assert.ok(view.find({ label: '打开 alpha-repo' }))
  assert.equal(view.findAll({ type: 'Separator' }).length, 1)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  assert.deepEqual(view.refusals, [])

  await view.press({ testId: 'flow-card-p-alpha-7' })
  assert.deepEqual(opened, [{ projectId: 'p-alpha', flowId: 7 }])
  await view.press({ testId: 'open-project-p-alpha' })
  assert.deepEqual(opened.at(-1), { projectId: 'p-alpha' })
  await view.unmount()
})

test('renders WSL host labels, disconnected notices, and environment versions', async () => {
  const view = await mount(panel, { host: snapshotHost(wslSnapshot()) })

  assert.ok(view.find({ text: '3 个项目 · 3 件待处理 · 5 个 Flow 运行中' }))
  assert.ok(view.find({ text: 'Ubuntu-24.04 (WSL)' }))
  assert.ok(view.find({ text: 'flow-toy-wsl29' }))
  assert.ok(
    view.find({
      text: 'Ubuntu-24.04-2 (WSL) 未连接：在 Orca 里连接该 WSL host 后自动恢复'
    })
  )
  assert.ok(
    view.find({
      text: `Ubuntu-24.04 (WSL) · ${WSL_WORKFLOW_VERSION}`
    })
  )
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})

test('renders an action row without a body when flowctl gives only a label', async () => {
  const snapshot = normalSnapshot()
  const alpha = snapshot.projects[0]
  if (alpha?.model == null) throw new Error('missing alpha model')
  const action = alpha.model.actions[0]
  if (action === undefined) throw new Error('missing action')
  action.text = '刷新失败：gh 请求超时'
  action.label = '刷新失败：gh 请求超时'
  action.action = null
  action.command = null

  const view = await mount(panel, { host: snapshotHost(snapshot) })
  const orphan = view.find({ testId: 'orphan-actions-p-alpha-12' })
  if (orphan == null) throw new Error('missing orphan action group for #12')
  assert.ok(orphan.text.includes('刷新失败：gh 请求超时'))
  // Only the title renders; a body would repeat the same words.
  assert.equal(view.findAll({ type: 'Text', text: '刷新失败：gh 请求超时' }).length, 1)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})

test('renders each action command once and drops the flow number inside its group', async () => {
  const view = await mount(panel, { host: snapshotHost(normalSnapshot()) })

  // flowctl's resume action is the command itself, so it must not become body + command.
  assert.ok(view.find({ type: 'Text', text: '#12 PR 已关闭未合并' }))
  assert.equal(view.findAll({ text: '/flow resume 12' }).length, 1)

  // flowctl's pending_gate action ends with （command）; the body drops that suffix.
  assert.ok(view.find({ text: '到 Coordinator 标签页回答' }))
  assert.equal(view.find({ text: '到 Coordinator 标签页回答（/flow switch term_8）' }), null)
  assert.equal(view.findAll({ text: '/flow switch term_8' }).length, 1)

  // The group title already shows #8, so the in-group action title drops that prefix.
  assert.ok(view.find({ type: 'Text', text: '增加导出按钮' }))
  // The Flow number and Flow title are one wrapping unit.
  assert.ok(view.find({ type: 'Text', text: '#8 增加导出按钮' }))
  // Orphan action groups keep #N because their Flow card is not there.
  assert.ok(view.find({ type: 'Text', text: '#131 PR 待合并' }))

  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})

test('renders the Flow number and its long title as one wrapping unit', async () => {
  const view = await mount(panel, { host: snapshotHost(normalSnapshot()) })

  const expected =
    '#15 面板显示改进：每个 Flow 的信息文字不能换行，需要把面板左右拉伸到最大才能看全文字；各 Flow 之间以及与待关注条目之间缺少明显分隔，内容容易混着看'
  assert.ok(view.find({ type: 'Text', text: expected }))
  assert.equal(view.find({ type: 'Text', text: '#15' }), null)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})

test('renders the version footer at the bottom of the panel', async () => {
  const view = await mount(panel, { host: snapshotHost(normalSnapshot()) })

  const footer = view.find({ type: 'Text', text: knownFooterText })
  if (footer == null) throw new Error('missing version footer')
  assert.equal(footer.props.muted, true)
  assert.equal(footer.props.size, 'xs')
  assert.equal(view.find({ role: 'button', text: knownFooterText }), null)

  const tree = view.tree()
  if (typeof tree === 'string' || tree === null) throw new Error('missing panel tree')
  const children = tree.children ?? []
  const last = children[children.length - 1]
  if (last === undefined || typeof last === 'string') throw new Error('missing footer node')
  assert.equal(last.type, 'Text')
  assert.equal(last.props?.muted, true)
  assert.equal(last.props?.size, 'xs')
  assert.deepEqual(last.children, [knownFooterText])
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})

test('renders the unknown workflow footer when the version is unavailable', async () => {
  const snapshot = normalSnapshot()
  snapshot.versions = { ...snapshot.versions, workflow: null }
  const view = await mount(panel, { host: snapshotHost(snapshot) })

  assert.ok(view.find({ type: 'Text', text: unknownFooterText }))
  assert.equal(view.find({ text: knownFooterText }), null)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})

test('renders the project jump button outside the section title row', async () => {
  const view = await mount(panel, { host: snapshotHost(normalSnapshot()) })

  const inner = view.find({ type: 'Row', testId: 'section-header-text-p-alpha' })
  if (inner == null) throw new Error('missing alpha section text row')

  const tree = view.tree()
  if (typeof tree === 'string' || tree === null) throw new Error('missing panel tree')
  const titleSubtree = subtreeWithKey(tree, 'section-header-text-p-alpha')
  if (titleSubtree == null) throw new Error('missing alpha section title subtree')
  assert.ok(inner.text.includes('alpha-repo'))
  assert.ok(inner.text.includes('5 活跃'))
  assert.equal(
    subtreeWithKey(titleSubtree, 'open-project-p-alpha'),
    null,
    'the project jump button must not be inside the section title row'
  )
  assert.ok(view.find({ testId: 'open-project-p-alpha' }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})

test('renders a link-only action without a command', async () => {
  const snapshot = normalSnapshot()
  const alpha = snapshot.projects[0]
  if (alpha?.model == null) throw new Error('missing alpha model')
  const action = alpha.model.actions[1]
  if (action === undefined) throw new Error('missing link-only action')
  action.action = '到 Coordinator 标签页回答'
  action.command = null

  const view = await mount(panel, { host: snapshotHost(snapshot) })
  assert.ok(view.find({ role: 'button', text: '打开链接 ↗' }))
  assert.equal(view.find({ type: 'Code', text: '/flow switch term_8' }), null)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})

test('renders filter chips and defaults to all Flow state', async () => {
  const view = await mount(panel, { host: snapshotHost(normalSnapshot()) })
  assert.ok(view.find({ role: 'button', text: '全部' }))
  assert.equal(view.find({ role: 'button', text: '全部 4' }), null)
  assert.ok(view.find({ role: 'button', text: '待处理 3' }))
  assert.ok(view.find({ role: 'button', text: '运行中 4' }))
  assert.ok(view.find({ testId: 'flow-group-p-alpha-8' }))
  assert.ok(view.find({ text: '到 Coordinator 标签页回答' }))
  assert.ok(view.find({ testId: 'flow-group-p-proxy-31' }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})

test('filters to Flow groups with actions and orphan groups only', async () => {
  const view = await mount(panel, { host: snapshotHost(normalSnapshot()) })

  await view.press({ role: 'button', text: '待处理 3' })

  const flow8 = view.find({ testId: 'flow-group-p-alpha-8' })
  if (flow8 == null) throw new Error('missing flow group for #8')
  assert.ok(view.find({ text: '到 Coordinator 标签页回答' }))
  assert.ok(flow8.text.includes('/flow switch term_8'))
  // The card keeps only its title row in the actions filter.
  assert.equal(view.find({ type: 'Badge', text: '● 设计' }), null)
  assert.equal(flow8.text.includes('讨论中'), false)
  assert.equal(view.find({ testId: 'flow-group-p-alpha-7' }), null)
  assert.equal(view.find({ testId: 'flow-group-p-alpha-15' }), null)
  assert.ok(view.find({ testId: 'orphan-actions-p-alpha-12' }))
  assert.ok(view.find({ testId: 'orphan-actions-p-alpha-131' }))
  assert.equal(view.find({ text: 'proxy-hub' }), null)
  assert.equal(view.find({ testId: 'minor-p-alpha' }), null)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})

test('filters to running Flow groups and hides action sub-blocks', async () => {
  const view = await mount(panel, { host: snapshotHost(normalSnapshot()) })

  await view.press({ role: 'button', text: '运行中 4' })

  assert.ok(view.find({ testId: 'flow-group-p-alpha-7' }))
  const flow8 = view.find({ testId: 'flow-group-p-alpha-8' })
  if (flow8 == null) throw new Error('missing flow group for #8')
  assert.ok(flow8.text.includes('#8 增加导出按钮'))
  assert.equal(flow8.text.includes('到 Coordinator 标签页回答'), false)
  assert.equal(flow8.text.includes('/flow switch term_8'), false)
  assert.ok(view.find({ type: 'Badge', text: '● 设计' }))
  assert.ok(view.find({ testId: 'flow-group-p-alpha-15' }))
  assert.ok(view.find({ testId: 'flow-group-p-proxy-31' }))
  assert.equal(view.find({ testId: 'orphan-actions-p-alpha-12' }), null)
  assert.equal(view.find({ testId: 'orphan-actions-p-alpha-131' }), null)
  assert.equal(view.find({ text: '到 Coordinator 标签页回答' }), null)
  assert.equal(view.find({ text: '/flow switch term_8' }), null)
  assert.equal(view.find({ testId: 'minor-p-alpha' }), null)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})

test('renders three unclaimed and waiting rows, then an “另有 N 个…” line', async () => {
  const view = await mount(panel, { host: snapshotHost(normalSnapshot()) })
  const minorAlpha = view.find({ testId: 'minor-p-alpha' })
  if (minorAlpha == null) throw new Error('missing minor block for alpha')
  assert.ok(minorAlpha.text.includes('未接手 · 等待中'))
  assert.ok(minorAlpha.text.includes('#9 支持 IPv6 出口 → /flow #9'))
  assert.ok(minorAlpha.text.includes('#11 重试构建失败（待分诊） → /flow #11'))
  assert.ok(minorAlpha.text.includes('#10 清理废弃接口 → /flow #10'))
  assert.ok(view.find({ testId: 'copy-unclaimed-p-alpha-9' }))
  assert.ok(minorAlpha.text.includes('另有 2 个未接手'))
  const minorProxy = view.find({ testId: 'minor-p-proxy' })
  if (minorProxy == null) throw new Error('missing minor block for proxy')
  assert.ok(minorProxy.text.includes('未接手 · 等待中'))
  assert.ok(minorProxy.text.includes('#33 支持 IPv6 出口 · 等 #31 合并'))
  assert.ok(minorProxy.text.includes('#34 转发规则导入导出（待分诊） · 等 #31、#32 合并'))
  assert.ok(minorProxy.text.includes('#35 重放失败请求 · 等 #32 合并'))
  assert.ok(minorProxy.text.includes('另有 2 个等待中'))
  assert.equal(view.find({ text: '另有 0 个未接手' }), null)
  assert.equal(view.find({ text: '另有 0 个等待中' }), null)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})

test('marks waiting rows that still need triage', async () => {
  const view = await mount(panel, { host: snapshotHost(normalSnapshot()) })
  assert.ok(view.find({ text: '#34 转发规则导入导出（待分诊） · 等 #31、#32 合并' }))
  assert.equal(view.find({ text: '#33 支持 IPv6 出口（待分诊） · 等 #31 合并' }), null)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})

test('shows unclaimed and waiting query failures from statusModel', async () => {
  const snapshot = normalSnapshot()
  const alpha = snapshot.projects[0]
  if (alpha?.model == null) throw new Error('missing alpha model')
  alpha.model.unclaimed.error = 'gh 请求超时'
  alpha.model.unclaimed.items = []
  alpha.model.unclaimed.more = 0
  const proxy = snapshot.projects[1]
  if (proxy?.model == null) throw new Error('missing proxy model')
  proxy.model.waiting.error = '依赖状态查询失败'
  proxy.model.waiting.items = []
  proxy.model.waiting.more = 0

  const view = await mount(panel, { host: snapshotHost(snapshot) })
  const minorAlpha = view.find({ testId: 'minor-p-alpha' })
  if (minorAlpha == null) throw new Error('missing minor block for alpha')
  assert.ok(minorAlpha.text.includes('未接手查询失败：gh 请求超时'))
  const minorProxy = view.find({ testId: 'minor-p-proxy' })
  if (minorProxy == null) throw new Error('missing minor block for proxy')
  assert.ok(minorProxy.text.includes('等待中查询失败：依赖状态查询失败'))
  assert.equal(view.find({ text: '另有 2 个未接手' }), null)
  assert.equal(view.find({ text: '另有 2 个等待中' }), null)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})

test('shows the mergeFirst hint and renders unclaimed rows without commands', async () => {
  const snapshot = normalSnapshot()
  const alpha = snapshot.projects[0]
  if (alpha?.model == null) throw new Error('missing alpha model')
  alpha.model.unclaimed.mergeFirst = [82, 91]
  alpha.model.unclaimed.items = [
    {
      number: 83,
      title: '清理 worktree',
      triage: false,
      text: '#83 清理 worktree',
      label: '#83 清理 worktree',
      action: null,
      command: null,
      index: null
    }
  ]

  const view = await mount(panel, { host: snapshotHost(snapshot) })
  const minorAlpha = view.find({ testId: 'minor-p-alpha' })
  if (minorAlpha == null) throw new Error('missing minor block for alpha')
  assert.ok(minorAlpha.text.includes('先 /flow merge 82、91 再开新 Flow'))
  assert.ok(minorAlpha.text.includes('#83 清理 worktree'))
  assert.equal(view.find({ testId: 'copy-unclaimed-p-alpha-83' }), null)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})

test('hides the mergeFirst hint when there is no unclaimed group', async () => {
  const snapshot = normalSnapshot()
  const alpha = snapshot.projects[0]
  if (alpha?.model == null) throw new Error('missing alpha model')
  alpha.model.unclaimed.mergeFirst = [82]
  alpha.model.unclaimed.items = []
  alpha.model.unclaimed.more = 0

  const view = await mount(panel, { host: snapshotHost(snapshot) })
  assert.equal(view.find({ text: '先 /flow merge 82 再开新 Flow' }), null)
  assert.equal(view.find({ testId: 'minor-p-alpha' }), null)
  assert.equal(view.find({ text: '另有 0 个未接手' }), null)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})

test('copies action commands and opens action links', async () => {
  const copied: { text: string }[] = []
  const opened: unknown[] = []
  const host = mockHost({
    requests: {
      'flow.getState': () => normalSnapshot(),
      'flow.open': (input: { projectId: string; flowId?: number }) => {
        opened.push(input)
        return { opened: true }
      },
      'flow.refresh': () => normalSnapshot(),
      'flow.copy': (input: { text: string }) => {
        copied.push(input)
        return { copied: true }
      }
    },
    results: {
      'shell.openExternal': () => ({ opened: true })
    }
  })
  const view = await mount(panel, { host })

  assert.ok(view.find({ text: '/flow switch term_8' }))
  assert.equal(view.find({ role: 'button', text: '/flow switch term_8' }), null)
  await view.press({ testId: 'copy-action-8-2' })
  assert.deepEqual(copied, [{ text: '/flow switch term_8' }])
  // Pressing a control in the action sub-block must not jump to the Flow's workspace.
  assert.deepEqual(opened, [])
  await view.press({ testId: 'copy-unclaimed-p-alpha-9' })
  assert.deepEqual(copied, [{ text: '/flow switch term_8' }, { text: '/flow #9' }])
  await view.press({ role: 'button', text: '打开链接 ↗' })
  assert.deepEqual(host.callsOf('shell.openExternal'), [
    { url: 'https://github.com/allanpk716/alpha-repo/issues/8' }
  ])
  assert.deepEqual(view.refusals, [])

  await view.unmount()
})

test('shows the empty state when no project is active', async () => {
  const view = await mount(panel, { host: snapshotHost(emptySnapshot()) })
  assert.ok(view.find({ text: '没有进行中的 Flow' }))
  assert.equal(view.find({ text: '2 个项目 · 2 件待处理 · 3 个 Flow 运行中' }), null)
  assert.ok(view.find({ text: knownFooterText }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})

test('shows the GitHub cooldown banner and cached data generation time', async () => {
  const view = await mount(panel, { host: snapshotHost(githubCooldownSnapshot()) })

  assert.ok(view.find({ text: `GitHub 限流冷却中，${clockText(GITHUB_COOLDOWN_UNTIL)} 恢复` }))
  assert.ok(view.find({ text: `数据生成于 ${clockText(GITHUB_DATA_GENERATED_AT)}` }))
  assert.equal(view.find({ text: 'GitHub 额度偏低' }), null)
  assert.ok(view.find({ text: knownFooterText }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})

test('shows the GitHub throttle notice when there is no cooldown', async () => {
  const view = await mount(panel, { host: snapshotHost(githubThrottleSnapshot()) })

  assert.ok(
    view.find({
      text: `GitHub 额度偏低（剩 12%，${clockText(GITHUB_THROTTLE_RESET_AT)} 重置），刷新放慢到每 3 分钟`
    })
  )
  assert.equal(view.find({ text: 'GitHub 限流冷却中' }), null)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})

test('parses legacy snapshots without GitHub metadata', () => {
  const legacy = normalSnapshot() as unknown as Record<string, unknown>
  delete legacy.github
  delete legacy.versions
  const projects = legacy.projects as Record<string, unknown>[]
  for (const section of projects) delete section.dataGeneratedAt

  const parsed = parseSnapshot(legacy)
  if (parsed === null) throw new Error('legacy snapshot should parse')
  assert.deepEqual(parsed.github, { cooldownUntil: null, throttle: null })
  assert.deepEqual(parsed.versions, { plugin: PLUGIN_VERSION, workflow: null })
  assert.equal(parsed.projects[0]?.dataGeneratedAt, null)
})

test('shows the flowctl missing error with the path', async () => {
  const view = await mount(panel, { host: snapshotHost(flowctlMissingSnapshot()) })
  assert.ok(view.find({ text: '未找到 orca-workflow（flowctl.mjs）：~/.claude/skills/flow/flowctl.mjs' }))
  assert.equal(view.find({ text: '没有进行中的 Flow' }), null)
  assert.ok(view.find({ text: unknownFooterText }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})

test('shows the project list failure', async () => {
  const view = await mount(panel, { host: snapshotHost(projectListFailedSnapshot()) })
  assert.ok(view.find({ text: '读取项目列表失败：host unavailable' }))
  assert.ok(view.find({ text: knownFooterText }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})

test('shows a failed repository inline while other sections render', async () => {
  const view = await mount(panel, { host: snapshotHost(repoFailedSnapshot()) })
  assert.ok(view.find({ text: '刷新失败：gh 请求超时' }))
  const flow7 = view.find({ testId: 'flow-group-p-alpha-7' })
  if (flow7 == null) throw new Error('missing flow group for #7')
  assert.ok(flow7.text.includes('#7 修复问候语输出'))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})

test('refreshes through the refresh button', async () => {
  const refreshed: unknown[] = []
  const next = { ...normalSnapshot(), refreshing: true, totals: { projects: 2, actions: 0, running: 4 } }
  const host = mockHost({
    requests: {
      'flow.getState': () => normalSnapshot(),
      'flow.refresh': () => {
        refreshed.push('flow.refresh')
        return next
      },
      'flow.open': () => ({ opened: true })
    }
  })
  const view = await mount(panel, { host })
  assert.ok(view.find({ text: '2 个项目 · 3 件待处理 · 4 个 Flow 运行中' }))

  await view.press({ role: 'button', text: '刷新' })
  assert.deepEqual(refreshed, ['flow.refresh'])
  assert.ok(view.find({ text: '2 个项目 · 0 件待处理 · 4 个 Flow 运行中' }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})
