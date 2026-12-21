import { assert, mockHost, mount, test } from 'orca/testing'
import {
  emptySnapshot,
  flowctlMissingSnapshot,
  normalSnapshot,
  projectListFailedSnapshot,
  repoFailedSnapshot
} from './fixtures'
import * as panel from './panel'
import type { FlowPanelSnapshot } from './protocol'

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

test('renders the summary bar, project sections, and Flow cards', async () => {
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

  assert.ok(view.find({ text: '2 个项目 · 1 件待处理 · 3 个 Flow 运行中' }))
  assert.ok(view.find({ text: 'alpha-repo' }))
  assert.ok(view.find({ text: '2 活跃' }))
  assert.ok(view.find({ text: 'proxy-hub' }))
  assert.ok(view.find({ text: '1 活跃' }))
  assert.ok(view.find({ label: '#7 修复问候语输出' }))
  assert.ok(view.find({ text: '#8 增加导出按钮 → 到 Coordinator 标签页回答' }))
  const actionRows = view.findAll({
    type: 'Callout',
    label: '#8 增加导出按钮 → 到 Coordinator 标签页回答'
  })
  assert.deepEqual(
    actionRows.map((row) => row.props.tone),
    ['warning']
  )
  assert.ok(view.find({ label: '#31 连接池偶发泄漏' }))
  assert.ok(view.find({ text: 'fix' }))
  assert.ok(view.find({ text: 'feature' }))
  // fix #7 is in implement: diagnose is done, implement is current.
  assert.ok(view.find({ text: '✓ 诊断' }))
  assert.ok(view.find({ text: '● 实现' }))
  assert.ok(view.find({ text: '审查' }))
  assert.ok(view.find({ text: 'PR' }))
  // feature #8 is in design.
  assert.ok(view.find({ text: '● 设计' }))
  // fix #31 is in diagnose.
  assert.ok(view.find({ text: '诊断' }))
  assert.ok(view.find({ text: '在线' }))
  assert.ok(view.find({ text: '讨论中' }))
  assert.ok(view.find({ text: '已中断' }))
  assert.ok(view.find({ text: '■■■■□□□□□□□□□□ 4/14' }))
  assert.ok(view.find({ text: '■■□□□ 2/5' }))
  assert.ok(view.find({ role: 'button', text: '刷新' }))
  assert.ok(view.find({ label: '打开 alpha-repo' }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])

  await view.press({ testId: 'flow-card-p-alpha-7' })
  assert.deepEqual(opened, [{ projectId: 'p-alpha', flowId: 7 }])
  await view.press({ testId: 'open-project-p-alpha' })
  assert.deepEqual(opened.at(-1), { projectId: 'p-alpha' })
  await view.unmount()
})

test('renders filter chips and defaults to all Flow state', async () => {
  const view = await mount(panel, { host: snapshotHost(normalSnapshot()) })
  assert.ok(view.find({ role: 'button', text: '全部 3' }))
  assert.ok(view.find({ role: 'button', text: '待处理 1' }))
  assert.ok(view.find({ role: 'button', text: '运行中 3' }))
  assert.ok(view.find({ text: '#8 增加导出按钮 → 到 Coordinator 标签页回答' }))
  assert.ok(view.find({ label: '#31 连接池偶发泄漏' }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('filters to action rows and hides sections without actions', async () => {
  const view = await mount(panel, { host: snapshotHost(normalSnapshot()) })

  await view.press({ role: 'button', text: '待处理 1' })

  assert.ok(view.find({ text: '#8 增加导出按钮 → 到 Coordinator 标签页回答' }))
  assert.equal(view.find({ label: '#7 修复问候语输出' }), null)
  assert.equal(view.find({ label: '#31 连接池偶发泄漏' }), null)
  assert.equal(view.find({ text: 'proxy-hub' }), null)
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('filters to running Flow cards and hides sections without running Flows', async () => {
  const view = await mount(panel, { host: snapshotHost(normalSnapshot()) })

  await view.press({ role: 'button', text: '运行中 3' })

  assert.ok(view.find({ label: '#7 修复问候语输出' }))
  assert.ok(view.find({ label: '#31 连接池偶发泄漏' }))
  assert.equal(view.find({ text: '#8 增加导出按钮 → 到 Coordinator 标签页回答' }), null)
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('renders three unclaimed and waiting rows, then an “另有 N 个…” line', async () => {
  const view = await mount(panel, { host: snapshotHost(normalSnapshot()) })
  assert.ok(view.find({ text: '#9 支持 IPv6 出口 · 未接手' }))
  assert.ok(view.find({ text: '#11 重试构建失败 · 未接手' }))
  assert.ok(view.find({ text: '#10 清理废弃接口 · 未接手' }))
  assert.ok(view.find({ text: '另有 2 个未接手' }))
  assert.ok(view.find({ text: '#33 支持 IPv6 出口 · 等 #31 合并' }))
  assert.ok(view.find({ text: '#34 转发规则导入导出 · 等 #31、#32 合并' }))
  assert.ok(view.find({ text: '#35 重放失败请求 · 等 #32 合并' }))
  assert.ok(view.find({ text: '另有 2 个等待中' }))
  assert.equal(view.find({ text: '另有 0 个未接手' }), null)
  assert.equal(view.find({ text: '另有 0 个等待中' }), null)
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('shows the mergeFirst hint and renders unclaimed rows without commands', async () => {
  const snapshot = normalSnapshot()
  const alpha = snapshot.projects[0]
  if (alpha?.model === undefined) throw new Error('missing alpha model')
  alpha.model.unclaimed.mergeFirst = [82, 91]
  alpha.model.unclaimed.items = [
    {
      number: 83,
      title: '清理 worktree',
      triage: false,
      text: '#83 清理 worktree · 未接手',
      label: '#83 清理 worktree',
      action: '未接手',
      command: '/flow #83',
      index: 0
    }
  ]

  const view = await mount(panel, { host: snapshotHost(snapshot) })
  assert.ok(view.find({ text: '先 /flow merge 82、91 再开新 Flow' }))
  assert.ok(view.find({ text: '#83 清理 worktree · 未接手' }))
  assert.equal(view.find({ role: 'button', text: '/flow #83' }), null)
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('copies action commands and opens action links', async () => {
  const copied: { text: string }[] = []
  const host = mockHost({
    requests: {
      'flow.getState': () => normalSnapshot(),
      'flow.open': () => ({ opened: true }),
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

  await view.press({ role: 'button', text: '/flow switch term_8' })
  assert.deepEqual(copied, [{ text: '/flow switch term_8' }])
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
  assert.equal(view.find({ text: '2 个项目 · 1 件待处理 · 3 个 Flow 运行中' }), null)
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('shows the flowctl missing error with the path', async () => {
  const view = await mount(panel, { host: snapshotHost(flowctlMissingSnapshot()) })
  assert.ok(view.find({ text: '未找到 orca-workflow（flowctl.mjs）：~/.claude/skills/flow/flowctl.mjs' }))
  assert.equal(view.find({ text: '没有进行中的 Flow' }), null)
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('shows the project list failure', async () => {
  const view = await mount(panel, { host: snapshotHost(projectListFailedSnapshot()) })
  assert.ok(view.find({ text: '读取项目列表失败：host unavailable' }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('shows a failed repository inline while other sections render', async () => {
  const view = await mount(panel, { host: snapshotHost(repoFailedSnapshot()) })
  assert.ok(view.find({ text: '刷新失败：gh 请求超时' }))
  assert.ok(view.find({ label: '#7 修复问候语输出' }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('refreshes through the refresh button', async () => {
  const refreshed: unknown[] = []
  const next = { ...normalSnapshot(), refreshing: true, totals: { projects: 2, actions: 0, running: 3 } }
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
  assert.ok(view.find({ text: '2 个项目 · 1 件待处理 · 3 个 Flow 运行中' }))

  await view.press({ role: 'button', text: '刷新' })
  assert.deepEqual(refreshed, ['flow.refresh'])
  assert.ok(view.find({ text: '2 个项目 · 0 件待处理 · 3 个 Flow 运行中' }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})
