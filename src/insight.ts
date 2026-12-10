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

/** Top-level command groups the CLI documents. */
export const INSIGHT_GROUPS = [
  'info',
  'frames',
  'cpu',
  'gpu',
  'rhi',
  'anim',
  'slate',
  'io',
  'net',
  'niagara',
  'physics',
  'shaders',
  'threads',
  'tasks',
  'loadtime',
  'gc',
  'counters',
  'memory',
] as const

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
    let json: unknown
    let parseError: string | undefined
    const text = outcome.stdout.trim()
    if (text !== '') {
      try {
        json = JSON.parse(text)
      } catch (error: unknown) {
        parseError = error instanceof Error ? error.message : String(error)
      }
    }
    return {
      ok: outcome.exitCode === 0,
      exitCode: outcome.exitCode,
      stdout: outcome.stdout,
      stderr: outcome.stderr,
      ...(json === undefined ? {} : { json }),
      ...(parseError === undefined ? {} : { parseError }),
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
