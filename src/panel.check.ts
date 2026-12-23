// `orca plugin check` renders the panel once per scenario, with the plugin's worker on the
// same host. The `flow.getState` answers stand in for the worker so every scenario is
// deterministic and never touches real repositories.
import { defineCheck } from 'orca/testing'
import {
  emptySnapshot,
  flowctlMissingSnapshot,
  githubCooldownSnapshot,
  normalSnapshot,
  repoFailedSnapshot,
  wslSnapshot
} from './fixtures'

export default defineCheck({
  normal: {
    requests: {
      'flow.getState': () => normalSnapshot(),
      'flow.open': () => ({ opened: true })
    }
  },
  empty: {
    requests: {
      'flow.getState': () => emptySnapshot()
    }
  },
  'flowctl-missing': {
    requests: {
      'flow.getState': () => flowctlMissingSnapshot()
    }
  },
  'repo-failed': {
    requests: {
      'flow.getState': () => repoFailedSnapshot(),
      'flow.open': () => ({ opened: true })
    }
  },
  'github-cooldown': {
    requests: {
      'flow.getState': () => githubCooldownSnapshot(),
      'flow.open': () => ({ opened: true })
    }
  },
  wsl: {
    requests: {
      'flow.getState': () => wslSnapshot(),
      'flow.open': () => ({ opened: true })
    }
  }
})
