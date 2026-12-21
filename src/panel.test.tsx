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
  assert.ok(view.find({ label: '#8 增加导出按钮' }))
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
