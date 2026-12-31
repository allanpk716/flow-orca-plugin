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
  normalSnapshot,
  projectListFailedSnapshot,
  repoFailedSnapshot,
  upgradableNoteSnapshot,
  upgradableSnapshot,
  UPGRADE_CHECKED_AT,
  upgradeRefusedSnapshot,
  upgradeResultSnapshot,
  upgradingSnapshot,
  WSL_WORKFLOW_VERSION,
  wslSnapshot
} from './fixtures'
import * as panel from './panel'
import type { FlowPanelSnapshot } from './protocol'
import { PLUGIN_VERSION } from './version'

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
  assert.equal(view.findAll({ type: 'Separator' }).length, 2)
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
  await view.press({ role: 'button', text: /版本与升级/ })
  assert.ok(
    view.find({
      text: `当前：${WSL_WORKFLOW_VERSION}`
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

test('renders the collapsed version section with the upgradable badge', async () => {
  const view = await mount(panel, { host: snapshotHost(upgradableSnapshot()) })

  assert.ok(view.find({ role: 'button', text: /版本与升级/ }))
  assert.ok(view.find({ text: '3 个可升级' }))
  assert.ok(view.find({ role: 'button', text: '检查更新' }))
  assert.ok(view.find({ type: 'Text', text: /^上次检查：/ }))
  assert.equal(view.find({ text: '面板插件（本机）' }), null)
  assert.equal(view.find({ text: '较新版本：v1.6.0、v1.5.1、v1.5.0' }), null)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})

test('hides the badge when every target is current', async () => {
  const view = await mount(panel, { host: snapshotHost(normalSnapshot()) })

  assert.equal(view.find({ text: '0 个可升级' }), null)
  assert.equal(view.find({ text: /个可升级/ }), null)
  await view.press({ role: 'button', text: /版本与升级/ })
  assert.ok(view.find({ text: '已是最新' }))
  assert.equal(view.find({ role: 'button', text: '升级' }), null)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})

test('expands the version section and renders each upgrade row', async () => {
  const view = await mount(panel, { host: snapshotHost(upgradableSnapshot()) })
  await view.press({ role: 'button', text: /版本与升级/ })

  const pluginHeader = view.find({ testId: 'upgrade-header-plugin' })
  if (pluginHeader == null) throw new Error('missing plugin upgrade row')
  assert.ok(pluginHeader.text.includes('面板插件（本机）'))
  const pluginVersions = view.find({ testId: 'upgrade-versions-plugin' })
  if (pluginVersions == null) throw new Error('missing plugin upgrade versions')
  assert.ok(pluginVersions.text.includes(`当前：v${PLUGIN_VERSION}`))
  assert.ok(pluginVersions.text.includes('最新：v0.6.0'))
  assert.ok(pluginVersions.text.includes('较新版本：v0.6.0'))
  const upgradeButton = view.find({ role: 'button', text: '升级' })
  assert.ok(upgradeButton !== null)
  // The plugin row's button is wired too; only a running job disables it.
  assert.equal(upgradeButton.disabled, false)

  const localHeader = view.find({ testId: 'upgrade-header-workflow:local' })
  if (localHeader == null) throw new Error('missing local workflow upgrade row')
  assert.ok(localHeader.text.includes('orca-workflow（本机）'))
  const localVersions = view.find({ testId: 'upgrade-versions-workflow:local' })
  if (localVersions == null) throw new Error('missing local workflow upgrade versions')
  assert.ok(localVersions.text.includes('当前：v1.4.0'))
  assert.ok(localVersions.text.includes('较新版本：v1.6.0、v1.5.1、v1.5.0'))
  assert.ok(view.find({ text: 'orca-workflow（WSL · Ubuntu-24.04）' }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})

test('shows notes, errors, and the manual command in upgrade rows', async () => {
  const snapshot = upgradableNoteSnapshot()
  const plugin = snapshot.upgrades[0]
  if (plugin === undefined) throw new Error('missing plugin target')
  plugin.latest = 'v0.6.0'
  plugin.upgradable = true
  plugin.manualCommand = 'orca plugin update allanpk716.flow'
  const wsl = snapshot.upgrades[2]
  if (wsl === undefined) throw new Error('missing WSL target')
  wsl.error = 'network unreachable'
  wsl.current = 'v1.3.0'
  wsl.latest = 'v1.6.0'
  wsl.upgradable = false
  const copied: { text: string }[] = []
  const host = snapshotHost(snapshot, {
    'flow.copy': (input: { text: string }) => {
      copied.push(input)
      return { copied: true }
    }
  })
  const view = await mount(panel, { host })
  await view.press({ role: 'button', text: /版本与升级/ })

  assert.ok(view.find({ text: '开发检出，请手动 git 管理' }))
  assert.ok(view.find({ text: '需要 orca-workflow v1.4.0 以上才能在面板查询和升级' }))
  assert.ok(view.find({ text: '查询失败：network unreachable' }))
  assert.ok(view.find({ text: 'orca plugin update allanpk716.flow' }))
  await view.press({ testId: 'upgrade-copy-plugin' })
  assert.deepEqual(copied, [{ text: 'orca plugin update allanpk716.flow' }])
  assert.equal(view.find({ role: 'button', text: '升级' }), null)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})

test('checks updates and shows the spinner until the worker answers', async () => {
  const requested: string[] = []
  const checking = { ...upgradableSnapshot(), upgradeCheck: { checking: true, checkedAt: UPGRADE_CHECKED_AT } }
  const completed = { ...normalSnapshot(), upgradeCheck: { checking: false, checkedAt: UPGRADE_CHECKED_AT + 1_000 } }
  const host = snapshotHost(upgradableSnapshot(), {
    'flow.checkUpdates': () => {
      requested.push('flow.checkUpdates')
      return checking
    }
  })
  const view = await mount(panel, { host })
  await view.press({ role: 'button', text: '检查更新' })

  assert.deepEqual(requested, ['flow.checkUpdates'])
  assert.ok(view.find({ type: 'Spinner', label: '正在检查更新' }))
  assert.ok(view.find({ role: 'button', text: '检查更新' })?.disabled)
  await view.post('flow.changed', { snapshot: completed })
  await view.press({ role: 'button', text: /版本与升级/ })
  assert.equal(view.find({ type: 'Spinner', label: '正在检查更新' }), null)
  assert.equal(view.find({ text: '3 个可升级' }), null)
  assert.ok(view.find({ text: '已是最新' }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})

test('opens the upgrade confirm area and cancels it without a request', async () => {
  const requested: { targetId: string }[] = []
  const host = snapshotHost(upgradableSnapshot(), {
    'flow.upgrade': (input: { targetId: string }) => {
      requested.push(input)
      return { accepted: true, reason: null }
    }
  })
  const view = await mount(panel, { host })
  await view.press({ role: 'button', text: /版本与升级/ })

  await view.press({ testId: 'upgrade-action-workflow:local' })
  assert.ok(view.find({ text: '将 orca-workflow（本机） 从 v1.4.0 升到 v1.6.0' }))
  assert.ok(
    view.find({
      text: '升级后需重开 agent 会话才生效；本机有 Flow 在跑时会先被拒绝，之后可以选择强制升级'
    })
  )
  assert.ok(view.find({ role: 'button', text: '确认升级' }))

  await view.press({ testId: 'upgrade-cancel-workflow:local' })
  assert.equal(view.find({ text: '将 orca-workflow（本机） 从 v1.4.0 升到 v1.6.0' }), null)
  assert.equal(view.find({ role: 'button', text: '确认升级' }), null)
  assert.deepEqual(requested, [])
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})

test('confirms a workflow upgrade and shows the running job', async () => {
  const requested: { targetId: string }[] = []
  const host = snapshotHost(upgradableSnapshot(), {
    'flow.upgrade': (input: { targetId: string }) => {
      requested.push(input)
      return { accepted: true, reason: null }
    }
  })
  const view = await mount(panel, { host })
  await view.press({ role: 'button', text: /版本与升级/ })

  await view.press({ testId: 'upgrade-action-workflow:local' })
  await view.press({ testId: 'upgrade-confirm-workflow:local' })
  assert.deepEqual(requested, [{ targetId: 'workflow:local' }])
  assert.equal(view.find({ text: '将 orca-workflow（本机） 从 v1.4.0 升到 v1.6.0' }), null)

  await view.post('flow.changed', { snapshot: upgradingSnapshot() })
  assert.ok(view.find({ type: 'Spinner', label: '正在升级' }))
  assert.ok(view.find({ text: '正在升级…' }))
  const wslButton = view.find({ testId: 'upgrade-action-workflow:wsl:ubuntu-24.04' })
  assert.ok(wslButton != null)
  assert.equal(wslButton.disabled, true)
  const pluginButton = view.find({ testId: 'upgrade-action-plugin' })
  assert.ok(pluginButton != null)
  assert.equal(pluginButton.disabled, true)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})

test('shows the rejection reason when the worker refuses a confirmed upgrade', async () => {
  const requested: { targetId: string }[] = []
  const host = snapshotHost(upgradableSnapshot(), {
    'flow.upgrade': (input: { targetId: string }) => {
      requested.push(input)
      return { accepted: false, reason: '已有升级任务在运行' }
    }
  })
  const view = await mount(panel, { host })
  await view.press({ role: 'button', text: /版本与升级/ })

  await view.press({ testId: 'upgrade-action-workflow:local' })
  await view.press({ testId: 'upgrade-confirm-workflow:local' })
  assert.deepEqual(requested, [{ targetId: 'workflow:local' }])
  // The confirm area stays available for a retry, and the worker's reason is visible.
  assert.ok(view.find({ text: '将 orca-workflow（本机） 从 v1.4.0 升到 v1.6.0' }))
  assert.ok(view.find({ text: '无法升级：已有升级任务在运行' }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})

test('cancels force confirmation and returns to a normal upgrade', async () => {
  const requested: { targetId: string; force?: boolean }[] = []
  const host = snapshotHost(upgradeRefusedSnapshot(), {
    'flow.upgrade': (input: { targetId: string; force?: boolean }) => {
      requested.push(input)
      return { accepted: true, reason: null }
    }
  })
  const view = await mount(panel, { host })
  await view.press({ role: 'button', text: /版本与升级/ })

  await view.press({ testId: 'upgrade-force-workflow:local' })
  assert.ok(view.find({ text: '将强制把 orca-workflow（本机） 从 v1.4.0 升到 v1.6.0' }))
  assert.ok(
    view.find({
      text: '正在运行的 Flow 会在中途换用新版本的 flowctl，可能出错；请先确认这些 Flow 可以承受'
    })
  )
  assert.ok(view.find({ role: 'button', text: '确认强制升级' }))

  await view.press({ testId: 'upgrade-cancel-workflow:local' })
  assert.equal(view.find({ text: '将强制把 orca-workflow（本机） 从 v1.4.0 升到 v1.6.0' }), null)
  assert.equal(view.find({ role: 'button', text: '确认强制升级' }), null)

  await view.press({ testId: 'upgrade-action-workflow:local' })
  assert.ok(view.find({ text: '将 orca-workflow（本机） 从 v1.4.0 升到 v1.6.0' }))
  assert.ok(
    view.find({
      text: '升级后需重开 agent 会话才生效；本机有 Flow 在跑时会先被拒绝，之后可以选择强制升级'
    })
  )
  await view.press({ testId: 'upgrade-confirm-workflow:local' })
  assert.deepEqual(requested, [{ targetId: 'workflow:local' }])
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})

test('confirms a forced workflow upgrade and disables it while a job runs', async () => {
  const requested: { targetId: string; force?: boolean }[] = []
  const host = snapshotHost(upgradeRefusedSnapshot(), {
    'flow.upgrade': (input: { targetId: string; force?: boolean }) => {
      requested.push(input)
      return { accepted: true, reason: null }
    }
  })
  const view = await mount(panel, { host })
  await view.press({ role: 'button', text: /版本与升级/ })

  await view.press({ testId: 'upgrade-force-workflow:local' })
  await view.press({ testId: 'upgrade-confirm-workflow:local' })
  assert.deepEqual(requested, [{ targetId: 'workflow:local', force: true }])
  assert.equal(view.find({ text: '将强制把 orca-workflow（本机） 从 v1.4.0 升到 v1.6.0' }), null)

  const running = upgradeRefusedSnapshot()
  running.upgradeJob = { targetId: 'workflow:local', startedAt: UPGRADE_CHECKED_AT + 2_000 }
  await view.post('flow.changed', { snapshot: running })
  const forceButton = view.find({ testId: 'upgrade-force-workflow:local' })
  assert.ok(forceButton != null)
  assert.equal(forceButton.disabled, true)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})

test('keeps force confirmation when the worker refuses it', async () => {
  const requested: { targetId: string; force?: boolean }[] = []
  const host = snapshotHost(upgradeRefusedSnapshot(), {
    'flow.upgrade': (input: { targetId: string; force?: boolean }) => {
      requested.push(input)
      return { accepted: false, reason: '当前状态不能强制升级' }
    }
  })
  const view = await mount(panel, { host })
  await view.press({ role: 'button', text: /版本与升级/ })

  await view.press({ testId: 'upgrade-force-workflow:local' })
  await view.press({ testId: 'upgrade-confirm-workflow:local' })
  assert.deepEqual(requested, [{ targetId: 'workflow:local', force: true }])
  assert.ok(view.find({ text: '将强制把 orca-workflow（本机） 从 v1.4.0 升到 v1.6.0' }))
  assert.ok(view.find({ text: '无法升级：当前状态不能强制升级' }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})

test('confirms a plugin upgrade and shows the running job in the plugin row', async () => {
  const requested: { targetId: string }[] = []
  const host = snapshotHost(upgradableSnapshot(), {
    'flow.upgrade': (input: { targetId: string }) => {
      requested.push(input)
      return { accepted: true, reason: null }
    }
  })
  const view = await mount(panel, { host })
  await view.press({ role: 'button', text: /版本与升级/ })

  await view.press({ testId: 'upgrade-action-plugin' })
  assert.ok(view.find({ text: `将 面板插件（本机） 从 v${PLUGIN_VERSION} 升到 v0.6.0` }))
  assert.ok(view.find({ text: '升级后面板会自动重载' }))
  await view.press({ testId: 'upgrade-confirm-plugin' })
  assert.deepEqual(requested, [{ targetId: 'plugin' }])
  assert.equal(view.find({ text: `将 面板插件（本机） 从 v${PLUGIN_VERSION} 升到 v0.6.0` }), null)

  const jobSnapshot: FlowPanelSnapshot = {
    ...upgradableSnapshot(),
    upgradeJob: { targetId: 'plugin', startedAt: UPGRADE_CHECKED_AT + 2_000 }
  }
  await view.post('flow.changed', { snapshot: jobSnapshot })
  const pluginRow = view.find({ testId: 'upgrade-header-plugin' })
  if (pluginRow == null) throw new Error('missing plugin upgrade row')
  assert.ok(pluginRow.text.includes('正在升级…'))
  const localButton = view.find({ testId: 'upgrade-action-workflow:local' })
  assert.ok(localButton != null)
  assert.equal(localButton.disabled, true)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})

test('renders workflow upgrade results, including the rollback copy button', async () => {
  const snapshot = upgradeResultSnapshot()
  const copied: { text: string }[] = []
  const host = snapshotHost(snapshot, {
    'flow.copy': (input: { text: string }) => {
      copied.push(input)
      return { copied: true }
    }
  })
  const view = await mount(panel, { host })
  await view.press({ role: 'button', text: /版本与升级/ })

  assert.ok(view.find({ text: 'orca-workflow 已从 v1.3.0 升到 v1.6.0；重开 agent 会话后生效' }))
  assert.ok(view.find({ text: '升级失败：git checkout --detach v1.6.0 失败：冲突' }))
  assert.ok(view.find({ text: '退回：git -C ~/orca-workflow checkout v1.4.0' }))
  await view.press({ testId: 'upgrade-rollback-copy-workflow:local' })
  assert.deepEqual(copied, [{ text: 'git -C ~/orca-workflow checkout v1.4.0' }])
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})

test('renders a plugin approval result with the permission list and copyable command', async () => {
  const snapshot = upgradableSnapshot()
  const plugin = snapshot.upgrades[0]
  if (plugin === undefined) throw new Error('missing plugin target')
  plugin.result = {
    status: 'approval_required',
    from: `v${PLUGIN_VERSION}`,
    to: 'v0.6.0',
    reason: '面板插件 v0.6.0 申请了新的权限',
    rollback: null,
    approval: {
      access: ['workspace:read', 'workspace:write'],
      command: 'orca plugin update allanpk716.flow --approve 8f3c9a21'
    },
    at: UPGRADE_CHECKED_AT + 1_000
  }
  const copied: { text: string }[] = []
  const host = snapshotHost(snapshot, {
    'flow.copy': (input: { text: string }) => {
      copied.push(input)
      return { copied: true }
    }
  })
  const view = await mount(panel, { host })
  await view.press({ role: 'button', text: /版本与升级/ })

  assert.ok(view.find({ text: '新版本申请了新的权限，需要你在终端确认' }))
  assert.ok(view.find({ text: 'workspace:read、workspace:write' }))
  assert.ok(view.find({ text: 'orca plugin update allanpk716.flow --approve 8f3c9a21' }))
  // The panel never approves for the user: no approve button, only a copyable command.
  assert.equal(view.find({ role: 'button', text: /--approve/ }), null)
  await view.press({ testId: 'upgrade-approval-copy-plugin' })
  assert.deepEqual(copied, [{ text: 'orca plugin update allanpk716.flow --approve 8f3c9a21' }])
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})

test('renders the unknown plugin upgrade result after the ten minute deadline', async () => {
  const snapshot = upgradableSnapshot()
  const plugin = snapshot.upgrades[0]
  if (plugin === undefined) throw new Error('missing plugin target')
  plugin.result = {
    status: 'unknown',
    from: null,
    to: null,
    reason: null,
    rollback: null,
    approval: null,
    at: UPGRADE_CHECKED_AT + 1_000
  }
  const view = await mount(panel, { host: snapshotHost(snapshot) })
  await view.press({ role: 'button', text: /版本与升级/ })

  assert.ok(
    view.find({
      text: '面板插件升级结果未知：10 分钟内版本没有变化，请在终端运行 orca plugin list 查看'
    })
  )
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})

test('shows an old refused result as-is and offers no force button', async () => {
  const snapshot = upgradableSnapshot()
  const local = snapshot.upgrades[1]
  if (local === undefined) throw new Error('missing local target')
  local.result = {
    status: 'refused',
    from: 'v1.4.0',
    to: 'v1.6.0',
    reason: '本机还有 Flow 在跑：#118（~/orca/flow-orca-plugin）；确认要升级请加 --force',
    rollback: null,
    approval: null,
    at: UPGRADE_CHECKED_AT + 1_000
  }
  const view = await mount(panel, { host: snapshotHost(snapshot) })
  await view.press({ role: 'button', text: /版本与升级/ })

  assert.ok(
    view.find({
      text: '本机还有 Flow 在跑：#118（~/orca/flow-orca-plugin）；确认要升级请加 --force'
    })
  )
  assert.equal(view.find({ testId: 'upgrade-force-workflow:local' }), null)
  assert.equal(view.find({ role: 'button', text: '强制升级' }), null)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})

test('renders an up-to-date result without an upgrade button', async () => {
  const snapshot = upgradableSnapshot()
  const local = snapshot.upgrades[1]
  if (local === undefined) throw new Error('missing local target')
  local.current = 'v1.6.0'
  local.latest = 'v1.6.0'
  local.newer = []
  local.upgradable = false
  local.result = {
    status: 'up-to-date',
    from: 'v1.4.0',
    to: 'v1.6.0',
    reason: null,
    rollback: null,
    approval: null,
    at: UPGRADE_CHECKED_AT + 1_000
  }
  const view = await mount(panel, { host: snapshotHost(snapshot) })
  await view.press({ role: 'button', text: /版本与升级/ })

  assert.ok(view.find({ text: 'orca-workflow（本机） 已是 v1.6.0，无需升级' }))
  assert.ok(view.find({ type: 'Badge', text: '已是最新' }))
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
  assert.ok(view.find({ role: 'button', text: /版本与升级/ }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})

test('shows the GitHub cooldown banner and cached data generation time', async () => {
  const view = await mount(panel, { host: snapshotHost(githubCooldownSnapshot()) })

  assert.ok(view.find({ text: `GitHub 限流冷却中，${clockText(GITHUB_COOLDOWN_UNTIL)} 恢复` }))
  assert.ok(view.find({ text: `数据生成于 ${clockText(GITHUB_DATA_GENERATED_AT)}` }))
  assert.equal(view.find({ text: 'GitHub 额度偏低' }), null)
  assert.ok(view.find({ role: 'button', text: /版本与升级/ }))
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
  delete legacy.upgrades
  delete legacy.upgradeCheck
  delete legacy.upgradeJob
  const projects = legacy.projects as Record<string, unknown>[]
  for (const section of projects) delete section.dataGeneratedAt

  const parsed = parseSnapshot(legacy)
  if (parsed === null) throw new Error('legacy snapshot should parse')
  assert.deepEqual(parsed.github, { cooldownUntil: null, throttle: null })
  assert.deepEqual(parsed.upgrades, [])
  assert.deepEqual(parsed.upgradeCheck, { checking: false, checkedAt: null })
  assert.deepEqual(parsed.upgradeJob, null)
  assert.equal(parsed.projects[0]?.dataGeneratedAt, null)
})

test('shows the flowctl missing error with the path', async () => {
  const view = await mount(panel, { host: snapshotHost(flowctlMissingSnapshot()) })
  assert.ok(view.find({ text: '未找到 orca-workflow（flowctl.mjs）：~/.claude/skills/flow/flowctl.mjs' }))
  assert.equal(view.find({ text: '没有进行中的 Flow' }), null)
  await view.press({ role: 'button', text: /版本与升级/ })
  const pluginHeader = view.find({ testId: 'upgrade-header-plugin' })
  if (pluginHeader == null) throw new Error('missing plugin upgrade row')
  assert.ok(pluginHeader.text.includes('面板插件（本机）'))
  const pluginVersions = view.find({ testId: 'upgrade-versions-plugin' })
  if (pluginVersions == null) throw new Error('missing plugin upgrade versions')
  assert.ok(pluginVersions.text.includes(`当前：v${PLUGIN_VERSION}`))
  assert.ok(pluginVersions.text.includes('最新：未知'))
  assert.ok(view.find({ text: '尚未检查' }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})

test('shows the project list failure', async () => {
  const view = await mount(panel, { host: snapshotHost(projectListFailedSnapshot()) })
  assert.ok(view.find({ text: '读取项目列表失败：host unavailable' }))
  assert.ok(view.find({ role: 'button', text: /版本与升级/ }))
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
