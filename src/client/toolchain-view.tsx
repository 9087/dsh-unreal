/**
 * The toolchain control: a small button in the panel's Editor row, and the
 * dialog it opens.
 *
 * The dialog lists the tracked EditorAutomation plugin, followed by the
 * InsightCore dependency it installs alongside. The item carries its details
 * inline — install mode, path, commits, local edits, repository — plus an action
 * button when it can be installed or updated. Actions never run in the panel:
 * the button asks for confirmation, then sends the host-prepared prompt into the
 * current conversation and the agent does the work.
 *
 * All data comes from the host's read-only `toolchain` endpoint; the panel
 * itself never touches git, the filesystem, or the editor.
 *
 * @module dsh-unreal/client/toolchain-view
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'

import css from './panel.module.css'
import { localize } from './locales.ts'
import type { MsgKey, Translator } from './locales.ts'
import {
  actionFor,
  componentNameKey,
  kindKey,
  shortCommit,
  statusLabel,
} from './toolchain-model.ts'
import { deliverToolchainPrompt, fetchToolchain } from './wire.ts'
import type { RpcCaller, ToolchainDependencyView, ToolchainRemoteControlView, ToolchainReportView } from './wire.ts'

/**
 * Shape one host prompt like a review comment: the first line stays the request
 * and the remaining instructions become a Markdown blockquote, which the
 * transcript renders as the same compact quote preview comments use.
 *
 * @param prompt - the host-prepared prompt.
 * @returns the draft text for the composer.
 */
function commentDraft(prompt: string): string {
  const lines = prompt.split(/\r?\n/u)
  const first = (lines.shift() ?? prompt).trim()
  const body = lines.filter(line => line.trim() !== '')
  if (body.length === 0) return first
  const quoted = body.map(line => (line.trim() === '' ? '>' : `> ${line.replace(/^>\s?/u, '')}`))
  return `${first}\n\n${quoted.join('\n')}`
}

/** How often the control re-reads the report (for the "update available" dot). */
const POLL_MS = 30_000

/** The composer actions the seat injects into a session-scope slot. */
export interface ToolchainInputActions {
  /** Replace the draft with plain text. */
  setDraft(text: string): void
  /** Submit the current draft as one user message. */
  submit(): void
}

/** Props of the control. */
export interface ToolchainStripProps {
  /** The plugin's channel caller. */
  readonly caller?: RpcCaller | undefined
  /** The shown session, so a prompt can be delivered as a trigger card. */
  readonly sessionId?: string | undefined
  /** The framework's translator for this plugin's locale namespace. */
  readonly t?: Translator | undefined
  /** Session-scope composer actions, when the seat supplies them. */
  readonly inputActions?: ToolchainInputActions | undefined
  /** The seat injects owner props alongside these; the control ignores them. */
  readonly [key: string]: unknown
}

/** What the control currently knows. */
type ControlState =
  | { readonly phase: 'loading' }
  | { readonly phase: 'failed'; readonly message: string }
  | { readonly phase: 'ready'; readonly report: ToolchainReportView }

/** Whether any listed repository currently has an action to offer. */
function hasAction(report: ToolchainReportView): boolean {
  return report.connected && report.components.some(component => actionFor(component) !== undefined)
}

/**
 * Render the toolchain button and its dialog.
 *
 * @param props - channel caller, translator and composer actions.
 * @returns the button (with the dialog while it is open).
 */
export function ToolchainControl(props: ToolchainStripProps): ReactNode {
  const tr = useCallback((key: MsgKey): string => localize(props.t, key), [props.t])
  const callerRef = useRef(props.caller)
  callerRef.current = props.caller
  const [state, setState] = useState<ControlState>({ phase: 'loading' })
  const [open, setOpen] = useState(false)
  /** Bumped on open, so the effect below re-reads the report immediately. */
  const [reloadKey, setReloadKey] = useState(0)
  const [pending, setPending] = useState<{ id: string; title: string; prompt: string } | undefined>(undefined)
  const [notice, setNotice] = useState<string | undefined>(undefined)

  useEffect(() => {
    let disposed = false
    let timer: number | undefined
    const controllers: AbortController[] = []

    const load = async (): Promise<void> => {
      const caller = callerRef.current
      if (caller === undefined) {
        setState({ phase: 'failed', message: 'The host exposes no connection channel.' })
        return
      }
      const controller = new AbortController()
      controllers.push(controller)
      try {
        const outcome = await fetchToolchain(caller, controller.signal)
        if (disposed) return
        setState(outcome.ok ? { phase: 'ready', report: outcome.report } : { phase: 'failed', message: outcome.message })
      } catch (error: unknown) {
        if (disposed) return
        setState({ phase: 'failed', message: error instanceof Error ? error.message : String(error) })
      }
    }

    void load()
    timer = window.setInterval(() => { void load() }, POLL_MS)
    return () => {
      disposed = true
      if (timer !== undefined) window.clearInterval(timer)
      for (const controller of controllers) controller.abort()
    }
  }, [reloadKey])

  const send = useCallback((prompt: string): void => {
    const actions = props.inputActions
    const fallback = (): void => {
      if (actions === undefined) {
        setNotice(tr('toolchain.sendFailed'))
        return
      }
      try {
        actions.setDraft(commentDraft(prompt))
        // One turn later: the draft write is the composer's own state and the
        // submission reads it back on its next frame.
        window.setTimeout(() => {
          try {
            actions.submit()
            setPending(undefined)
          } catch {
            setNotice(tr('toolchain.sendFailed'))
          }
        }, 0)
      } catch {
        setNotice(tr('toolchain.sendFailed'))
      }
    }
    const caller = callerRef.current
    // Prefer the host's turn-trigger card (the collapsed card reminders and
    // review comments use); only fall back to the composer when the host cannot
    // publish it.
    if (caller !== undefined && typeof props.sessionId === 'string' && props.sessionId !== '') {
      const action = ((prompt.split(/\r?\n/u)[0] ?? '').replace(/^\[dsh-unreal\]\s*/u, '').trim()) || 'Toolchain'
      const title = `工具链 · ${action}`
      void deliverToolchainPrompt(caller, { sessionId: props.sessionId, prompt, title }, new AbortController().signal)
        .then(delivered => { if (!delivered) fallback() })
        .catch(() => { fallback() })
      setPending(undefined)
      return
    }
    fallback()
  }, [props.inputActions, props.sessionId, tr])

  // Grey while reading, amber when the check failed or no editor answered,
  // blue when the toolchain has something to do, green when everything is
  // installed at the newest commit.
  const dotState = state.phase === 'loading'
    ? 'loading'
    : state.phase === 'failed'
      ? 'failed'
      : !state.report.connected
        ? 'disconnected'
        : hasAction(state.report) ? 'update-available' : 'current'

  return (
    <>
      <button
        type="button"
        className={css.toolchainTrigger}
        data-unreal-toolchain-trigger={dotState}
        title={tr('toolchain.buttonTitle')}
        aria-label={tr('toolchain.buttonTitle')}
        onClick={() => { setOpen(true); setReloadKey(key => key + 1) }}
      >
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.35" aria-hidden="true">
          <path d="M5 2.5v3M11 2.5v3M4 5.5h8v2a4 4 0 0 1-8 0z" strokeLinecap="round" strokeLinejoin="round" />
          <path d="M8 11.5V14" strokeLinecap="round" />
        </svg>
        <span className={css.toolchainDot} data-state={dotState} />
      </button>
      {open && createPortal(
        <div className={css.toolchainOverlay} onClick={() => { setOpen(false) }}>
          <div
            className={css.toolchainModal}
            role="dialog"
            aria-modal="true"
            data-unreal-toolchain-dialog
            onClick={event => { event.stopPropagation() }}
          >
            <div className={css.toolchainModalHeader}>
              <div className={css.toolchainModalTitle}>{tr('toolchain.title')}</div>
              <button
                type="button"
                className={css.toolchainCloseX}
                aria-label={tr('action.close')}
                title={tr('action.close')}
                onClick={() => { setOpen(false) }}
              >
                ×
              </button>
            </div>
            <div className={css.toolchainModalBody}>
            {state.phase === 'loading' && (
              <div className={css.toolchainModalSub}>{tr('toolchain.loading')}</div>
            )}
            {state.phase === 'failed' && (
              <>
                <div className={css.toolchainModalSub}>{tr('toolchain.failed')}</div>
                <div className={css.toolchainItemMeta}>{state.message}</div>
              </>
            )}
            {state.phase === 'ready' && (
              <>
                {!state.report.connected && (
                  <div className={css.toolchainModalSub}>{tr('toolchain.notConnectedHint')}</div>
                )}
                {notice !== undefined && <div className={css.toolchainNotice}>{notice}</div>}
                {state.report.connected && state.report.components.map(component => {
                  const action = actionFor(component)
                  return (
                    <div className={css.toolchainDialogItem} data-unreal-toolchain-item={component.id} key={component.id}>
                      <div className={css.toolchainItemHead}>
                        <span className={css.toolchainDot} data-state={component.state} />
                        <a
                          className={css.toolchainItemName}
                          href={component.repoUrl}
                          target="_blank"
                          rel="noreferrer noopener"
                          title={component.repoUrl}
                          onClick={event => { event.stopPropagation() }}
                        >
                          {tr(componentNameKey())}
                        </a>
                        <span className={css.toolchainKind}>{tr(kindKey())}</span>
                        <span className={css.toolchainItemStatus}>{statusLabel(component, tr)}</span>
                        {component.dirtyFiles > 0 && (
                          <span className={css.toolchainWarn}>{`${String(component.dirtyFiles)} ${tr('toolchain.dirtyFiles')}`}</span>
                        )}
                        <span className={css.toolchainSpacer} />
                        {component.uninstallPrompt !== undefined && (
                          <button
                            type="button"
                            className={`${css.toolchainAction} ${css.toolchainActionDanger}`}
                            data-unreal-toolchain-uninstall
                            onClick={() => { setNotice(undefined); setOpen(false); setPending({ id: component.id, title: tr(componentNameKey()), prompt: component.uninstallPrompt ?? '' }) }}
                          >
                            {tr('toolchain.action.uninstall')}
                          </button>
                        )}
                        {action !== undefined && (
                          <button
                            type="button"
                            className={css.toolchainAction}
                            disabled={action.needsPrompt && (component.prompt === undefined || component.prompt === '')}
                            onClick={() => { setNotice(undefined); setOpen(false); setPending({ id: component.id, title: tr(componentNameKey()), prompt: component.prompt ?? '' }) }}
                          >
                            {tr(action.label)}
                          </button>
                        )}
                      </div>
                      {component.managed === false && (
                        <div className={css.toolchainHint}>{tr('toolchain.hint.unmanaged')}</div>
                      )}
                      {component.kind === 'ue-plugin' && component.mode === 'copy' && (
                        <div className={css.toolchainHint}>{tr('toolchain.hint.copy')}</div>
                      )}
                      <dl className={css.toolchainInlineFacts}>
                        {component.installPath !== undefined && (<>
                          <dt>
                            {tr('toolchain.field.installPath')}
                          </dt>
                          <dd className={css.mono}>{component.installPath}</dd>
                        </>)}
                        {component.location !== undefined && (<>
                          <dt>{tr('toolchain.field.location')}</dt>
                          <dd>{tr(component.location === 'project' ? 'toolchain.location.project' : 'toolchain.location.engine')}</dd>
                        </>)}
                        {component.kind === 'ue-plugin' && component.mode !== undefined && (<>
                          <dt>{tr('toolchain.field.mode')}</dt><dd>{tr(`toolchain.mode.${component.mode}` as MsgKey)}</dd>
                        </>)}
                        {(component.kind === 'ue-plugin' || component.localCommit !== undefined) && (<>
                          <dt>{tr('toolchain.field.local')}</dt>
                          <dd className={css.mono}>
                            {shortCommit(component.localCommit)}
                            {component.localBranch === undefined ? '' : ` (${component.localBranch})`}
                          </dd>
                        </>)}
                        <dt>{tr('toolchain.field.remote')}</dt>
                        <dd className={css.mono}>{shortCommit(component.remoteCommit)} @ {component.ref}</dd>
                        {(component.kind === 'ue-plugin' || component.dirtyFiles > 0) && (<>
                          <dt>{tr('toolchain.field.dirty')}</dt><dd>{String(component.dirtyFiles)}</dd>
                        </>)}
                        {component.referencedBy !== undefined && component.referencedBy.length > 0 && (<>
                          <dt>{tr('toolchain.field.referencedBy')}</dt>
                          <dd>{component.referencedBy.join(', ')}</dd>
                        </>)}
                      </dl>
                    </div>
                  )
                })}
                {state.report.connected && state.report.dependency !== undefined && (
                  <DependencyItem
                    dependency={state.report.dependency}
                    tr={tr}
                    onUpdate={prompt => {
                      setNotice(undefined)
                      setOpen(false)
                      setPending({ id: state.report.dependency?.id ?? 'insight-core', title: state.report.dependency?.name ?? 'InsightCore', prompt })
                    }}
                    onUninstall={prompt => {
                      setNotice(undefined)
                      setOpen(false)
                      setPending({ id: state.report.dependency?.id ?? 'insight-core', title: state.report.dependency?.name ?? 'InsightCore', prompt })
                    }}
                  />
                )}
                {state.report.connected && state.report.remoteControl !== undefined && (
                  <RemoteControlItem
                    status={state.report.remoteControl}
                    tr={tr}
                    onEnable={prompt => {
                      setNotice(undefined)
                      setOpen(false)
                      setPending({ id: 'remote-control', title: tr('toolchain.remoteControl.title'), prompt })
                    }}
                    onDisable={prompt => {
                      setNotice(undefined)
                      setOpen(false)
                      setPending({ id: 'remote-control', title: tr('toolchain.remoteControl.title'), prompt })
                    }}
                  />
                )}
              </>
            )}
            </div>
          </div>
        </div>,
        document.body,
      )}

      {pending !== undefined && createPortal(
        <div className={css.toolchainOverlay} onClick={() => { setPending(undefined) }}>
          <div
            className={css.toolchainModal}
            role="dialog"
            aria-modal="true"
            data-unreal-toolchain-confirm={pending.id}
            onClick={event => { event.stopPropagation() }}
          >
            <div className={css.toolchainModalHeader}>
              <div className={css.toolchainModalTitle}>{tr('toolchain.confirm.title')}</div>
            </div>
            <div className={css.toolchainModalBody}>
              <div className={css.toolchainModalSub}>
                {tr('toolchain.confirm.body')} {pending.title}
              </div>
            </div>
            <div className={css.toolchainModalFooter}>
              <button type="button" className={css.toolchainLink} onClick={() => { setPending(undefined) }}>
                {tr('toolchain.confirm.cancel')}
              </button>
              <button
                type="button"
                className={css.toolchainAction}
                disabled={pending.prompt === ''}
                onClick={() => { if (pending.prompt !== '') send(pending.prompt) }}
              >
                {tr('toolchain.confirm.send')}
              </button>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </>
  )
}

/** Props of the read-only dependency row. */
interface DependencyItemProps {
  /** The dependency the host reported. */
  readonly dependency: ToolchainDependencyView
  /** Translator. */
  readonly tr: (key: MsgKey) => string
  /** Ask the agent to update the dependency. */
  readonly onUpdate: (prompt: string) => void
  /** Ask the agent to remove the dependency, when nothing requires it. */
  readonly onUninstall: (prompt: string) => void
}

/** The InsightCore dependency: reported, never managed on its own. */
function DependencyItem({ dependency, tr, onUpdate, onUninstall }: DependencyItemProps): ReactNode {
  const present = dependency.installed
  return (
    <div className={css.toolchainDialogItem} data-unreal-toolchain-dependency={dependency.id}>
      <div className={css.toolchainItemHead}>
        <span className={css.toolchainDot} data-state={present ? 'current' : 'not-installed'} />
        <a
          className={css.toolchainItemName}
          href={dependency.repoUrl}
          target="_blank"
          rel="noreferrer noopener"
          title={dependency.repoUrl}
          onClick={event => { event.stopPropagation() }}
        >
          {dependency.name}
        </a>
        <span className={css.toolchainKind}>{tr('toolchain.dependency.title')}</span>
        <span className={css.toolchainItemStatus}>
          {present
            ? (dependency.updateAvailable === true
              ? tr('toolchain.updateAvailable')
              : (dependency.localCommit !== undefined && dependency.remoteCommit !== undefined && dependency.localCommit === dependency.remoteCommit
                ? tr('toolchain.current')
                : tr('toolchain.dependency.installed')))            : tr('toolchain.dependency.missing')}
        </span>
        <span className={css.toolchainSpacer} />
        {!present && dependency.prompt !== undefined && (
          <button
            type="button"
            className={css.toolchainAction}
            data-unreal-toolchain-dependency-install
            onClick={() => { onUpdate(dependency.prompt ?? '') }}
          >
            {tr('toolchain.action.install')}
          </button>
        )}
        {dependency.uninstallPrompt !== undefined && (
          <button
            type="button"
            className={`${css.toolchainAction} ${css.toolchainActionDanger}`}
            data-unreal-toolchain-dependency-uninstall
            onClick={() => { onUninstall(dependency.uninstallPrompt ?? '') }}
          >
            {tr('toolchain.action.uninstall')}
          </button>
        )}
        {dependency.updateAvailable === true && dependency.prompt !== undefined && (
          <button
            type="button"
            className={css.toolchainAction}
            data-unreal-toolchain-dependency-update
            onClick={() => { onUpdate(dependency.prompt ?? '') }}
          >
            {tr('toolchain.action.update')}
          </button>
        )}
      </div>
      {(dependency.installPath !== undefined || dependency.localCommit !== undefined) && (
        <dl className={css.toolchainInlineFacts}>
          {dependency.installPath !== undefined && (<>
            <dt>{tr('toolchain.field.installPath')}</dt>
            <dd className={css.mono}>{dependency.installPath}</dd>
          </>)}
          {dependency.localCommit !== undefined && (<>
            <dt>{tr('toolchain.field.local')}</dt>
            <dd className={css.mono}>
              {shortCommit(dependency.localCommit)}
              {dependency.localBranch === undefined ? '' : ` (${dependency.localBranch})`}
            </dd>
          </>)}
          {dependency.sparse !== undefined && (<>
            <dt>{tr('toolchain.field.sparse')}</dt>
            <dd>
              {dependency.sparse
                ? (dependency.sparsePaths === undefined || dependency.sparsePaths.length === 0
                  ? tr('toolchain.sparse.yes')
                  : dependency.sparsePaths.join(', '))
                : tr('toolchain.sparse.no')}
            </dd>
          </>)}
        </dl>
      )}
    </div>
  )
}

/** Props of the RemoteControl row. */
interface RemoteControlItemProps {
  /** The enable state the host reported. */
  readonly status: ToolchainRemoteControlView
  /** Translator. */
  readonly tr: (key: MsgKey) => string
  /** Ask the agent to enable the plugin. */
  readonly onEnable: (prompt: string) => void
  /** Ask the agent to disable the plugin. */
  readonly onDisable: (prompt: string) => void
}

/** RemoteControl: an engine plugin, so it is enabled rather than installed. */
function RemoteControlItem({ status, tr, onEnable, onDisable }: RemoteControlItemProps): ReactNode {
  const enabled = status.enabled
  return (
    <div className={css.toolchainDialogItem} data-unreal-toolchain-remote-control={enabled ? 'enabled' : 'disabled'}>
      <div className={css.toolchainItemHead}>
        <span className={css.toolchainDot} data-state={enabled ? 'current' : 'update-available'} />
        <span className={css.toolchainItemName}>{tr('toolchain.remoteControl.title')}</span>
        <span className={css.toolchainKind}>{tr('toolchain.dependency.plugin')}</span>
        <span className={css.toolchainItemStatus}>
          {enabled ? tr('toolchain.remoteControl.enabled') : tr('toolchain.remoteControl.disabled')}
        </span>
        <span className={css.toolchainSpacer} />
        {enabled && status.disablePrompt !== undefined && (
          <button
            type="button"
            className={`${css.toolchainAction} ${css.toolchainActionDanger}`}
            data-unreal-toolchain-disable
            onClick={() => { onDisable(status.disablePrompt ?? '') }}
          >
            {tr('toolchain.action.disable')}
          </button>
        )}
        {!enabled && status.prompt !== undefined && (
          <button
            type="button"
            className={css.toolchainAction}
            data-unreal-toolchain-enable
            onClick={() => { onEnable(status.prompt ?? '') }}
          >
            {tr('toolchain.action.enable')}
          </button>
        )}
      </div>
      {status.descriptor !== undefined && (
        <dl className={css.toolchainInlineFacts}>
          <dt>{tr('toolchain.field.descriptor')}</dt>
          <dd className={css.mono}>{status.descriptor}</dd>
        </dl>
      )}
    </div>
  )
}
