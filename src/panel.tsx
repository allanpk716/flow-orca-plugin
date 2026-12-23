import {
  atom,
  Badge,
  Button,
  Callout,
  Card,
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
  Spinner,
  Stack,
  Text,
  type PanelContext
} from 'orca'
import './protocol'
import type {
  FlowPanelSnapshot,
  ProjectSection,
  RunningFlow,
  StatusAction,
  UnclaimedItem,
  WaitingItem
} from './protocol'

type SnapshotFilter = 'all' | 'actions' | 'running'

const snapshot = atom<FlowPanelSnapshot | null>(null)
const filter = atom<SnapshotFilter>('all')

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
        <Row justify="between" align="center" gap="sm">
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
        <Row gap="xs" align="center">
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
  return (
    <Row gap="sm" align="center" wrap>
      {stages.map((stage, index) => {
        const done = index < currentIndex
        const current = index === currentIndex
        const label = `${done ? '✓ ' : current ? '● ' : ''}${stage.label}`
        return (
          <Text
            key={`stage-${flow.flowId}-${stage.key}`}
            tone={done ? 'success' : current ? 'accent' : 'neutral'}
            muted={!done && !current}
            size="xs"
          >
            {label}
          </Text>
        )
      })}
    </Row>
  )
}

function CoordinatorBadge({ flow }: { flow: RunningFlow }) {
  const info = COORDINATOR_LABELS[flow.coordinator]
  return <Badge tone={info.tone}>{info.label}</Badge>
}

function actionTierTone(tier: number): 'danger' | 'warning' | 'neutral' {
  if (tier <= 2) return 'danger'
  if (tier <= 4) return 'warning'
  return 'neutral'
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

function FlowCard({ section, flow }: { section: ProjectSection; flow: RunningFlow }) {
  const stages = stagesOf(flow.kind)
  const currentStage =
    flow.stage === null ? null : stages.find((stage) => stage.key === flow.stage) ?? null
  const tickets = ticketProgress(flow)
  const canOpen =
    section.flowWorkspaces[String(flow.flowId)] !== undefined || section.mainWorkspaceId !== null
  return (
    <ListItem
      title={`#${flow.flowId} ${flow.title}`}
      disabled={!canOpen}
      onPress={() => void openFlow(section, flow)}
    >
      <Stack gap="xs">
        <Row justify="between" align="center">
          {flow.kind === 'feature' || flow.kind === 'fix' ? (
            <Badge tone={flow.kind === 'fix' ? 'warning' : 'accent'}>{flow.kind}</Badge>
          ) : (
            <Text muted size="xs">
              未知类型
            </Text>
          )}
          <CoordinatorBadge flow={flow} />
        </Row>
        <StageProgress flow={flow} />
        <Row justify="between" align="center" gap="sm">
          <Text muted size="xs">
            {currentStage !== null && flow.stageStartedAt === null ? currentStage.label : null}
            {currentStage !== null && flow.stageStartedAt !== null
              ? `${currentStage.label} · `
              : null}
            {currentStage !== null && flow.stageStartedAt !== null ? (
              <RelativeTime at={flow.stageStartedAt} />
            ) : null}
          </Text>
          {tickets !== null ? (
            <Text muted size="xs">
              {tickets}
            </Text>
          ) : null}
        </Row>
      </Stack>
    </ListItem>
  )
}

function ActionRow({ action }: { action: StatusAction }) {
  const command = action.command
  const link = action.link
  const tone = actionTierTone(action.tier)
  const body = actionBodyText(action)
  return (
    <Callout tone={tone} title={action.label}>
      <Stack gap="xs">
        {body !== null ? (
          <Text tone={tone} size="sm">
            {body}
          </Text>
        ) : null}
        <Row justify="end" align="center" gap="xs" wrap>
          {command !== null ? (
            <Text size="sm">{command}</Text>
          ) : null}
          {command !== null ? (
            <Button
              key={`copy-action-${action.flowId}-${action.index ?? 0}`}
              size="sm"
              variant="ghost"
              onPress={() => void copyCommand(command)}
            >
              复制
            </Button>
          ) : null}
          {link !== null ? (
            <Button
              key={`link-${action.flowId}-${action.index ?? 0}`}
              size="sm"
              variant="outline"
              onPress={() => void openExternal(link)}
            >
              打开链接 ↗
            </Button>
          ) : null}
        </Row>
      </Stack>
    </Callout>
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

function MinorRows({ section }: { section: ProjectSection }) {
  const model = section.model
  if (model === null) return null
  const unclaimed = model.unclaimed.items.slice(0, MINOR_ROWS)
  const unclaimedMore = model.unclaimed.items.length - unclaimed.length + model.unclaimed.more
  const waiting = model.waiting.items.slice(0, MINOR_ROWS)
  const waitingMore = model.waiting.items.length - waiting.length + model.waiting.more
  return (
    <Stack gap="xs">
      {model.unclaimed.mergeFirst.length > 0 &&
      (model.unclaimed.items.length > 0 || model.unclaimed.error !== null) ? (
        <Callout tone="warning" icon="warning">
          {`先 /flow merge ${model.unclaimed.mergeFirst.join('、')} 再开新 Flow`}
        </Callout>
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
    </Stack>
  )
}

function ProjectSectionView({ section }: { section: ProjectSection }) {
  const currentFilter = read(filter)
  const showRunning = currentFilter === 'all' || currentFilter === 'running'
  const showActions = currentFilter === 'all' || currentFilter === 'actions'
  const running = showRunning ? section.model?.running ?? [] : []
  const actions = showActions ? section.model?.actions ?? [] : []
  return (
    <Stack gap="xs">
      <Row justify="between" align="center">
        <Row gap="xs" align="center">
          <Text weight="semibold">{section.name}</Text>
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
      {running.length > 0 ? (
        <List label={`${section.name} 的 Flow`}>
          {running.map((flow) => (
            <FlowCard
              section={section}
              flow={flow}
              key={`flow-card-${section.projectId}-${flow.flowId}`}
            />
          ))}
        </List>
      ) : null}
      {actions.length > 0 ? (
        <Stack gap="xs">
          {actions.map((action, index) => (
            <ActionRow
              key={`action-${section.projectId}-${action.flowId}-${action.index ?? index}`}
              action={action}
            />
          ))}
        </Stack>
      ) : null}
      {currentFilter === 'all' ? <MinorRows section={section} /> : null}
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
  return sections.map((section) => (
    <ProjectSectionView key={`section-${section.projectId}`} section={section} />
  ))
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
    </Stack>
  )
}
