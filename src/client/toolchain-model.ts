/**
 * Pure presentation decisions for the toolchain list.
 *
 * Kept out of the React component so the component → label/action mapping can be
 * unit-tested without mounting anything.
 *
 * @module dsh-unreal/client/toolchain-model
 */

import type { MsgKey } from './locales.ts'
import type { ToolchainComponentView } from './wire.ts'

/** One readable action for the detected component. */
export interface ToolchainAction {
  /** Locale key of the button label. */
  readonly label: MsgKey
  /** Whether the action needs the host's prepared prompt. */
  readonly needsPrompt: boolean
}

/** Locale key of one component's name. */
export function componentNameKey(id: ToolchainComponentView['id']): MsgKey {
  return id === 'editor-automation'
    ? 'toolchain.component.editorAutomation.name'
    : 'toolchain.component.insightCli.name'
}

/** Locale key of the component kind badge. */
export function kindKey(kind: ToolchainComponentView['kind']): MsgKey {
  return kind === 'ue-plugin' ? 'toolchain.kind.uePlugin' : 'toolchain.kind.externalProgram'
}

/**
 * Pick the item's action for one component.
 *
 * @param component - the detected component.
 * @returns the action, or `undefined` when there is nothing to do.
 */
export function actionFor(component: ToolchainComponentView): ToolchainAction | undefined {
  // An engine or Marketplace copy belongs to that installation, not to this
  // panel: it is detected and shown, but never installed over or removed here.
  if (component.managed === false) return undefined
  if (component.state === 'disconnected') return undefined
  if (component.state === 'not-installed') return { label: 'toolchain.action.install', needsPrompt: true }
  if (component.state === 'update-available') return { label: 'toolchain.action.update', needsPrompt: true }
  if (component.state === 'local-changes') return { label: 'toolchain.action.update', needsPrompt: true }
  if (component.state === 'unknown') {
    return component.mode === 'copy' || component.mode === undefined
      ? { label: 'toolchain.action.adopt', needsPrompt: true }
      : { label: 'toolchain.action.review', needsPrompt: true }
  }
  return undefined
}

/**
 * The item's one-line status label.
 *
 * @param component - the detected component.
 * @param tr - translator.
 * @returns the label.
 */
export function statusLabel(component: ToolchainComponentView, tr: (key: MsgKey) => string): string {
  switch (component.state) {
    case 'disconnected':
      return tr('toolchain.disconnected')
    case 'not-installed':
      return tr('toolchain.notInstalled')
    case 'unknown':
      return component.mode === 'copy' ? tr('toolchain.unknownCopy') : tr('toolchain.unknown')
    case 'current':
      return tr('toolchain.current')
    case 'update-available':
      return tr('toolchain.updateAvailable')
    case 'local-changes':
      return tr('toolchain.localChanges')
  }
}

/** The short commit form the list and modal show. */
export function shortCommit(commit: string | undefined): string {
  if (commit === undefined || commit === '') return '—'
  return commit.slice(0, 12)
}

/**
 * The item's compact commit line, e.g. `local abc123 → remote def456 @main`.
 *
 * @param component - the detected component.
 * @returns the line, or `''` when no commit is known.
 */
export function commitHint(component: ToolchainComponentView): string {
  const parts: string[] = []
  if (component.localCommit !== undefined) parts.push(`local ${shortCommit(component.localCommit)}`)
  if (component.remoteCommit !== undefined) parts.push(`remote ${shortCommit(component.remoteCommit)}`)
  if (parts.length === 0) return ''
  return `${parts.join(' → ')} @${component.ref}`
}
