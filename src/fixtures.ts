import type { FlowPanelSnapshot, ProjectSection, StatusModel } from './protocol'
import { PLUGIN_VERSION } from './version'

function statusModelFixture(overrides?: Partial<StatusModel>): StatusModel {
  return {
    actions: [],
    running: [],
    unclaimed: { items: [], more: 0, mergeFirst: [], error: null },
    waiting: { items: [], more: 0, error: null },
    completed: [],
    cooldown: null,
    cache: null,
    throttle: null,
    ...overrides
  }
}

const REFRESHED_AT = 1_766_000_000_000
export const GITHUB_DATA_GENERATED_AT = REFRESHED_AT - 2 * 60_000
export const GITHUB_COOLDOWN_UNTIL = REFRESHED_AT + 10 * 60_000
export const GITHUB_THROTTLE_RESET_AT = REFRESHED_AT + 30 * 60_000
export const KNOWN_WORKFLOW_VERSION = 'orca-workflow v1.3.0-12-g298a749 (298a749)'
export const WSL_WORKFLOW_VERSION = 'orca-workflow v1.3.0-15-gabcdef1 (abcdef1)'

function versions(known: boolean): FlowPanelSnapshot['versions'] {
  return {
    plugin: PLUGIN_VERSION,
    workflow: known ? KNOWN_WORKFLOW_VERSION : null
  }
}

export function normalSnapshot(): FlowPanelSnapshot {
  const alphaModel = statusModelFixture({
    running: [
      {
        flowId: 7,
        title: '修复问候语输出',
        kind: 'fix',
        stage: 'implement',
        stageStartedAt: REFRESHED_AT - 5 * 60_000,
        tickets: { completed: 4, total: 14 },
        coordinator: 'online',
        hasAction: false
      },
      {
        flowId: 8,
        title: '增加导出按钮',
        kind: 'feature',
        stage: 'design',
        stageStartedAt: null,
        tickets: { completed: 0, total: 0 },
        coordinator: 'design',
        hasAction: true
      },
      {
        flowId: 15,
        title:
          '面板显示改进：每个 Flow 的信息文字不能换行，需要把面板左右拉伸到最大才能看全文字；各 Flow 之间以及与待关注条目之间缺少明显分隔，内容容易混着看',
        kind: 'feature',
        stage: 'review',
        stageStartedAt: REFRESHED_AT - 47 * 60_000,
        tickets: { completed: 2, total: 5 },
        coordinator: 'online',
        hasAction: false
      }
    ],
    actions: [
      {
        flowId: 12,
        tier: 2,
        status: 'pr_closed',
        text: '#12 PR 已关闭未合并 → /flow resume 12',
        label: '#12 PR 已关闭未合并',
        action: '/flow resume 12',
        command: '/flow resume 12',
        link: null,
        index: 1,
        progress: 'stage:pr 票 5/5',
        active: false,
        hint: null
      },
      {
        flowId: 8,
        tier: 3,
        status: 'pending_gate',
        text: '#8 增加导出按钮 → 到 Coordinator 标签页回答（/flow switch term_8）',
        label: '#8 增加导出按钮',
        action: '到 Coordinator 标签页回答（/flow switch term_8）',
        command: '/flow switch term_8',
        link: 'https://github.com/allanpk716/alpha-repo/issues/8',
        index: 2,
        progress: 'stage:design 票 0/0',
        active: true,
        hint: null
      },
      {
        flowId: 131,
        tier: 4,
        status: 'pr_ready',
        text: '#131 PR 待合并 → /flow merge 131',
        label: '#131 PR 待合并',
        action: '/flow merge 131',
        command: '/flow merge 131',
        link: null,
        index: 6,
        progress: 'stage:pr 票 1/1',
        active: false,
        hint: null
      }
    ],
    unclaimed: {
      items: [
        {
          number: 9,
          title: '支持 IPv6 出口',
          triage: false,
          text: '#9 支持 IPv6 出口 → /flow #9',
          label: '#9 支持 IPv6 出口',
          action: '/flow #9',
          command: '/flow #9',
          index: 3
        },
        {
          number: 11,
          title: '重试构建失败',
          triage: true,
          text: '#11 重试构建失败（待分诊） → /flow #11',
          label: '#11 重试构建失败（待分诊）',
          action: '/flow #11',
          command: '/flow #11',
          index: 4
        },
        {
          number: 10,
          title: '清理废弃接口',
          triage: false,
          text: '#10 清理废弃接口 → /flow #10',
          label: '#10 清理废弃接口',
          action: '/flow #10',
          command: '/flow #10',
          index: 5
        }
      ],
      more: 2,
      mergeFirst: [],
      error: null
    }
  })
  const proxyModel = statusModelFixture({
    running: [
      {
        flowId: 31,
        title: '连接池偶发泄漏',
        kind: 'fix',
        stage: 'diagnose',
        stageStartedAt: null,
        tickets: { completed: 2, total: 5 },
        coordinator: 'interrupted',
        hasAction: false
      }
    ],
    waiting: {
      items: [
        {
          number: 33,
          title: '支持 IPv6 出口',
          triage: false,
          waitingOn: [31]
        },
        {
          number: 34,
          title: '转发规则导入导出',
          triage: true,
          waitingOn: [31, 32]
        },
        {
          number: 35,
          title: '重放失败请求',
          triage: false,
          waitingOn: [32]
        }
      ],
      more: 2,
      error: null
    }
  })
  const alpha: ProjectSection = {
    projectId: 'p-alpha',
    name: 'alpha-repo',
    path: '/repos/alpha-repo',
    hostLabel: null,
    distro: null,
    mainWorkspaceId: 'ws-alpha-main',
    flowWorkspaces: { '7': 'ws-alpha-flow-7', '8': 'ws-alpha-flow-8', '15': 'ws-alpha-flow-15' },
    activeCount: 5,
    error: null,
    model: alphaModel,
    dataGeneratedAt: null
  }
  const proxy: ProjectSection = {
    projectId: 'p-proxy',
    name: 'proxy-hub',
    path: '/repos/proxy-hub',
    hostLabel: null,
    distro: null,
    mainWorkspaceId: 'ws-proxy-main',
    flowWorkspaces: {},
    activeCount: 1,
    error: null,
    model: proxyModel,
    dataGeneratedAt: null
  }
  return {
    refreshedAt: REFRESHED_AT,
    refreshing: false,
    error: null,
    flowctlPath: '/Users/demo/.claude/skills/flow/flowctl.mjs',
    totals: { projects: 2, actions: 3, running: 4 },
    github: { cooldownUntil: null, throttle: null },
    versions: versions(true),
    wslWorkflows: [],
    hostErrors: [],
    projects: [alpha, proxy]
  }
}

export function emptySnapshot(): FlowPanelSnapshot {
  return {
    refreshedAt: REFRESHED_AT,
    refreshing: false,
    error: null,
    flowctlPath: '/Users/demo/.claude/skills/flow/flowctl.mjs',
    totals: { projects: 0, actions: 0, running: 0 },
    github: { cooldownUntil: null, throttle: null },
    versions: versions(true),
    wslWorkflows: [],
    hostErrors: [],
    projects: []
  }
}

export function flowctlMissingSnapshot(): FlowPanelSnapshot {
  return {
    refreshedAt: null,
    refreshing: false,
    error: { kind: 'flowctl_missing', message: '无法读取 /Users/demo/.claude/skills/flow/flowctl.mjs' },
    flowctlPath: '~/.claude/skills/flow/flowctl.mjs',
    totals: { projects: 0, actions: 0, running: 0 },
    github: { cooldownUntil: null, throttle: null },
    versions: versions(false),
    wslWorkflows: [],
    hostErrors: [],
    projects: []
  }
}

export function repoFailedSnapshot(): FlowPanelSnapshot {
  const base = normalSnapshot()
  const failed: ProjectSection = {
    projectId: 'p-proxy',
    name: 'proxy-hub',
    path: '/repos/proxy-hub',
    hostLabel: null,
    distro: null,
    mainWorkspaceId: null,
    flowWorkspaces: {},
    activeCount: 0,
    error: 'gh 请求超时',
    model: null,
    dataGeneratedAt: null
  }
  return {
    ...base,
    totals: { projects: 2, actions: 3, running: 3 },
    github: { cooldownUntil: null, throttle: null },
    projects: [base.projects[0] as ProjectSection, failed]
  }
}

export function githubCooldownSnapshot(): FlowPanelSnapshot {
  const snapshot = normalSnapshot()
  const alpha = snapshot.projects[0]
  if (alpha?.model == null) throw new Error('missing alpha model')
  alpha.model.cooldown = { until: GITHUB_COOLDOWN_UNTIL }
  alpha.model.cache = { generatedAt: GITHUB_DATA_GENERATED_AT }
  alpha.model.throttle = null
  alpha.dataGeneratedAt = GITHUB_DATA_GENERATED_AT
  return {
    ...snapshot,
    github: {
      cooldownUntil: GITHUB_COOLDOWN_UNTIL,
      throttle: null
    }
  }
}

export function githubThrottleSnapshot(): FlowPanelSnapshot {
  const snapshot = normalSnapshot()
  return {
    ...snapshot,
    github: {
      cooldownUntil: null,
      throttle: {
        intervalMs: 180_000,
        bucket: 'core',
        percent: 12,
        resetAt: GITHUB_THROTTLE_RESET_AT
      }
    }
  }
}

export function projectListFailedSnapshot(): FlowPanelSnapshot {
  return {
    refreshedAt: REFRESHED_AT,
    refreshing: false,
    error: { kind: 'project_list_failed', message: 'host unavailable' },
    flowctlPath: '/Users/demo/.claude/skills/flow/flowctl.mjs',
    totals: { projects: 0, actions: 0, running: 0 },
    github: { cooldownUntil: null, throttle: null },
    versions: versions(true),
    wslWorkflows: [],
    hostErrors: [],
    projects: []
  }
}

export function wslSnapshot(): FlowPanelSnapshot {
  const base = normalSnapshot()
  const wslModel = statusModelFixture({
    running: [
      {
        flowId: 11,
        title: '修正 WSL 示例仓库构建',
        kind: 'fix',
        stage: 'review',
        stageStartedAt: REFRESHED_AT - 3 * 60_000,
        tickets: { completed: 2, total: 3 },
        coordinator: 'online',
        hasAction: false
      }
    ]
  })
  const wsl: ProjectSection = {
    projectId: 'wsl:ubuntu-24.04|repo-wsl29',
    name: 'flow-toy-wsl29',
    path: '/home/allan716/flow-toy-wsl29',
    hostLabel: 'Ubuntu-24.04 (WSL)',
    distro: 'Ubuntu-24.04',
    mainWorkspaceId: 'ws-wsl29-main',
    flowWorkspaces: { '11': 'ws-wsl29-flow-11' },
    activeCount: 1,
    error: null,
    model: wslModel,
    dataGeneratedAt: null
  }
  return {
    ...base,
    totals: { projects: 3, actions: 3, running: 5 },
    wslWorkflows: [
      {
        hostId: 'wsl:ubuntu-24.04',
        hostLabel: 'Ubuntu-24.04 (WSL)',
        workflow: WSL_WORKFLOW_VERSION
      }
    ],
    hostErrors: [
      {
        hostId: 'wsl:ubuntu-24.04-2',
        hostLabel: 'Ubuntu-24.04-2 (WSL)',
        message: '未连接：在 Orca 里连接该 WSL host 后自动恢复'
      }
    ],
    projects: [base.projects[0] as ProjectSection, wsl, base.projects[1] as ProjectSection]
  }
}
