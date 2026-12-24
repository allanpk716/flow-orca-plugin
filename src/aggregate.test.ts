import { assert, test } from 'orca/testing'
import { aggregateSnapshot, type ProjectRefreshInput } from './aggregate'
import { normalSnapshot } from './fixtures'

function input(name: string, model: ProjectRefreshInput['model'], error: string | null): ProjectRefreshInput {
  return {
    project: { projectId: name, name, path: `/repo/${name}`, kind: 'git', hostId: 'local', hostLabel: null, distro: null, hidden: false },
    model,
    error,
    cooldownUntil: null,
    throttle: null,
    dataGeneratedAt: null
  }
}

test('lists projects with Flows before refresh failures', () => {
  const activeModel = normalSnapshot().projects.find((section) => section.model !== null)?.model ?? null
  assert.ok(activeModel !== null)
  const snapshot = aggregateSnapshot({
    refreshedAt: 0,
    error: null,
    flowctlPath: null,
    upgrades: [],
    upgradeCheck: { checking: false, checkedAt: null },
    upgradeJob: null,
    hostErrors: [],
    projects: [input('a-broken', null, 'boom'), input('z-active', activeModel, null)],
    workspaces: [],
    previous: []
  })
  assert.deepEqual(snapshot.projects.map((section) => section.name), ['z-active', 'a-broken'])
})
