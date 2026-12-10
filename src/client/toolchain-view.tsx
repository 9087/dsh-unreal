/**
 * The toolchain control: a small button in the panel's Editor row, and the
 * dialog it opens.
 *
 * The dialog lists one item per tracked repository (the EditorAutomation UE
 * plugin and the InsightCLI external program). Each item carries its details
 * inline — install mode, path, commits, local edits, repository — plus an action
 * button when that repository can be installed or updated. Actions never run in
 * the panel: the button asks for confirmation, then sends the host-prepared
 * prompt into the current conversation and the agent does the work.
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
import { fetchToolchain } from './wire.ts'
import type { RpcCaller, ToolchainComponentView, ToolchainReportView } from './wire.ts'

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
  const [pending, setPending] = useState<{ component: ToolchainComponentView; prompt: string } | undefined>(undefined)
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
    if (actions === undefined) {
      setNotice(tr('toolchain.sendFailed'))
      return
    }
    try {
      actions.setDraft(prompt)
      // One turn later: the draft write is the composer's own state and the
      // submission reads it back on its next frame.
      window.setTimeout(() => {
        try {
          actions.submit()
          setNotice(tr('toolchain.sent'))
          setPending(undefined)
        } catch {
          setNotice(tr('toolchain.sendFailed'))
        }
      }, 0)
    } catch {
      setNotice(tr('toolchain.sendFailed'))
    }
  }, [props.inputActions, tr])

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
                          {tr(componentNameKey(component.id))}
                        </a>
                        <span className={css.toolchainKind}>{tr(kindKey(component.kind))}</span>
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
                            onClick={() => { setNotice(undefined); setPending({ component, prompt: component.uninstallPrompt ?? '' }) }}
                          >
                            {tr('toolchain.action.uninstall')}
                          </button>
                        )}
                        {action !== undefined && (
                          <button
                            type="button"
                            className={css.toolchainAction}
                            disabled={action.needsPrompt && (component.prompt === undefined || component.prompt === '')}
                            onClick={() => { setNotice(undefined); setPending({ component, prompt: component.prompt ?? '' }) }}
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
                            {tr(component.kind === 'ue-plugin' ? 'toolchain.field.installPath' : 'toolchain.field.executablePath')}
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
                      </dl>
                    </div>
                  )
                })}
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
            data-unreal-toolchain-confirm={pending.component.id}
            onClick={event => { event.stopPropagation() }}
          >
            <div className={css.toolchainModalHeader}>
              <div className={css.toolchainModalTitle}>{tr('toolchain.confirm.title')}</div>
            </div>
            <div className={css.toolchainModalBody}>
              <div className={css.toolchainModalSub}>
                {tr('toolchain.confirm.body')} {tr(componentNameKey(pending.component.id))}
              </div>
              {pending.prompt !== '' && (
                <pre className={css.toolchainPromptPreview}>{pending.prompt}</pre>
              )}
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
