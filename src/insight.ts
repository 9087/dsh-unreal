/**
 * Host-side runner for the InsightCli executable.
 *
 * InsightCli is a standalone console Program (not a UE plugin): it takes a
 * `.utrace` path followed by a `<group> <action>` command and prints a JSON
 * envelope. These tools locate the built executable in the connected project
 * (`<Project>/Binaries/Win64/InsightCli.exe`), then in the connected engine
 * (`<Engine>/Binaries/Win64/InsightCli.exe`), run one command and return its
 * stdout plus the parsed JSON.
 *
 * No shell is involved: arguments travel as an array, the trace path is passed
 * verbatim, and the group allowlist keeps an accidental command from being
 * anything the CLI does not document.
 *
 * @module dsh-unreal/insight
 */

import { execFile } from 'node:child_process'
import { lstat } from 'node:fs/promises'
import { join } from 'node:path'

/** One option a command group accepts (camelCase tool argument → CLI flag). */
export const INSIGHT_OPTION_FLAGS = {
  limit: '--limit',
  frameIndex: '--frame-index',
  frameRange: '--frame-range',
  breakdown: '--breakdown',
  timeStart: '--time-start',
  timeEnd: '--time-end',
  thread: '--thread',
  view: '--view',
  by: '--by',
  pass: '--pass',
  actor: '--actor',
  system: '--system',
  name: '--name',
  keyword: '--keyword',
  window: '--window',
  t1: '--t1',
  t2: '--t2',
  depth: '--depth',
  top: '--top',
} as const

/** One option name the group tools understand. */
export type InsightOptionName = keyof typeof INSIGHT_OPTION_FLAGS

/** One command group, its actions and the options its commands accept. */
export interface InsightGroupSpec {
  /** The CLI group token, e.g. `cpu`. */
  readonly group: string
  /** Documented actions in the group. */
  readonly actions: readonly string[]
  /** Shared options the group's commands accept. */
  readonly options: readonly InsightOptionName[]
  /** One-line description for the tool description. */
  readonly summary: string
}

/** The documented command surface, one entry per group. */
export const INSIGHT_GROUP_SPECS: readonly InsightGroupSpec[] = [
  { group: 'info', actions: ['summary', 'channels', 'capabilities'], options: [], summary: 'trace/session metadata and trace channels' },
  { group: 'frames', actions: ['summary', 'slowest', 'detail'], options: ['limit', 'frameIndex', 'frameRange', 'breakdown'], summary: 'frame budget and slow-frame ranking' },
  { group: 'cpu', actions: ['top', 'stack', 'hot-functions'], options: ['thread', 'limit', 'frameIndex', 'view'], summary: 'CPU scope and function hotspots' },
  { group: 'gpu', actions: ['top', 'pass-detail', 'passes'], options: ['frameIndex', 'limit', 'pass'], summary: 'GPU pass costs and details' },
  { group: 'rhi', actions: ['summary', 'drawcalls', 'top-materials', 'top-meshes'], options: ['frameIndex', 'limit'], summary: 'RHI drawcall and resource hotspots' },
  { group: 'slate', actions: ['top-widgets', 'paint-cost', 'invalidation-rate'], options: ['by', 'limit', 'timeStart', 'timeEnd'], summary: 'Slate/UMG widget costs' },
  { group: 'anim', actions: ['top-actors', 'graph', 'skinning'], options: ['actor', 'limit'], summary: 'animation actor, graph and skinning costs' },
  { group: 'io', actions: ['summary', 'slowest-reads', 'top-files'], options: ['limit'], summary: 'file I/O reads and hotspots' },
  { group: 'net', actions: ['summary', 'top-actors', 'top-rpcs', 'bandwidth-series'], options: ['limit', 'timeStart', 'timeEnd'], summary: 'network traffic and RPC hotspots' },
  { group: 'niagara', actions: ['top-systems', 'emitter-cost'], options: ['system', 'limit'], summary: 'Niagara system and emitter costs' },
  { group: 'physics', actions: ['summary', 'solver-stages', 'top-bodies'], options: ['frameIndex', 'limit'], summary: 'physics solver stages and bodies' },
  { group: 'shaders', actions: ['compile-events', 'pso-cache-misses'], options: ['limit'], summary: 'shader compile events and PSO misses' },
  { group: 'threads', actions: ['waits', 'wait-chain'], options: ['thread', 'depth', 'timeStart', 'timeEnd'], summary: 'thread waits and wait chains' },
  { group: 'tasks', actions: ['top', 'critical-path'], options: ['frameIndex', 'top', 'limit'], summary: 'task graph hotspots and critical path' },
  { group: 'symbols', actions: ['resolve'], options: ['name'], summary: 'symbol resolution' },
  { group: 'counters', actions: ['list', 'series', 'stats'], options: ['name', 'timeStart', 'timeEnd'], summary: 'counter catalog, series and statistics' },
  { group: 'memory', actions: ['summary', 'peak', 'series', 'tags', 'alloc-top', 'diff', 'leak-suspect'], options: ['by', 'limit', 'window', 't1', 't2'], summary: 'memory tags, allocations and leak suspects' },
  { group: 'marks', actions: ['search', 'around'], options: ['keyword', 'timeStart', 'timeEnd'], summary: 'trace marks by keyword or time' },
  { group: 'loadtime', actions: ['summary', 'packages', 'slowest', 'timeline'], options: ['limit', 'timeStart', 'timeEnd'], summary: 'asset load times and packages' },
  { group: 'gc', actions: ['summary', 'events', 'longest'], options: ['limit'], summary: 'garbage collection events' },
]

/** Top-level command groups the CLI documents. */
export const INSIGHT_GROUPS: readonly string[] = INSIGHT_GROUP_SPECS.map(spec => spec.group)

/**
 * Build one group command's argument list from the tool arguments.
 *
 * @param group - the CLI group token.
 * @param action - the group action.
 * @param values - provided tool arguments keyed by option name.
 * @returns the arguments after the trace path.
 */
export function buildInsightGroupArgs(
  group: string,
  action: string,
  values: Partial<Record<InsightOptionName, unknown>>,
): string[] {
  const args = [group, action]
  for (const [name, flag] of Object.entries(INSIGHT_OPTION_FLAGS) as Array<[InsightOptionName, string]>) {
    const value = values[name]
    if (value === undefined || value === null || value === '') continue
    args.push(flag, String(value))
  }
  return args
}

/** One located executable. */
export interface InsightExecutable {
  /** Absolute path to the executable. */
  readonly path: string
  /** Where it was found. */
  readonly source: 'project' | 'engine' | 'override'
}

/** One finished run. */
export interface InsightRunResult {
  /** True for exit code 0. */
  readonly ok: boolean
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
  /** The parsed JSON envelope, when stdout parses. */
  readonly json?: unknown
  /** Why the JSON parse failed, when it did. */
  readonly parseError?: string
}

/** What the runner needs from the host. */
export interface InsightRunnerDeps {
  /** The connected project directory, or `undefined` when no editor answered. */
  readonly projectDir: () => Promise<string | undefined>
  /** The connected engine root, or `undefined` when it cannot be resolved. */
  readonly engineDir: () => Promise<string | undefined>
  /** Run one executable; replaceable in tests. */
  readonly exec?: ((exe: string, args: readonly string[], signal?: AbortSignal) => Promise<{ exitCode: number; stdout: string; stderr: string }>) | undefined
  /** Whether a file exists; replaceable in tests. */
  readonly fileExists?: ((path: string) => Promise<boolean>) | undefined
}

/**
 * Validate one CLI argument list.
 *
 * The first argument selects a documented group (or `--help`/`--version`); the
 * rest are option words and values. A newline/null is refused outright so one
 * command can never smuggle a second line into a batch run.
 *
 * @param args - the arguments after the trace path.
 * @returns an error message, or `undefined` when the list is usable.
 */
export function validateInsightArgs(args: readonly string[]): string | undefined {
  const first = args[0]
  if (first === undefined || first.trim() === '') return 'Pass a command group, e.g. "frames summary".'
  if (first === '--help' || first === '--version') return undefined
  if (!(INSIGHT_GROUPS as readonly string[]).includes(first)) {
    return `"${first}" is not an InsightCli command group. Use one of: ${INSIGHT_GROUPS.join(', ')}.`
  }
  for (const argument of args) {
    if (argument.includes('\n') || argument.includes('\0')) return 'Arguments must be single-line text.'
    if (argument.length > 400) return 'One argument is longer than 400 characters.'
  }
  return undefined
}

/** Default execution: `execFile` with a bounded budget, no shell. */
async function execFileDefault(
  exe: string,
  args: readonly string[],
  signal?: AbortSignal,
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  return await new Promise((resolvePromise, rejectPromise) => {
    execFile(exe, [...args], {
      timeout: 120_000,
      windowsHide: true,
      maxBuffer: 32 * 1024 * 1024,
      signal,
    }, (error, stdout, stderr) => {
      if (error !== null && typeof (error as { code?: unknown }).code === 'number') {
        resolvePromise({ exitCode: (error as { code: number }).code, stdout, stderr })
        return
      }
      if (error !== null) {
        rejectPromise(error)
        return
      }
      resolvePromise({ exitCode: 0, stdout, stderr })
    })
  })
}

/**
 * Parse the JSON envelope out of one CLI stdout.
 *
 * The Program is a UE console app, so engine log lines can precede the JSON on
 * stdout (warnings from TraceServices, cache notices). The envelope itself is
 * pretty-printed, so it is located as the first line that opens an object or
 * array and parsed from there.
 *
 * @param stdout - the process stdout.
 * @returns the parsed value and a parse error, when any.
 */
export function parseInsightOutput(stdout: string): { value?: unknown; error?: string } {
  const text = stdout.trim()
  if (text === '') return { error: 'InsightCli printed nothing.' }
  const direct = parseJson(text)
  if (direct.value !== undefined) return direct
  const lines = stdout.split(/\r?\n/u)
  for (let index = 0; index < lines.length; index += 1) {
    const line = (lines[index] ?? '').trimStart()
    if (!line.startsWith('{') && !line.startsWith('[')) continue
    const candidate = parseJson(lines.slice(index).join('\n'))
    if (candidate.value !== undefined) return candidate
  }
  return { error: 'The output is not a JSON envelope (log lines only?).' }
}

/** Parse one JSON text, repairing the CLI's non-finite numbers to null. */
function parseJson(text: string): { value?: unknown; error?: string } {
  try {
    return { value: JSON.parse(text) }
  } catch {
    // Fall through to the repair pass.
  }
  const repaired = text
    // `inf`/`-inf`/`nan` are not JSON: an open last frame reports them.
    .replace(/([[,:]\s*)(-?inf(?:inity)?|nan)(\s*[,\]}])/giu, '$1null$3')
    .replace(/([[,:]\s*)(-?inf(?:inity)?|nan)\s*$/gimu, '$1null')
  try {
    return { value: JSON.parse(repaired) }
  } catch (error: unknown) {
    return { error: error instanceof Error ? error.message : String(error) }
  }
}

/** Run one InsightCli command. */
export class InsightCli {
  private readonly deps: InsightRunnerDeps

  /**
   * @param deps - project/engine directories and the replaceable process runner.
   */
  constructor(deps: InsightRunnerDeps) {
    this.deps = deps
  }

  /** Locate the executable, project first, then engine. */
  async locate(override?: string): Promise<InsightExecutable | undefined> {
    if (override !== undefined && override.trim() !== '') {
      const path = override.trim()
      return await this.exists(path) ? { path, source: 'override' } : undefined
    }
    const candidates: Array<{ root: string | undefined; source: 'project' | 'engine' }> = [
      { root: await this.deps.projectDir().catch(() => undefined), source: 'project' },
      { root: await this.deps.engineDir().catch(() => undefined), source: 'engine' },
    ]
    for (const candidate of candidates) {
      if (candidate.root === undefined || candidate.root === '') continue
      const path = join(candidate.root, 'Binaries', 'Win64', 'InsightCli.exe')
      if (await this.exists(path)) return { path, source: candidate.source }
    }
    return undefined
  }

  /**
   * Run one command.
   *
   * @param executable - the executable path.
   * @param trace - the `.utrace`/`.trace` input path.
   * @param args - validated arguments after the trace path.
   * @param signal - caller cancellation.
   * @returns the process outcome and the parsed JSON, when it parses.
   */
  async run(
    executable: string,
    trace: string,
    args: readonly string[],
    signal?: AbortSignal,
  ): Promise<InsightRunResult> {
    const exec = this.deps.exec ?? execFileDefault
    const outcome = await exec(executable, [trace, ...args], signal)
    const parsed = parseInsightOutput(outcome.stdout)
    return {
      ok: outcome.exitCode === 0,
      exitCode: outcome.exitCode,
      stdout: outcome.stdout,
      stderr: outcome.stderr,
      ...(parsed.value === undefined ? {} : { json: parsed.value }),
      ...(parsed.error === undefined ? {} : { parseError: parsed.error }),
    }
  }

  /** Whether one path exists (injectable for tests). */
  private async exists(path: string): Promise<boolean> {
    if (this.deps.fileExists !== undefined) return await this.deps.fileExists(path).catch(() => false)
    try {
      const info = await lstat(path)
      return info.isFile()
    } catch {
      return false
    }
  }
}
