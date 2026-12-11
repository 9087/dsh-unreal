/**
 * Plugin entry point.
 *
 * Wires four things together and nothing else: one EditorAutomation HTTP client, the
 * durable call-history store, the read-only history channel the sidebar panel
 * uses, and the tool surface. The only permission contribution is a
 * `tools/pre-execute` write gate, which delegates the actual decision to DSH's
 * approval seam.
 *
 * @module dsh-unreal
 */

import type { Context } from '@deepseek-ai/cordis'

import { Config, resolveConfig } from './config.ts'
import { EditorInfoCache } from './editor-info-cache.ts'
import { EditorAutomationClient } from './kit/client.ts'
import { ReflectionService } from './kit/reflection.ts'
import { InsightCli } from './insight.ts'
import { EditorAutomationRequirement } from './requirements.ts'
import { randomUUID } from 'node:crypto'

import { lastSegment, isAbsolutePath, trimTrailingSeparators } from './paths.ts'
import { registerHistoryChannel } from './rpc.ts'
import { SchemaCache } from './schema-cache.ts'
import { UnrealStore } from './store.ts'
import { ToolchainProbe, fetchLatestAutomationCommit, fetchLatestInsightCommit } from './toolchain.ts'
import { registerTools } from './tools.ts'
import { TranslationCache } from './translations.ts'
import { registerWriteApproval } from './write-gate.ts'

/** Cordis plugin name. */
export const name = 'unreal'

/**
 * Services that must be ready before `apply` runs: the tool registry for
 * registration and the storage domain facility for the call history.
 */
export const inject = ['tools', 'storageDomain']

export { Config }

/**
 * Mount the plugin.
 *
 * @param ctx - plugin context; every registration below is disposed with this fiber.
 * @param config - schema-validated plugin config.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  const resolved = resolveConfig(config)

  const client = new EditorAutomationClient({
    baseUrl: resolved.baseUrl,
    passphrase: resolved.passphrase,
    requestTimeoutMs: resolved.requestTimeoutMs,
  })

  const store = await UnrealStore.open(ctx.storageDomain, {
    maxRetainedOperations: resolved.maxRetainedOperations,
  })
  ctx.effect(() => () => {
    void store.close()
  }, 'dsh-unreal: storage domain')

  // Reflection answers (`Get*Info`) exist for display/schema, not to be
  // re-fetched per call: one memory cache serves the tools AND the record
  // enrichment, so a signature a tool just resolved is reused when the call it
  // produced is turned into typed Details. It is memory-only by design — a host
  // restart drops it, and the durable history does not depend on it.
  const reflectionCache = new SchemaCache({
    ttlMs: resolved.reflectionCacheTtlMs,
    maxEntries: resolved.reflectionCacheMaxEntries,
    now: () => Date.now(),
  })
  const reflection = new ReflectionService({
    client,
    cache: reflectionCache,
    log: line => { ctx.logger.debug(line) },
  })
  const translations = new TranslationCache({
    store,
    resolve: (keys, culture, signal) => reflection.localizedTexts(keys, culture, signal),
  })
  // Invalidate on transport errors is handled by the reflection service; the
  // explicit path (a config change/remount) gets a fresh cache because the
  // plugin is reconstructed.

  const editorInfo = new EditorInfoCache({ source: reflection })
  /**
   * One engine-reported path as a real absolute path.
   *
   * An installed engine reports `../../…/Projects/X`; `ConvertRelativePathToFull`
   * resolves it against the editor's launch directory. A path that is already
   * absolute (source engine builds) is returned unchanged.
   */
  const absolutePath = async (raw: string, signal?: AbortSignal): Promise<string> => {
    const trimmed = trimTrailingSeparators(raw)
    if (isAbsolutePath(trimmed)) return trimmed
    try {
      const converted = await client.callOn(
        '/Script/Engine.Default__BlueprintPathsLibrary',
        'ConvertRelativePathToFull',
        { InPath: raw },
        signal,
      )
      if (typeof converted === 'string' && converted !== '' && isAbsolutePath(converted)) {
        return trimTrailingSeparators(converted)
      }
    } catch {
      // Keep the raw text rather than losing the identity entirely.
    }
    return trimmed
  }

  // `GetEditorInfo` belongs to EditorAutomation, so it cannot answer while that
  // plugin is missing — the very state the install button exists for. Plain
  // Remote Control engine functions still can: `BlueprintPathsLibrary.ProjectDir`
  // and `KismetSystemLibrary.GetEngineVersion` need only the RC plugin, so the
  // banner can name the project path before anything is installed.
  const probeProjectInfo = async (signal?: AbortSignal) => {
    try {
      const reported = await client.callOn('/Script/Engine.Default__BlueprintPathsLibrary', 'ProjectDir', {}, signal)
      if (typeof reported !== 'string' || reported.trim() === '') return undefined
      const projectDir = await absolutePath(reported, signal)
      const projectName = lastSegment(projectDir)
      if (projectName === undefined || projectName === '') return undefined
      let engineVersion: string | undefined
      try {
        const version = await client.callOn('/Script/Engine.Default__KismetSystemLibrary', 'GetEngineVersion', {}, signal)
        if (typeof version === 'string' && version !== '') engineVersion = version
      } catch {
        // Display-only: a missing engine version never stops detection.
      }
      return { projectDir, projectName, ...(engineVersion === undefined ? {} : { engineVersion }) }
    } catch {
      return undefined
    }
  }
  /** The connected engine's root directory, through plain Remote Control. */
  const resolveEngineDir = async (signal?: AbortSignal): Promise<string | undefined> => {
    try {
      const dir = await client.callOn('/Script/Engine.Default__BlueprintPathsLibrary', 'EngineDir', {}, signal)
      if (typeof dir !== 'string' || dir.trim() === '') return undefined
      return await absolutePath(dir, signal)
    } catch {
      return undefined
    }
  }
  /** The connected project's directory: editor identity first, plain RC second. */
  const resolveProjectDir = async (signal?: AbortSignal): Promise<string | undefined> => {
    const identity = await editorInfo.resolve(signal)
    if (identity?.projectDir !== undefined && identity.projectDir !== '') return identity.projectDir
    return (await probeProjectInfo(signal))?.projectDir
  }

  // The banner's read-only install/update detection rides the same editor
  // identity: one GetEditorInfo round trip per TTL serves both the header and
  // the toolchain probe.
  const toolchain = new ToolchainProbe({
    getEditorInfo: signal => editorInfo.resolve(signal),
    probeProjectInfo,
    latestCommit: signal => fetchLatestAutomationCommit(signal),
    latestInsightCommit: signal => fetchLatestInsightCommit(signal),
    engineDir: resolveEngineDir,
  })
  // InsightCli is a standalone console Program: the tools run its executable
  // and return the JSON it prints.
  const insight = new InsightCli({
    projectDir: () => resolveProjectDir(),
    engineDir: () => resolveEngineDir(),
  })

  /** One table's row struct Type, for cards that predate the row tools carrying it. */
  const datatableRowStruct = async (dataTable: string, signal?: AbortSignal): Promise<string | undefined> => {
    try {
      const info = await client.invoke('/Script/EditorAutomation.Default__EditorAutomationDataTableLibrary', 'GetDataTableInfo', { DataTable: dataTable }, signal)
      const payload = info.payload
      if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) return undefined
      const value = (payload as Record<string, unknown>)['RowStructType']
      return typeof value === 'string' && value !== '' ? value : undefined
    } catch {
      return undefined
    }
  }

  /** The host services the toolchain delivery needs, read lazily and defensively. */
  interface HostAgentLike {
    readonly session?: unknown
    readonly followup?: (message: {
      readonly id: string
      readonly role: 'user'
      readonly content: Array<{ readonly type: 'text'; readonly text: string }>
      readonly source: Record<string, unknown>
    }) => void
  }
  interface HostSessionControllerLike {
    readonly resolveAgent?: (sessionId: string) => Promise<{ readonly agent?: HostAgentLike; readonly error?: unknown } | undefined>
  }
  interface HostSessionsLike {
    readonly flush?: (session: unknown) => Promise<void> | void
  }

  /**
   * Deliver one toolchain prompt through the host's wake-up seam, the one the
   * shell draws turn-trigger cards for (scheduled reminders do the same).
   */
  const deliverPrompt = async (input: { sessionId: string; prompt: string; title: string }): Promise<{ delivered: boolean; reason?: string }> => {
    const getService = (name: string): unknown => {
      const context = ctx as unknown as { get?: (service: string) => unknown }
      return context.get?.(name)
    }
    const controller = getService('sessionController') as HostSessionControllerLike | undefined
    if (controller?.resolveAgent === undefined) return { delivered: false, reason: 'no-session-controller' }
    const resolved = await controller.resolveAgent(input.sessionId).catch(() => undefined)
    const agent = resolved?.agent
    if (agent?.followup === undefined) return { delivered: false, reason: 'no-agent' }
    try {
      agent.followup({
        id: randomUUID(),
        role: 'user',
        content: [{ type: 'text', text: input.prompt }],
        source: { kind: 'toolchain', title: input.title },
      })
    } catch {
      return { delivered: false, reason: 'followup-failed' }
    }
    const sessions = getService('sessions') as HostSessionsLike | undefined
    if (sessions?.flush !== undefined && agent.session !== undefined) {
      try {
        await sessions.flush(agent.session)
      } catch {
        // The message is published even when the flush fails.
      }
    }
    return { delivered: true }
  }

  registerHistoryChannel(ctx, {
    store,
    config: resolved,
    now: () => Date.now(),
    reflection,
    datatableRowStruct,
    deliverPrompt,
    localizeTexts: (keys, culture, signal) => translations.texts(keys, culture, signal),
    // The panel polls every 4 s; identity is cached for ~10 s so the poll is
    // not an RC round trip, while a restarted editor's new PID still appears
    // within two polls.
    editor: editorInfo,
    toolchain,
  })

  const requirement = new EditorAutomationRequirement(client)
  registerTools(ctx, {
    client,
    reflection,
    store,
    config: resolved,
    now: () => Date.now(),
    warn: line => { ctx.logger.warn(line) },
    ensureEditor: () => requirement.ensure(),
    editorIdentity: () => editorInfo.resolve(),
    insight,
  })

  // The gate is a tools/pre-execute listener, not a tool body callback: DSH's
  // own pipeline resolves `ask` through ctx.approval, so the session's approval
  // policy, browser popup, audit pair, and fail-closed handling all stay owned
  // by the harness rather than this plugin.
  if (resolved.writeApproval) registerWriteApproval(ctx)

  // Advisory liveness probe at mount: puts the answer in the host log without
  // ever being able to fail the mount or delay a tool call. A missing editor is
  // normal (the user may start it later), so a failure is a debug line, not a
  // warning that implies something is broken.
  if (resolved.preflight) {
    void client.ping().then(
      value => {
        ctx.logger.info(`dsh-unreal: EditorAutomation answered "${value}" at ${client.origin}`)
      },
      (error: unknown) => {
        ctx.logger.debug(
          `dsh-unreal: EditorAutomation is not reachable at ${client.origin} yet (${error instanceof Error ? error.message : String(error)})`,
        )
      },
    )
  }
}
