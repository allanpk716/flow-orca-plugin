// `orca plugin check` renders the panel once per scenario, with the plugin's worker on the
// same host. The `flow.getState` answers stand in for the worker so every scenario is
// deterministic and never touches real repositories.
import { defineCheck } from 'orca/testing'
import {
  emptySnapshot,
  flowctlMissingSnapshot,
  githubCooldownSnapshot,
  normalSnapshot,
  pluginApprovalResultSnapshot,
  repoFailedSnapshot,
  upgradeRefusedSnapshot,
  upgradeResultSnapshot,
  upgradableSnapshot,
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
  },
  upgrades: {
    requests: {
      'flow.getState': () => upgradableSnapshot(),
      'flow.checkUpdates': () => upgradableSnapshot(),
      'flow.copy': () => ({ copied: true })
    }
  },
  'upgrades-current': {
    requests: {
      'flow.getState': () => normalSnapshot(),
      'flow.checkUpdates': () => normalSnapshot()
    }
  },
  'upgrade-results': {
    requests: {
      'flow.getState': () => upgradeResultSnapshot(),
      'flow.upgrade': () => ({ accepted: true, reason: null }),
      'flow.copy': () => ({ copied: true })
    }
  },
  'plugin-approval-result': {
    requests: {
      'flow.getState': () => pluginApprovalResultSnapshot(),
      'flow.upgrade': () => ({ accepted: true, reason: null }),
      'flow.copy': () => ({ copied: true })
    }
  },
  'upgrade-refused': {
    requests: {
      'flow.getState': () => upgradeRefusedSnapshot(),
      'flow.upgrade': () => ({ accepted: true, reason: null }),
      'flow.copy': () => ({ copied: true })
    }
  }
})
