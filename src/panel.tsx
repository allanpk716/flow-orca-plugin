import {
  atom,
  Badge,
  Box,
  Button,
  Callout,
  Card,
  Code,
  EmptyState,
  IconButton,
  List,
  ListItem,
  plugin,
  read,
  RelativeTime,
  Row,
  set,
  shell,
  Separator,
  Spinner,
  Stack,
  Text,
  type OrcaNode,
  type PanelContext
} from 'orca'
import './protocol'
import type {
  FlowPanelSnapshot,
  ProjectSection,
  RunningFlow,
  StatusAction,
  UpgradeResultView,
  UpgradeTarget,
  UpgradeTargetId,
  UnclaimedItem,
  WaitingItem
} from './protocol'

type SnapshotFilter = 'all' | 'actions' | 'running'

const snapshot = atom<FlowPanelSnapshot | null>(null)
const filter = atom<SnapshotFilter>('all')
const upgradeSectionOpen = atom(false)
/** Which upgrade row currently shows its inline confirm area. */
const upgradeConfirmTarget = atom<{ targetId: UpgradeTargetId; force: boolean } | null>(null)
/** The worker's latest rejection of a confirmed upgrade, shown in that row. */
const upgradeRejection = atom<{ targetId: UpgradeTargetId; reason: string } | null>(null)

interface StageInfo {
  key: string
  label: string
}

const FEATURE_STAGES: StageInfo[] = [
  { key: 'design', label: '设计' },
  { key: 'implement', label: '实现' },
  { key: 'review', label: '审查' },
  { key: 'pr', label: 'PR' }
]

const FIX_STAGES: StageInfo[] = [
  { key: 'diagnose', label: '诊断' },
  { key: 'implement', label: '实现' },
  { key: 'review', label: '审查' },
  { key: 'pr', label: 'PR' }
]

const COORDINATOR_LABELS: Record<RunningFlow['coordinator'], { label: string; tone: 'success' | 'danger' | 'accent' }> = {
  online: { label: '在线', tone: 'success' },
  interrupted: { label: '已中断', tone: 'danger' },
  design: { label: '讨论中', tone: 'accent' }
}

const FILTERS: { key: SnapshotFilter; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'actions', label: '待处理' },
  { key: 'running', label: '运行中' }
]

function sectionHasActions(section: ProjectSection): boolean {
  return (section.model?.actions ?? []).length > 0
}

function sectionHasRunning(section: ProjectSection): boolean {
  return (section.model?.running ?? []).length > 0
}

function visibleSections(
  sections: readonly ProjectSection[],
  currentFilter: SnapshotFilter
): ProjectSection[] {
  if (currentFilter === 'all') return [...sections]
  return sections.filter(
    currentFilter === 'actions' ? sectionHasActions : sectionHasRunning
  )
}

function stagesOf(kind: string | null): StageInfo[] {
  return kind === 'fix' ? FIX_STAGES : FEATURE_STAGES
}

function summaryText(current: FlowPanelSnapshot): string {
  const { projects, actions, running } = current.totals
  return `${projects} 个项目 · ${actions} 件待处理 · ${running} 个 Flow 运行中`
}

function clockText(at: number): string {
  return new Date(at).toLocaleTimeString('sv-SE', {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit'
  })
}

function throttleIntervalText(intervalMs: number): string {
  const seconds = Math.ceil(intervalMs / 1000)
  if (!Number.isFinite(seconds) || seconds < 1) return '?'
  return seconds < 60 ? `${seconds} 秒` : `${Math.ceil(seconds / 60)} 分钟`
}

function filterCount(current: FlowPanelSnapshot, key: SnapshotFilter): number | null {
  return key === 'all' ? null : current.totals[key]
}

function ticketProgress(flow: RunningFlow): string | null {
  if (flow.tickets.total <= 0) return null
  const completed = Math.max(0, Math.min(flow.tickets.completed, flow.tickets.total))
  return `${'■'.repeat(completed)}${'□'.repeat(flow.tickets.total - completed)} ${completed}/${flow.tickets.total}`
}

async function openProject(section: ProjectSection): Promise<void> {
  await plugin.request('flow.open', { projectId: section.projectId })
}

async function openFlow(section: ProjectSection, flow: RunningFlow): Promise<void> {
  await plugin.request('flow.open', { projectId: section.projectId, flowId: flow.flowId })
}

async function refresh(): Promise<void> {
  const next = await plugin.request('flow.refresh')
  set(snapshot, next)
}

async function checkUpdates(): Promise<void> {
  const next = await plugin.request('flow.checkUpdates')
  set(snapshot, next)
}

async function requestUpgrade(target: UpgradeTarget, force: boolean): Promise<void> {
  set(upgradeRejection, null)
  const response = await plugin.request('flow.upgrade', {
    targetId: target.id,
    ...(force ? { force: true } : {})
  })
  if (response.accepted) {
    set(upgradeConfirmTarget, null)
    return
  }
  // A refusal means no job started; keep the confirm area and show why nothing is running.
  set(upgradeRejection, {
    targetId: target.id,
    reason: response.reason ?? '升级请求被拒绝'
  })
}

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(
    plugin.on('flow.changed', ({ snapshot: next }) => {
      set(snapshot, next)
    })
  )
  void plugin.request('flow.getState').then((next) => set(snapshot, next))
}

function SummaryBar({ current }: { current: FlowPanelSnapshot }) {
  const activeFilter = read(filter)
  return (
    <Card>
      <Stack gap="xs">
        <Row justify="between" align="center" gap="sm" wrap>
          <Text size="sm">{summaryText(current)}</Text>
          <Row gap="xs" align="center">
            {current.refreshedAt !== null ? (
              <Text muted size="xs">
                <RelativeTime at={current.refreshedAt} /> 刷新
              </Text>
            ) : null}
            <Button
              key="flow-refresh"
              size="sm"
              variant="ghost"
              icon="refresh"
              disabled={current.refreshing}
              onPress={() => void refresh()}
            >
              刷新
            </Button>
          </Row>
        </Row>
        <Row gap="xs" align="center" wrap>
          {FILTERS.map((candidate) => {
            const count = filterCount(current, candidate.key)
            return (
              <Button
                key={`flow-filter-${candidate.key}`}
                size="sm"
                variant={candidate.key === activeFilter ? 'solid' : 'ghost'}
                tone={candidate.key === 'actions' ? 'warning' : 'accent'}
                onPress={() => set(filter, candidate.key)}
              >
                {count === null ? candidate.label : `${candidate.label} ${count}`}
              </Button>
            )
          })}
        </Row>
      </Stack>
    </Card>
  )
}

function GithubStatusNotice({ current }: { current: FlowPanelSnapshot }) {
  const github = current.github
  if (github?.cooldownUntil != null) {
    return (
      <Callout tone="warning" icon="warning">
        {`GitHub 限流冷却中，${clockText(github.cooldownUntil)} 恢复`}
      </Callout>
    )
  }
  const throttle = github?.throttle
  if (throttle == null) return null
  return (
    <Callout tone="neutral">
      {`GitHub 额度偏低（剩 ${Math.floor(throttle.percent)}%，${clockText(
        throttle.resetAt
      )} 重置），刷新放慢到每 ${throttleIntervalText(throttle.intervalMs)}`}
    </Callout>
  )
}

function StageProgress({ flow }: { flow: RunningFlow }) {
  const stages = stagesOf(flow.kind)
  const currentIndex =
    flow.stage === null ? -1 : stages.findIndex((stage) => stage.key === flow.stage)
  const nodes: OrcaNode[] = []
  stages.forEach((stage, index) => {
    const done = index < currentIndex
    const current = index === currentIndex
    if (index > 0) {
      nodes.push(
        <Text key={`stage-arrow-${flow.flowId}-${stage.key}`} muted size="xs">
          →
        </Text>
      )
    }
    if (current) {
      nodes.push(
        <Badge key={`stage-${flow.flowId}-${stage.key}`} tone="accent">
          {`● ${stage.label}`}
        </Badge>
      )
      return
    }
    nodes.push(
      <Text
        key={`stage-${flow.flowId}-${stage.key}`}
        tone={done ? 'success' : 'neutral'}
        muted={!done}
        size="xs"
      >
        {done ? `✓ ${stage.label}` : stage.label}
      </Text>
    )
  })
  return (
    <Row gap="xs" align="center" wrap>
      {nodes}
    </Row>
  )
}

function CoordinatorBadge({ flow }: { flow: RunningFlow }) {
  const info = COORDINATOR_LABELS[flow.coordinator]
  return <Badge tone={info.tone}>{info.label}</Badge>
}

function actionIcon(tier: number): { text: string; tone: 'danger' | 'warning'; muted: boolean } {
  if (tier <= 2) return { text: '⚠', tone: 'danger', muted: false }
  if (tier <= 4) return { text: 'ⓘ', tone: 'warning', muted: false }
  return { text: 'ⓘ', tone: 'warning', muted: true }
}

/**
 * flowctl's action text: the command alone (`/flow resume N`) or a prompt ending with
 * `（command）`. The command already renders beside the copy button, so drop it here.
 */
function actionBodyText(action: StatusAction): string | null {
  const text = action.action
  const command = action.command
  if (text === null) return null
  if (command === null) return text
  if (text === command) return null
  const withCommand = `（${command}）`
  if (text.endsWith(withCommand)) {
    const prompt = text.slice(0, -withCommand.length)
    return prompt === '' ? null : prompt
  }
  return text
}

async function copyCommand(text: string): Promise<void> {
  await plugin.request('flow.copy', { text })
}

async function openExternal(url: string): Promise<void> {
  await shell.openExternal(url)
}

function FlowCard({
  section,
  flow,
  compact
}: {
  section: ProjectSection
  flow: RunningFlow
  compact: boolean
}) {
  const stages = stagesOf(flow.kind)
  const currentStage =
    flow.stage === null ? null : stages.find((stage) => stage.key === flow.stage) ?? null
  const tickets = ticketProgress(flow)
  const canOpen =
    section.flowWorkspaces[String(flow.flowId)] !== undefined || section.mainWorkspaceId !== null
  return (
    <ListItem
      disabled={!canOpen}
      onPress={() => void openFlow(section, flow)}
    >
      <Stack gap="xs">
        <Row gap="xs" align="center" wrap>
          <Text weight="semibold">{`#${flow.flowId} ${flow.title}`}</Text>
          {flow.kind === 'feature' || flow.kind === 'fix' ? (
            <Badge tone={flow.kind === 'fix' ? 'warning' : 'accent'}>{flow.kind}</Badge>
          ) : (
            <Text muted size="xs">
              未知类型
            </Text>
          )}
        </Row>
        {compact ? null : (
          <>
            <StageProgress flow={flow} />
            <Row gap="xs" align="center" wrap>
              <CoordinatorBadge flow={flow} />
              {currentStage !== null ? (
                <Text muted size="xs">
                  {flow.stageStartedAt !== null ? `${currentStage.label} · ` : currentStage.label}
                  {flow.stageStartedAt !== null ? (
                    <RelativeTime at={flow.stageStartedAt} />
                  ) : null}
                </Text>
              ) : null}
              {tickets !== null ? (
                <Text muted size="xs">
                  {tickets}
                </Text>
              ) : null}
            </Row>
          </>
        )}
      </Stack>
    </ListItem>
  )
}

/**
 * The group title already shows `#N`, so in-group action titles drop that prefix; orphan action
 * groups keep it because their Flow card is not there.
 */
function actionTitle(action: StatusAction, showFlowNumber: boolean): string {
  if (showFlowNumber) return action.label
  const prefix = `#${action.flowId} `
  return action.label.startsWith(prefix) ? action.label.slice(prefix.length) : action.label
}

function ActionRow({
  action,
  showFlowNumber
}: {
  action: StatusAction
  showFlowNumber: boolean
}) {
  const command = action.command
  const link = action.link
  const icon = actionIcon(action.tier)
  const body = actionBodyText(action)
  return (
    <Stack gap="xs">
      <Row gap="xs" align="center" wrap>
        <Text tone={icon.muted ? undefined : icon.tone} muted={icon.muted} size="xs">
          {icon.text}
        </Text>
        <Text weight="medium" size="sm">
          {actionTitle(action, showFlowNumber)}
        </Text>
      </Row>
      {body !== null ? (
        <Text muted size="xs">
          {body}
        </Text>
      ) : null}
      {command !== null || link !== null ? (
        <Row
          key={`action-controls-${action.flowId}-${action.index ?? 0}`}
          justify={command === null ? 'end' : 'between'}
          align="center"
          gap="xs"
          wrap
        >
          {command !== null ? <Code>{command}</Code> : null}
          <Row gap="xs" align="center">
            {command !== null ? (
              <Button
                key={`copy-action-${action.flowId}-${action.index ?? 0}`}
                size="xs"
                variant="ghost"
                onPress={() => void copyCommand(command)}
              >
                复制
              </Button>
            ) : null}
            {link !== null ? (
              <Button
                key={`link-${action.flowId}-${action.index ?? 0}`}
                size="xs"
                variant="ghost"
                onPress={() => void openExternal(link)}
              >
                打开链接 ↗
              </Button>
            ) : null}
          </Row>
        </Row>
      ) : null}
    </Stack>
  )
}

function ActionSubBlock({
  section,
  actions,
  showFlowNumber
}: {
  section: ProjectSection
  actions: readonly StatusAction[]
  showFlowNumber: boolean
}) {
  return (
    <Box background="muted" radius="sm" padding="sm" direction="column" gap="xs">
      {actions.map((action, index) => (
        <ActionRow
          key={`action-${section.projectId}-${action.flowId}-${action.index ?? index}`}
          action={action}
          showFlowNumber={showFlowNumber}
        />
      ))}
    </Box>
  )
}

function FlowGroup({
  section,
  flow,
  actions,
  showActions,
  compact
}: {
  section: ProjectSection
  flow: RunningFlow
  actions: readonly StatusAction[]
  showActions: boolean
  compact: boolean
}) {
  return (
    <Box border radius="md" padding="sm" direction="column" gap="sm">
      <List label={`Flow #${flow.flowId} ${flow.title}`}>
        <FlowCard
          key={`flow-card-${section.projectId}-${flow.flowId}`}
          section={section}
          flow={flow}
          compact={compact}
        />
      </List>
      {showActions && actions.length > 0 ? (
        <ActionSubBlock
          key={`flow-group-${section.projectId}-${flow.flowId}-actions`}
          section={section}
          actions={actions}
          showFlowNumber={false}
        />
      ) : null}
    </Box>
  )
}

function OrphanActionGroup({
  section,
  flowId,
  actions
}: {
  section: ProjectSection
  flowId: number
  actions: readonly StatusAction[]
}) {
  return (
    <Box border radius="md" padding="sm">
      <ActionSubBlock
        key={`orphan-actions-${section.projectId}-${flowId}-actions`}
        section={section}
        actions={actions}
        showFlowNumber
      />
    </Box>
  )
}

const MINOR_ROWS = 3

function waitingRowText(item: WaitingItem): string {
  const waitingOn = item.waitingOn.map((number) => `#${number}`).join('、')
  const title = item.triage ? `${item.title}（待分诊）` : item.title
  return `#${item.number} ${title} · 等 ${waitingOn} 合并`
}

function UnclaimedRow({ section, item }: { section: ProjectSection; item: UnclaimedItem }) {
  const command = item.command
  return (
    <Row gap="xs" align="center" wrap>
      <Text muted size="xs">
        {item.text}
      </Text>
      {command !== null ? (
        <Button
          key={`copy-unclaimed-${section.projectId}-${item.number}`}
          size="xs"
          variant="ghost"
          onPress={() => void copyCommand(command)}
        >
          复制
        </Button>
      ) : null}
    </Row>
  )
}

function MinorBlock({ section }: { section: ProjectSection }) {
  const model = section.model
  if (model === null) return null
  const unclaimed = model.unclaimed.items.slice(0, MINOR_ROWS)
  const unclaimedMore = model.unclaimed.items.length - unclaimed.length + model.unclaimed.more
  const waiting = model.waiting.items.slice(0, MINOR_ROWS)
  const waitingMore = model.waiting.items.length - waiting.length + model.waiting.more
  const showMergeFirst =
    model.unclaimed.mergeFirst.length > 0 &&
    (model.unclaimed.items.length > 0 || model.unclaimed.error !== null)
  const hasContent =
    showMergeFirst ||
    model.unclaimed.error !== null ||
    unclaimed.length > 0 ||
    unclaimedMore > 0 ||
    model.waiting.error !== null ||
    waiting.length > 0 ||
    waitingMore > 0
  if (!hasContent) return null
  return (
    <Box background="muted" radius="sm" padding="sm" direction="column" gap="xs">
      <Text muted size="xs" weight="semibold">
        未接手 · 等待中
      </Text>
      {showMergeFirst ? (
        <Row key={`merge-first-${section.projectId}`} gap="xs" align="center" wrap>
          <Text tone="warning" size="xs">
            ⚠
          </Text>
          <Text size="xs">
            {`先 /flow merge ${model.unclaimed.mergeFirst.join('、')} 再开新 Flow`}
          </Text>
        </Row>
      ) : null}
      {model.unclaimed.error !== null ? (
        <Text key={`unclaimed-error-${section.projectId}`} muted size="xs">
          {`未接手查询失败：${model.unclaimed.error}`}
        </Text>
      ) : null}
      {unclaimed.map((item) => (
        <UnclaimedRow
          key={`unclaimed-${section.projectId}-${item.number}`}
          section={section}
          item={item}
        />
      ))}
      {unclaimedMore > 0 ? (
        <Text key={`unclaimed-more-${section.projectId}`} muted size="xs">
          {`另有 ${unclaimedMore} 个未接手`}
        </Text>
      ) : null}
      {model.waiting.error !== null ? (
        <Text key={`waiting-error-${section.projectId}`} muted size="xs">
          {`等待中查询失败：${model.waiting.error}`}
        </Text>
      ) : null}
      {waiting.map((item) => (
        <Text key={`waiting-${section.projectId}-${item.number}`} muted size="xs">
          {waitingRowText(item)}
        </Text>
      ))}
      {waitingMore > 0 ? (
        <Text key={`waiting-more-${section.projectId}`} muted size="xs">
          {`另有 ${waitingMore} 个等待中`}
        </Text>
      ) : null}
    </Box>
  )
}

function ProjectSectionView({ section }: { section: ProjectSection }) {
  const currentFilter = read(filter)
  const running = section.model?.running ?? []
  const actions = currentFilter === 'running' ? [] : section.model?.actions ?? []
  const runningIds = new Set(running.map((flow) => flow.flowId))
  const groupedActions = new Map<number, StatusAction[]>()
  const orphanActions = new Map<number, StatusAction[]>()
  for (const action of actions) {
    const bucket = runningIds.has(action.flowId) ? groupedActions : orphanActions
    const existing = bucket.get(action.flowId)
    if (existing === undefined) {
      bucket.set(action.flowId, [action])
    } else {
      existing.push(action)
    }
  }
  const flows =
    currentFilter === 'actions'
      ? running.filter((flow) => (groupedActions.get(flow.flowId)?.length ?? 0) > 0)
      : running
  const compact = currentFilter === 'actions'
  const showSubBlocks = currentFilter !== 'running'
  const hasGroups = flows.length > 0 || orphanActions.size > 0
  return (
    <Stack gap="sm">
      <Row
        key={`section-header-${section.projectId}`}
        justify="between"
        align="center"
        gap="xs"
      >
        <Row
          key={`section-header-text-${section.projectId}`}
          gap="xs"
          align="center"
          wrap
        >
          <Text weight="semibold">{section.name}</Text>
          {section.hostLabel !== null ? (
            <Badge key={`host-${section.projectId}`} tone="neutral">
              {section.hostLabel}
            </Badge>
          ) : null}
          <Text muted size="xs">{`${section.activeCount} 活跃`}</Text>
          {section.dataGeneratedAt != null ? (
            <Text muted size="xs">
              {`数据生成于 ${clockText(section.dataGeneratedAt)}`}
            </Text>
          ) : null}
        </Row>
        <IconButton
          key={`open-project-${section.projectId}`}
          icon="open-external"
          label={`打开 ${section.name}`}
          variant="ghost"
          disabled={section.mainWorkspaceId === null}
          onPress={() => void openProject(section)}
        />
      </Row>
      {section.error !== null ? (
        <Callout tone="warning" icon="warning">
          {`刷新失败：${section.error}`}
        </Callout>
      ) : null}
      {hasGroups ? (
        <Stack gap="sm">
          {[
            ...flows.map((flow) => (
              <FlowGroup
                key={`flow-group-${section.projectId}-${flow.flowId}`}
                section={section}
                flow={flow}
                actions={groupedActions.get(flow.flowId) ?? []}
                showActions={showSubBlocks}
                compact={compact}
              />
            )),
            ...[...orphanActions.entries()].map(([flowId, orphan]) => (
              <OrphanActionGroup
                key={`orphan-actions-${section.projectId}-${flowId}`}
                section={section}
                flowId={flowId}
                actions={orphan}
              />
            ))
          ]}
        </Stack>
      ) : null}
      {currentFilter === 'all' ? (
        <MinorBlock key={`minor-${section.projectId}`} section={section} />
      ) : null}
    </Stack>
  )
}

function ProjectSections({ current }: { current: FlowPanelSnapshot }) {
  const currentFilter = read(filter)
  const sections = visibleSections(current.projects, currentFilter)
  if (sections.length === 0) {
    return (
      <EmptyState
        icon="activity"
        title={currentFilter === 'actions' ? '没有需要你处理的事项' : '没有进行中的 Flow'}
      />
    )
  }
  return sections.flatMap((section, index) => {
    const view = <ProjectSectionView key={`section-${section.projectId}`} section={section} />
    if (index === 0) return [view]
    return [
      <Separator key={`section-separator-${section.projectId}`} />,
      view
    ]
  })
}

function HostErrorNotices({ current }: { current: FlowPanelSnapshot }) {
  if (current.hostErrors.length === 0) return null
  return (
    <Stack gap="sm">
      {current.hostErrors.map((hostError) => (
        <Callout
          key={`host-error-${hostError.hostId}`}
          tone="warning"
          icon="warning"
        >
          {`${hostError.hostLabel} ${hostError.message}`}
        </Callout>
      ))}
    </Stack>
  )
}

function FlowctlMissingPanel({ current }: { current: FlowPanelSnapshot }) {
  const path = current.flowctlPath ?? '~/.claude/skills/flow/flowctl.mjs'
  return (
    <Stack gap="md">
      <Callout tone="danger" icon="error">
        <Stack gap="xs">
          <Text weight="semibold">{`未找到 orca-workflow（flowctl.mjs）：${path}`}</Text>
          {current.error?.message !== undefined && current.error.message !== '' ? (
            <Text muted size="xs">
              {current.error.message}
            </Text>
          ) : null}
          <Text muted size="xs">
            在插件设置里填写 flowctlPath，或安装 orca-workflow 后再刷新。
          </Text>
        </Stack>
      </Callout>
      <Row justify="end">
        <Button
          key="flow-refresh"
          variant="ghost"
          icon="refresh"
          disabled={current.refreshing}
          onPress={() => void refresh()}
        >
          刷新
        </Button>
      </Row>
      <HostErrorNotices current={current} />
      <UpgradeSection current={current} />
    </Stack>
  )
}

function versionText(value: string | null): string {
  return value ?? '未知'
}

function newerVersionsText(target: UpgradeTarget): string {
  return target.newer.length > 0 ? target.newer.join('、') : '无'
}

function isUpToDate(target: UpgradeTarget): boolean {
  return (
    !target.upgradable &&
    target.note === null &&
    target.error === null &&
    target.current !== null &&
    target.latest !== null
  )
}

function upgradeConfirmNote(kind: UpgradeTarget['kind'], force: boolean): string {
  if (kind === 'plugin') return '升级后面板会自动重载'
  return force
    ? '正在运行的 Flow 会在中途换用新版本的 flowctl，可能出错；请先确认这些 Flow 可以承受'
    : '升级后需重开 agent 会话才生效；本机有 Flow 在跑时会先被拒绝，之后可以选择强制升级'
}

function UpgradeResultBlock({
  target,
  job
}: {
  target: UpgradeTarget
  job: FlowPanelSnapshot['upgradeJob']
}) {
  const result = target.result
  if (result === null) return null
  if (result.status === 'upgraded') {
    const text =
      target.kind === 'workflow'
        ? `orca-workflow 已从 ${versionText(result.from)} 升到 ${versionText(result.to)}；重开 agent 会话后生效`
        : `面板插件已从 ${versionText(result.from)} 升到 ${versionText(result.to)}`
    return (
      <Callout key={`upgrade-result-${target.id}`} tone="success" icon="check">
        {text}
      </Callout>
    )
  }
  if (result.status === 'up-to-date') {
    return (
      <Callout key={`upgrade-result-${target.id}`} tone="neutral">
        {`${target.label} 已是 ${versionText(result.to)}，无需升级`}
      </Callout>
    )
  }
  if (result.status === 'refused') {
    const forceable = result.forceable === true
    return (
      <Callout key={`upgrade-result-${target.id}`} tone="warning" icon="warning">
        <Stack gap="xs">
          <Text>{result.reason ?? ''}</Text>
          {forceable && target.upgradable ? (
            <Row key={`upgrade-force-row-${target.id}`} gap="xs" align="center">
              <Button
                key={`upgrade-force-${target.id}`}
                size="xs"
                variant="solid"
                disabled={job !== null}
                onPress={() => {
                  set(upgradeConfirmTarget, { targetId: target.id, force: true })
                  set(upgradeRejection, null)
                }}
              >
                强制升级
              </Button>
            </Row>
          ) : null}
        </Stack>
      </Callout>
    )
  }
  if (result.status === 'failed') {
    return (
      <Callout key={`upgrade-result-${target.id}`} tone="danger" icon="error">
        <Stack gap="xs">
          <Text>{`升级失败：${result.reason ?? ''}`}</Text>
          {result.rollback !== null ? (
            <Row key={`upgrade-rollback-${target.id}`} gap="xs" align="center" wrap>
              <Text muted size="xs">{`退回：${result.rollback}`}</Text>
              <Button
                key={`upgrade-rollback-copy-${target.id}`}
                size="xs"
                variant="ghost"
                onPress={() => void copyCommand(result.rollback ?? '')}
              >
                复制
              </Button>
            </Row>
          ) : null}
        </Stack>
      </Callout>
    )
  }
  if (result.status === 'approval_required') {
    return (
      <Callout key={`upgrade-result-${target.id}`} tone="warning" icon="warning">
        <Stack gap="xs">
          <Text>新版本申请了新的权限，需要你在终端确认</Text>
          {result.approval?.access != null ? (
            <Text muted size="xs">
              {result.approval.access.join('、')}
            </Text>
          ) : null}
          {result.approval?.command != null ? (
            <Row key={`upgrade-approval-${target.id}`} gap="xs" align="center" wrap>
              <Code>{result.approval.command}</Code>
              <Button
                key={`upgrade-approval-copy-${target.id}`}
                size="xs"
                variant="ghost"
                onPress={() => void copyCommand(result.approval?.command ?? '')}
              >
                复制
              </Button>
            </Row>
          ) : null}
        </Stack>
      </Callout>
    )
  }
  return (
    <Callout key={`upgrade-result-${target.id}`} tone="warning" icon="warning">
      面板插件升级结果未知：10 分钟内版本没有变化，请在终端运行 orca plugin list 查看
    </Callout>
  )
}

function UpgradeTargetRow({ target, job }: { target: UpgradeTarget; job: FlowPanelSnapshot['upgradeJob'] }) {
  const manualCommand = target.manualCommand
  const confirmation = read(upgradeConfirmTarget)
  const confirming = confirmation?.targetId === target.id
  const confirmForce = confirmation?.force === true
  const upgrading = job !== null && job.targetId === target.id
  const rejection = read(upgradeRejection)
  // Manual-command rows render no button at all; only a running job disables the others.
  const upgradeDisabled = job !== null
  return (
    <Box background="muted" radius="sm" padding="sm" direction="column" gap="xs">
      <Row key={`upgrade-header-${target.id}`} justify="between" align="center" gap="xs" wrap>
        <Text weight="medium">{target.label}</Text>
        {upgrading ? (
          <Row key={`upgrade-progress-${target.id}`} gap="xs" align="center">
            <Spinner key={`upgrade-spinner-${target.id}`} label="正在升级" labelHidden />
            <Text key={`upgrade-progress-text-${target.id}`} size="xs">
              正在升级…
            </Text>
          </Row>
        ) : manualCommand !== null ? null : target.upgradable ? (
          <Button
            key={`upgrade-action-${target.id}`}
            size="sm"
            variant="ghost"
            disabled={upgradeDisabled}
            onPress={() => {
              set(upgradeConfirmTarget, { targetId: target.id, force: false })
              set(upgradeRejection, null)
            }}
          >
            升级
          </Button>
        ) : isUpToDate(target) ? (
          <Badge key={`upgrade-current-${target.id}`} tone="success">
            已是最新
          </Badge>
        ) : null}
      </Row>
      <Row key={`upgrade-versions-${target.id}`} gap="sm" align="center" wrap>
        <Text muted size="xs">{`当前：${versionText(target.current)}`}</Text>
        <Text muted size="xs">{`最新：${versionText(target.latest)}`}</Text>
        <Text muted size="xs">{`较新版本：${newerVersionsText(target)}`}</Text>
      </Row>
      {target.note !== null ? (
        <Text key={`upgrade-note-${target.id}`} muted size="xs">
          {target.note}
        </Text>
      ) : null}
      {target.error !== null ? (
        <Text key={`upgrade-error-${target.id}`} tone="danger" size="xs">
          {`查询失败：${target.error}`}
        </Text>
      ) : null}
      {manualCommand !== null ? (
        <Row
          key={`upgrade-manual-${target.id}`}
          justify="between"
          align="center"
          gap="xs"
          wrap
        >
          <Code>{target.manualCommand}</Code>
          <Button
            key={`upgrade-copy-${target.id}`}
            size="xs"
            variant="ghost"
            onPress={() => void copyCommand(manualCommand)}
          >
            复制
          </Button>
        </Row>
      ) : null}
      {confirming && !upgrading ? (
        <Box
          key={`upgrade-confirm-area-${target.id}`}
          background="card"
          border
          radius="sm"
          padding="sm"
          direction="column"
          gap="xs"
        >
          <Text key={`upgrade-confirm-text-${target.id}`} size="sm">
            {confirmForce
              ? `将强制把 ${target.label} 从 ${versionText(target.current)} 升到 ${versionText(target.latest)}`
              : `将 ${target.label} 从 ${versionText(target.current)} 升到 ${versionText(target.latest)}`}
          </Text>
          <Text key={`upgrade-confirm-note-${target.id}`} muted size="xs">
            {upgradeConfirmNote(target.kind, confirmForce)}
          </Text>
          <Row key={`upgrade-confirm-actions-${target.id}`} gap="xs" align="center">
            <Button
              key={`upgrade-confirm-${target.id}`}
              size="sm"
              variant="solid"
              onPress={() => void requestUpgrade(target, confirmForce)}
            >
              {confirmForce ? '确认强制升级' : '确认升级'}
            </Button>
            <Button
              key={`upgrade-cancel-${target.id}`}
              size="sm"
              variant="ghost"
              onPress={() => {
                set(upgradeConfirmTarget, null)
                set(upgradeRejection, null)
              }}
            >
              取消
            </Button>
          </Row>
          {rejection !== null && rejection.targetId === target.id ? (
            <Text key={`upgrade-rejection-${target.id}`} tone="danger" size="xs">
              {`无法升级：${rejection.reason}`}
            </Text>
          ) : null}
        </Box>
      ) : null}
      <UpgradeResultBlock target={target} job={job} />
    </Box>
  )
}

function UpgradeSection({ current }: { current: FlowPanelSnapshot }) {
  const open = read(upgradeSectionOpen)
  const checking = current.upgradeCheck.checking
  const checkedAt = current.upgradeCheck.checkedAt
  const job = current.upgradeJob
  const upgradableCount = current.upgrades.filter((target) => target.upgradable).length
  return (
    <Stack gap="xs">
      <Row key="upgrade-section-header" justify="between" align="center" gap="xs" wrap>
        <Row key="upgrade-section-title" gap="xs" align="center">
          <Button
            key="upgrade-section-toggle"
            variant="ghost"
            onPress={() => set(upgradeSectionOpen, !open)}
          >
            {`${open ? '▾' : '›'} 版本与升级`}
          </Button>
          {upgradableCount > 0 ? (
            <Badge key="upgrade-count" tone="warning">
              {`${upgradableCount} 个可升级`}
            </Badge>
          ) : null}
        </Row>
        <Row key="upgrade-section-tools" gap="xs" align="center">
          {checking ? <Spinner key="upgrade-checking" label="正在检查更新" labelHidden /> : null}
          <Button
            key="upgrade-check-updates"
            size="sm"
            variant="ghost"
            icon="refresh"
            disabled={checking}
            onPress={() => void checkUpdates()}
          >
            检查更新
          </Button>
          <Text key="upgrade-last-check" muted size="xs">
            {checkedAt === null ? (
              '尚未检查'
            ) : (
              <>
                上次检查：<RelativeTime at={checkedAt} />
              </>
            )}
          </Text>
        </Row>
      </Row>
      {open
        ? current.upgrades.map((target) => (
            <UpgradeTargetRow key={`upgrade-target-${target.id}`} target={target} job={job} />
          ))
        : null}
    </Stack>
  )
}

export default function Panel() {
  const current = read(snapshot)
  if (current === null) return <Spinner label="正在加载 Flow 进度" />
  if (current.error?.kind === 'flowctl_missing') return <FlowctlMissingPanel current={current} />
  return (
    <Stack gap="md">
      <SummaryBar current={current} />
      <GithubStatusNotice current={current} />
      <HostErrorNotices current={current} />
      {current.error?.kind === 'project_list_failed' ? (
        <Callout tone="warning" icon="warning">
          <Stack gap="xs">
            <Text>{`读取项目列表失败：${current.error.message}`}</Text>
            <Text muted size="xs">
              稍后会自动重试，也可以手动刷新。
            </Text>
          </Stack>
        </Callout>
      ) : null}
      {current.projects.length === 0 ? (
        <EmptyState icon="activity" title="没有进行中的 Flow" />
      ) : (
        <ProjectSections current={current} />
      )}
      <Separator />
      <UpgradeSection current={current} />
    </Stack>
  )
}
