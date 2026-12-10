/**
 * Tool prerequisites: the editor-side dependency every `unreal_*` tool needs.
 *
 * A tool that needs EditorAutomation must fail with a reason a human can act on,
 * not with an opaque transport error. This module answers one question before a
 * tool body runs — "is the editor reachable AND is EditorAutomation installed
 * there?" — and splits the two failure cases:
 *
 * - Remote Control answers, EditorAutomation does not: the plugin is missing
 *   from the connected project (`unreal/editor-automation-missing`).
 * - Remote Control itself does not answer: the editor is down or its RC Web API
 *   is disabled (`rc/unreachable`).
 *
 * A checked answer is cached for a few seconds so a burst of tool calls does not
 * repeat the probe; a failure is cached briefly too, so one missing plugin does
 * not turn every call into two Remote Control round trips.
 *
 * @module dsh-unreal/requirements
 */

import type { EditorAutomationClient } from './kit/client.ts'
import { KitError } from './kit/errors.ts'
import { isAbsolutePath, trimTrailingSeparators } from './paths.ts'

/** How one requirement check is performed. */
export interface EditorDependencyOptions {
  /** How long a passing check stays valid. Default 5 s. */
  readonly okTtlMs?: number | undefined
  /** How long a failing check stays valid. Default 5 s. */
  readonly failureTtlMs?: number | undefined
  /** Injectable clock. */
  readonly now?: (() => number) | undefined
}

/** Identity of the only dependency this plugin has today. */
export const EDITOR_AUTOMATION_REQUIREMENT = 'editor-automation'

/**
 * Resolve the connected editor's project directory through plain Remote Control.
 *
 * `BlueprintPathsLibrary.ProjectDir` belongs to the engine, not to
 * EditorAutomation, so it answers whenever Remote Control works — which is what
 * lets this module tell "editor down" apart from "plugin not installed".
 */
async function projectDirOf(client: EditorAutomationClient, signal?: AbortSignal): Promise<string | undefined> {
  let reported: unknown
  try {
    reported = await client.callOn('/Script/Engine.Default__BlueprintPathsLibrary', 'ProjectDir', {}, signal)
  } catch {
    return undefined
  }
  if (typeof reported !== 'string' || reported === '') return undefined
  const trimmed = trimTrailingSeparators(reported)
  if (isAbsolutePath(trimmed)) return trimmed
  // Installed engines report the project relative to the engine binaries; the
  // engine itself can convert it, so the message names a path a reader can use.
  try {
    const converted = await client.callOn(
      '/Script/Engine.Default__BlueprintPathsLibrary',
      'ConvertRelativePathToFull',
      { InPath: reported },
      signal,
    )
    if (typeof converted === 'string' && converted !== '' && isAbsolutePath(converted)) {
      return trimTrailingSeparators(converted)
    }
  } catch {
    // Fall through to the raw text.
  }
  return trimmed
}

/**
 * The EditorAutomation requirement, checked once per tool call.
 */
export class EditorAutomationRequirement {
  private readonly client: EditorAutomationClient
  private readonly okTtlMs: number
  private readonly failureTtlMs: number
  private readonly now: () => number
  private okUntil = 0
  private failure: { readonly at: number; readonly error: KitError } | undefined

  /**
   * @param client - the editor client the tools use.
   * @param options - cache windows and clock.
   */
  constructor(client: EditorAutomationClient, options: EditorDependencyOptions = {}) {
    this.client = client
    this.okTtlMs = options.okTtlMs ?? 5_000
    this.failureTtlMs = options.failureTtlMs ?? 5_000
    this.now = options.now ?? (() => Date.now())
  }

  /**
   * Resolve when EditorAutomation answered; reject with a classified KitError
   * otherwise.
   *
   * @param signal - caller cancellation.
   */
  async ensure(signal?: AbortSignal): Promise<void> {
    const now = this.now()
    if (now < this.okUntil) return
    if (this.failure !== undefined && now - this.failure.at < this.failureTtlMs) throw this.failure.error

    try {
      await this.client.ping(signal)
      this.okUntil = now + this.okTtlMs
      this.failure = undefined
      return
    } catch (error: unknown) {
      const failure = await this.classify(error, signal)
      this.failure = { at: this.now(), error: failure }
      throw failure
    }
  }

  /** Drop both cached answers, e.g. after an install/uninstall turn. */
  invalidate(): void {
    this.okUntil = 0
    this.failure = undefined
  }

  /** Turn a failed ping into the reason that explains it. */
  private async classify(pingError: unknown, signal?: AbortSignal): Promise<KitError> {
    const projectDir = await projectDirOf(this.client, signal)
    if (projectDir === undefined) {
      return new KitError(
        'rc/unreachable',
        `The Unreal editor is not reachable (${pingError instanceof Error ? pingError.message : String(pingError)}).`,
        { hint: 'Start the editor with the Remote Control plugin enabled, then retry.' },
      )
    }
    const pingMessage = pingError instanceof Error ? pingError.message : String(pingError)
    return new KitError(
      'unreal/editor-automation-missing',
      `EditorAutomation did not answer in the connected project (${projectDir}): ${pingMessage}`,
      {
        hint: 'Install (or reload) the EditorAutomation plugin from the toolchain dialog in the right sidebar, then retry.',
        detail: projectDir,
      },
    )
  }
}
