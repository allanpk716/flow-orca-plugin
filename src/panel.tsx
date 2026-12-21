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
  Spinner,
  Stack,
  Text,
  type PanelContext
} from 'orca'
import './protocol'
import type {
  FlowPanelSnapshot,
  ProjectSection,
  RunningFlow
} from './protocol'

const snapshot = atom<FlowPanelSnapshot | null>(null)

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

function stagesOf(kind: string | null): StageInfo[] {
  return kind === 'fix' ? FIX_STAGES : FEATURE_STAGES
}

function summaryText(current: FlowPanelSnapshot): string {
  const { projects, actions, running } = current.totals
  return `${projects} 个项目 · ${actions} 件待处理 · ${running} 个 Flow 运行中`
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
  return (
    <Card>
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
    </Card>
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

function ProjectSectionView({ section }: { section: ProjectSection }) {
  return (
    <Stack gap="xs">
      <Row justify="between" align="center">
        <Row gap="xs" align="center">
          <Text weight="semibold">{section.name}</Text>
          <Text muted size="xs">{`${section.activeCount} 活跃`}</Text>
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
      {(section.model?.running ?? []).length > 0 ? (
        <List label={`${section.name} 的 Flow`}>
          {(section.model?.running ?? []).map((flow) => (
            <FlowCard
              section={section}
              flow={flow}
              key={`flow-card-${section.projectId}-${flow.flowId}`}
            />
          ))}
        </List>
      ) : null}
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
        current.projects.map((section) => (
          <ProjectSectionView key={`section-${section.projectId}`} section={section} />
        ))
      )}
    </Stack>
  )
}
