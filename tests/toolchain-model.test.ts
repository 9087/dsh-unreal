/** Unit tests for the toolchain list's pure presentation decisions. */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  actionFor,
  commitHint,
  componentNameKey,
  kindKey,
  shortCommit,
  statusLabel,
} from '../src/client/toolchain-model.ts'
import type { ToolchainComponentView } from '../src/client/wire.ts'

/** One component with the fields the model reads. */
function component(patch: Partial<ToolchainComponentView> = {}): ToolchainComponentView {
  return {
    id: 'editor-automation',
    kind: 'ue-plugin',
    state: 'current',
    repoUrl: 'https://github.com/9087/EditorAutomation.git',
    ref: 'main',
    dirtyFiles: 0,
    ...patch,
  }
}

const tr = (key: string): string => key

describe('component identity', () => {
  it('maps both components to their name keys', () => {
    assert.equal(componentNameKey('editor-automation'), 'toolchain.component.editorAutomation.name')
    assert.equal(componentNameKey('insight-cli'), 'toolchain.component.insightCli.name')
  })

  it('maps the two kinds to their badges', () => {
    assert.equal(kindKey('ue-plugin'), 'toolchain.kind.uePlugin')
    assert.equal(kindKey('external-program'), 'toolchain.kind.externalProgram')
  })
})

describe('actionFor', () => {
  it('offers install for a missing component', () => {
    assert.deepEqual(actionFor(component({ state: 'not-installed', mode: 'missing' })), {
      label: 'toolchain.action.install',
      needsPrompt: true,
    })
  })

  it('offers update for a checkout behind the tracked ref and for local edits', () => {
    assert.equal(actionFor(component({ state: 'update-available' }))?.label, 'toolchain.action.update')
    assert.equal(actionFor(component({ state: 'local-changes' }))?.label, 'toolchain.action.update')
  })

  it('offers adopting a checkout for a copy install and a review otherwise', () => {
    assert.equal(actionFor(component({ state: 'unknown', mode: 'copy' }))?.label, 'toolchain.action.adopt')
    assert.equal(actionFor(component({ state: 'unknown' }))?.label, 'toolchain.action.adopt')
    assert.equal(actionFor(component({ state: 'unknown', mode: 'git' }))?.label, 'toolchain.action.review')
  })

  it('has no action when disconnected, current or installed outside the project', () => {
    assert.equal(actionFor(component({ state: 'disconnected' })), undefined)
    assert.equal(actionFor(component()), undefined)
    assert.equal(actionFor(component({ state: 'update-available', managed: false })), undefined)
    assert.equal(actionFor(component({ state: 'not-installed', managed: false })), undefined)
  })
})

describe('statusLabel', () => {
  it('names every state for a plugin', () => {
    assert.equal(statusLabel(component({ state: 'disconnected' }), tr), 'toolchain.disconnected')
    assert.equal(statusLabel(component({ state: 'not-installed' }), tr), 'toolchain.notInstalled')
    assert.equal(statusLabel(component({ state: 'unknown', mode: 'copy' }), tr), 'toolchain.unknownCopy')
    assert.equal(statusLabel(component({ state: 'unknown', mode: 'git' }), tr), 'toolchain.unknown')
    assert.equal(statusLabel(component(), tr), 'toolchain.current')
    assert.equal(statusLabel(component({ state: 'update-available' }), tr), 'toolchain.updateAvailable')
    assert.equal(statusLabel(component({ state: 'local-changes' }), tr), 'toolchain.localChanges')
  })
})

describe('commitHint and shortCommit', () => {
  it('joins the known commits and the tracked ref', () => {
    assert.equal(
      commitHint(component({ localCommit: 'abcdef1234567890', remoteCommit: '123456abcdef7890' })),
      'local abcdef123456 → remote 123456abcdef @main',
    )
  })

  it('omits unknown halves', () => {
    assert.equal(commitHint(component({ remoteCommit: '123456abcdef7890' })), 'remote 123456abcdef @main')
    assert.equal(commitHint(component({ localCommit: 'abcdef1234567890' })), 'local abcdef123456 @main')
    assert.equal(commitHint(component()), '')
  })

  it('keeps twelve characters and degrades missing values to a dash', () => {
    assert.equal(shortCommit('abcdef1234567890'), 'abcdef123456')
    assert.equal(shortCommit(undefined), '—')
  })
})
