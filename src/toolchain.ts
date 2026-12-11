/**
 * Detection of the EditorAutomation plugin installed in the connected project.
 *
 * The panel wants one question answered: "is the plugin the editor is driving
 * installed here, is it the newest commit, and does the working copy have local
 * edits?" Everything below is read-only: it never pulls, builds, or restarts
 * anything — the panel turns a status into a conversation message and the agent
 * does the work.
 *
 * Detection is best-effort by construction. The editor may be unreachable, the
 * project may hold a plain copy instead of a git checkout, and GitHub may be
 * offline; each of those degrades to an explicit status instead of an error.
 *
 * @module dsh-unreal/toolchain
 */

import { execFile } from 'node:child_process'
import { lstat, readFile, readdir, readlink } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'

import type { EditorInfoView } from './kit/reflection.ts'
import { isAbsolutePath } from './paths.ts'

const execFileAsync = promisify(execFile)

/** Where the plugin's source lives. */
export const AUTOMATION_REPO_URL = 'https://github.com/9087/EditorAutomation.git'

/** The GitHub `owner/name` slug the update check reads. */
export const AUTOMATION_REPO_SLUG = '9087/EditorAutomation'

/** Branch the install/update flow tracks. */
export const AUTOMATION_REF = 'main'

/** Directory name the plugin is installed under inside `<Project>/Plugins`. */
export const PLUGIN_DIR_NAME = 'EditorAutomation'

/** Directory name of the InsightCore dependency plugin under `<Project>/Plugins`. */
export const INSIGHT_CORE_DIR_NAME = 'InsightCore'

/** Repository the InsightCore dependency is installed from. */
export const INSIGHT_REPO_URL = 'https://github.com/9087/InsightCli.git'

/** Branch the InsightCore dependency tracks. */
export const INSIGHT_REF = 'main'

/** The GitHub `owner/name` slug the InsightCore update check reads. */
export const INSIGHT_REPO_SLUG = '9087/InsightCli'

/** One entry in the banner's repository list. */
export type ToolchainComponentId = 'editor-automation'

/** What kind of thing a component is. */
export type ToolchainComponentKind = 'ue-plugin'

/**
 * A plugin EditorAutomation depends on, installed next to it.
 *
 * Dependencies are not managed on their own: they are installed as part of the
 * plugin's install/update flow, so the panel only reports where they are.
 */
export interface ToolchainDependencyStatus {
  /** Stable identity the client localizes. */
  readonly id: 'insight-core'
  /** Plugin name. */
  readonly name: string
  /** Repository the dependency is installed from. */
  readonly repoUrl: string
  /** Tracked branch. */
  readonly ref: string
  /** Whether the plugin directory exists. */
  readonly installed: boolean
  /** Absolute plugin directory. */
  readonly installPath?: string | undefined
  /** How the directory is installed, when it exists. */
  readonly mode?: ToolchainInstallMode | undefined
  /** Local commit, when the directory is a readable checkout. */
  readonly localCommit?: string | undefined
  /** Local branch, when known. */
  readonly localBranch?: string | undefined
  /** Whether the checkout uses a sparse working tree (plugin-only files). */
  readonly sparse?: boolean | undefined
  /** Repository-relative directories kept by the sparse working tree. */
  readonly sparsePaths?: readonly string[] | undefined
  /** Newest commit of the tracked branch, when GitHub answered. */
  readonly remoteCommit?: string | undefined
  /** Whether the tracked component still requires this dependency. */
  readonly required?: boolean | undefined
  /** The message the uninstall action sends, when nothing requires it. */
  readonly uninstallPrompt?: string | undefined
  /** Whether the checkout is behind the tracked branch. */
  readonly updateAvailable?: boolean | undefined
  /** The message the update action sends, when an update is available. */
  readonly prompt?: string | undefined
}

/** One repository entry the banner lists. */
export interface ToolchainComponentStatus {
  /** Stable identity the client localizes. */
  readonly id: ToolchainComponentId
  /** Plugin or external program. */
  readonly kind: ToolchainComponentKind
  /** What the item's status line says. */
  readonly state: ToolchainState
  /** Repository the item tracks. */
  readonly repoUrl: string
  /** Tracked branch. */
  readonly ref: string
  /** Where the component is installed, when known. */
  readonly installPath?: string | undefined
  /** Whether that install belongs to the project or to the engine. */
  readonly location?: ToolchainInstallLocation | undefined
  /** Whether this copy is the panel's to install/update/uninstall. */
  readonly managed?: boolean | undefined
  /** How the installation is laid out, when known. */
  readonly mode?: ToolchainInstallMode | undefined
  /** Local commit, when the installation is a git checkout. */
  readonly localCommit?: string | undefined
  /** Local branch, when known. */
  readonly localBranch?: string | undefined
  /** Newest commit of the tracked ref. */
  readonly remoteCommit?: string | undefined
  /** Modified/untracked files in the checkout. */
  readonly dirtyFiles: number
  /** Project plugins whose descriptor declares a dependency on this plugin. */
  readonly referencedBy?: readonly string[] | undefined
  /** The message the item's action button sends, when it has one. */
  readonly prompt?: string | undefined
  /** The message the item's uninstall action sends, when uninstalling is meaningful. */
  readonly uninstallPrompt?: string | undefined
}

/** Everything the banner renders for one connected project. */
export interface ToolchainReport {
  /** Whether an editor/Remote Control answered. */
  readonly connected: boolean
  /** Absolute project directory, when known. */
  readonly projectDir?: string | undefined
  /** Project name, when known. */
  readonly projectName?: string | undefined
  /** Engine version, when known. */
  readonly engineVersion?: string | undefined
  /** Host time the report was computed. */
  readonly checkedAt: number
  /** One item per tracked repository. */
  readonly components: readonly ToolchainComponentStatus[]
  /** Plugins the tracked component depends on, installed next to it. */
  readonly dependency?: ToolchainDependencyStatus | undefined
  /** The engine plugin Remote Control depends on, which ships with the engine. */
  readonly remoteControl?: ToolchainRemoteControlStatus | undefined
}

/**
 * RemoteControl's enable state.
 *
 * The plugin ships with the engine, so there is nothing to install: the only
 * action is enabling it in the project descriptor.
 */
export interface ToolchainRemoteControlStatus {
  /** Whether the project enables it. */
  readonly enabled: boolean
  /** The project descriptor the check read, when the project is known. */
  readonly descriptor?: string | undefined
  /** The message the Enable action sends, when enabling is needed. */
  readonly prompt?: string | undefined
  /** The message the Disable action sends, when disabling is possible. */
  readonly disablePrompt?: string | undefined
}

/** How the plugin is installed in the project. */
export type ToolchainInstallMode = 'git' | 'junction' | 'copy' | 'missing'

/** Whether an installation belongs to the connected project or to its engine. */
export type ToolchainInstallLocation = 'project' | 'engine'

/** What the panel can say about the installation. */
export type ToolchainState =
  /** No editor answered, so no project could be inferred. */
  | 'disconnected'
  /** The connected project has no `<Project>/Plugins/EditorAutomation`. */
  | 'not-installed'
  /** Installed, but the version cannot be determined (plain copy). */
  | 'unknown'
  /** Installed at the tracked ref's newest commit, no local edits. */
  | 'current'
  /** Installed checkout is behind the tracked ref. */
  | 'update-available'
  /** Installed at the newest commit but the working copy has local edits. */
  | 'local-changes'

/** The read-only toolchain status the panel renders. */
export interface ToolchainStatus {
  /** What the panel should say. */
  readonly state: ToolchainState
  /** Whether an editor answered and a project was inferred. */
  readonly connected: boolean
  /**
   * Whether this copy is the panel's to manage: the project's own
   * `Plugins/EditorAutomation`. Engine and Marketplace copies are detected and
   * displayed, but installing over them or removing them is not offered.
   */
  readonly managed?: boolean | undefined
  /** Absolute project directory reported by the editor. */
  readonly projectDir?: string | undefined
  /** Project name (the `.uproject` base name). */
  readonly projectName?: string | undefined
  /** Engine version the editor reported. */
  readonly engineVersion?: string | undefined
  /** Where the plugin/Program installation lives on disk. */
  readonly installPath?: string | undefined
  /** Whether that install belongs to the project or to the engine. */
  readonly location?: ToolchainInstallLocation | undefined
  /** How the plugin directory is installed. */
  readonly mode: ToolchainInstallMode
  /** Local commit, when the installation is a git checkout (or a junction into one). */
  readonly localCommit?: string | undefined
  /** Local branch, when known. */
  readonly localBranch?: string | undefined
  /** Number of modified/untracked files in the checkout. */
  readonly dirtyFiles: number
  /** Project plugins whose descriptor declares a dependency on this plugin. */
  readonly referencedBy?: readonly string[] | undefined
  /** Newest commit of the tracked ref, when GitHub answered. */
  readonly remoteCommit?: string | undefined
  /** Tracked source repository. */
  readonly repoUrl: string
  /** Tracked branch. */
  readonly ref: string
  /** Host time the status was computed. */
  readonly checkedAt: number
}

/** Whether one absolute path lives inside another (Windows case-insensitive). */
function inside(root: string, target: string): boolean {
  const normalize = (value: string): string => value.replace(/\\/gu, '/').replace(/\/+$/u, '').toLowerCase()
  const base = normalize(root)
  const path = normalize(target)
  return path === base || path.startsWith(`${base}/`)
}

/** Project identity the probe can infer without EditorAutomation. */
export type ProjectInfoView = Pick<EditorInfoView, 'projectDir' | 'projectName' | 'engineVersion'>

/** What the probe needs from the outside world; every member is replaceable in tests. */
export interface ToolchainProbeDeps {
  /** Editor identity, or `undefined` when no editor answered. */
  readonly getEditorInfo: (signal?: AbortSignal) => Promise<ProjectInfoView | undefined>
  /**
   * Project identity through plain Remote Control engine functions.
   *
   * `GetEditorInfo` belongs to EditorAutomation, so it answers only when that
   * plugin is installed — exactly the case the install button must handle. The
   * fallback asks the engine itself (`BlueprintPathsLibrary.ProjectDir`), which
   * needs only Remote Control, and is therefore the only way to learn the
   * project path while the plugin is missing.
   */
  readonly probeProjectInfo?: ((signal?: AbortSignal) => Promise<ProjectInfoView | undefined>) | undefined
  /** Engine root (BlueprintPathsLibrary.EngineDir), for engine-level programs. */
  readonly engineDir?: ((signal?: AbortSignal) => Promise<string | undefined>) | undefined
  /** Read one text file (used to read a checkout's HEAD without running git). */
  readonly readFile?: ((path: string) => Promise<string | undefined>) | undefined
  /** Run one git command in a directory and resolve its stdout. */
  readonly git?: ((args: readonly string[], cwd: string, signal?: AbortSignal) => Promise<string>) | undefined
  /** Newest commit of the tracked ref, or `undefined` when the check failed. */
  readonly latestCommit?: ((signal?: AbortSignal) => Promise<string | undefined>) | undefined
  /** Newest commit of the InsightCore dependency's tracked ref. */
  readonly latestInsightCommit?: ((signal?: AbortSignal) => Promise<string | undefined>) | undefined
  /** Directory probe. */
  readonly isDirectory?: ((path: string) => Promise<boolean>) | undefined
  /** List one directory's entry names. */
  readonly readdir?: ((path: string) => Promise<readonly string[]>) | undefined
  /** Link target of a junction/symlink, or `undefined` for a real directory. */
  readonly linkTarget?: ((path: string) => Promise<string | undefined>) | undefined
  /** Injected clock. */
  readonly now?: (() => number) | undefined
}

/** Timing knobs; defaults are tuned for a 4 s panel poll. */
export interface ToolchainProbeOptions {
  /** How long an editor identity stays fresh. Default 10 s. */
  readonly editorTtlMs?: number | undefined
  /** How long a GitHub answer stays fresh. Default 120 s. */
  readonly remoteTtlMs?: number | undefined
  /** How long a failed GitHub probe is remembered. Default 60 s. */
  readonly remoteFailureTtlMs?: number | undefined
}

interface Cached<T> {
  readonly at: number
  readonly value: T
  readonly ttlMs: number
}

/**
 * Probe the connected project's EditorAutomation installation.
 *
 * Concurrent callers share one in-flight computation, so the panel's poll never
 * multiplies filesystem or network work.
 */
export class ToolchainProbe {
  private readonly deps: ToolchainProbeDeps
  private readonly now: () => number
  private readonly editorTtlMs: number
  private readonly remoteTtlMs: number
  private readonly remoteFailureTtlMs: number
  private editor: Cached<ProjectInfoView | undefined> | undefined
  private remote: Cached<string | undefined> | undefined
  private insightRemote: Cached<string | undefined> | undefined
  private inflight: Promise<ToolchainStatus> | undefined

  /**
   * @param deps - outside world; every member has a working default.
   * @param options - cache windows.
   */
  constructor(deps: ToolchainProbeDeps, options: ToolchainProbeOptions = {}) {
    this.deps = deps
    this.now = deps.now ?? (() => Date.now())
    this.editorTtlMs = options.editorTtlMs ?? 10_000
    this.remoteTtlMs = options.remoteTtlMs ?? 120_000
    this.remoteFailureTtlMs = options.remoteFailureTtlMs ?? 60_000
  }

  /**
   * The current status. Never rejects: a failed probe is a status, not an error.
   *
   * @param signal - caller cancellation (a poll that was superseded).
   * @returns the status to render.
   */
  async status(signal?: AbortSignal): Promise<ToolchainStatus> {
    if (this.inflight !== undefined) return await this.inflight
    const run = this.compute(signal)
    this.inflight = run
    try {
      return await run
    } finally {
      if (this.inflight === run) this.inflight = undefined
    }
  }

  /**
   * The banner's full report: the connected project plus one item per tracked
   * repository.
   *
   * The EditorAutomation item reuses `status()` (install mode, commits, edits);
   * the InsightCLI item is an external program — it has no project install path,
   * so "installed" means the executable is on PATH and anything further is the
   * agent's business.
   *
   * @param signal - caller cancellation.
   * @returns the report to render.
   */
  async report(signal?: AbortSignal): Promise<ToolchainReport> {
    const editor = await this.status(signal)
    const referencedBy = await this.findReverseDependencies(editor.projectDir)
    const editorComponent: ToolchainComponentStatus = {
      id: 'editor-automation',
      kind: 'ue-plugin',
      state: editor.state,
      repoUrl: editor.repoUrl,
      ref: editor.ref,
      mode: editor.mode,
      dirtyFiles: editor.dirtyFiles,
      ...(editor.installPath === undefined ? {} : { installPath: editor.installPath }),
      ...(editor.location === undefined ? {} : { location: editor.location }),
      ...(editor.managed === undefined ? {} : { managed: editor.managed }),
      ...(editor.localCommit === undefined ? {} : { localCommit: editor.localCommit }),
      ...(editor.localBranch === undefined ? {} : { localBranch: editor.localBranch }),
      ...(editor.remoteCommit === undefined ? {} : { remoteCommit: editor.remoteCommit }),
      ...(referencedBy.length === 0 ? {} : { referencedBy }),
      ...(editor.managed === false ? {} : { prompt: buildToolchainPrompt(editor) }),
    }
    const editorWithUninstall: ToolchainComponentStatus = {
      ...editorComponent,
      ...(editor.managed === false ? {} : { uninstallPrompt: buildUninstallPrompt(editorComponent) }),
    }
    const insightRemote = await this.latestInsightCommit(signal)
    const probedDependency = await this.probeDependency(editor.projectDir, insightRemote)
    // The dependency is only removable while nothing requires it: with the
    // plugin installed (project or engine), removing it would break the plugin.
    const dependencyRequired = editor.state !== 'not-installed'
    const dependency: ToolchainDependencyStatus = {
      ...probedDependency,
      required: dependencyRequired,
      ...(probedDependency.installed && !dependencyRequired
        ? { uninstallPrompt: buildDependencyUninstallPrompt(probedDependency) }
        : {}),
      // The dependency can be installed on its own (the plugin install prompt
      // also installs it, so this is for repairing a half-installed project).
      ...(probedDependency.installed || editor.projectDir === undefined
        ? {}
        : { prompt: buildDependencyInstallPrompt(join(editor.projectDir, 'Plugins', INSIGHT_CORE_DIR_NAME)) }),
    }
    const remoteControl = await this.probeRemoteControl(editor.projectDir, editor.projectName)
    return {
      connected: editor.connected,
      ...(editor.projectDir === undefined ? {} : { projectDir: editor.projectDir }),
      ...(editor.projectName === undefined ? {} : { projectName: editor.projectName }),
      ...(editor.engineVersion === undefined ? {} : { engineVersion: editor.engineVersion }),
      checkedAt: editor.checkedAt,
      components: [editorWithUninstall],
      dependency,
      remoteControl,
    }
  }

  /**
   * Project plugins whose descriptor lists EditorAutomation under `Plugins`.
   *
   * The list feeds the uninstall prompt: removing a plugin another project
   * plugin depends on leaves that plugin unable to load.
   */
  private async findReverseDependencies(projectDir: string | undefined): Promise<readonly string[]> {
    if (projectDir === undefined || projectDir === '') return []
    const pluginsRoot = join(projectDir, 'Plugins')
    const entries = await this.directoryEntries(pluginsRoot).catch(() => [])
    const names: string[] = []
    for (const entry of entries.slice(0, 64)) {
      if (entry === PLUGIN_DIR_NAME) continue
      const pluginDir = join(pluginsRoot, entry)
      const files = await this.directoryEntries(pluginDir).catch(() => [])
      const descriptorName = files.find(file => file.toLowerCase().endsWith('.uplugin'))
      if (descriptorName === undefined) continue
      const raw = await this.readTextFile(join(pluginDir, descriptorName))
      if (raw === undefined) continue
      try {
        const parsed: unknown = JSON.parse(raw)
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) continue
        const dependencies = (parsed as Record<string, unknown>)['Plugins']
        if (!Array.isArray(dependencies)) continue
        const depends = dependencies.some(dependency => {
          if (dependency === null || typeof dependency !== 'object' || Array.isArray(dependency)) return false
          const name = (dependency as Record<string, unknown>)['Name']
          return typeof name === 'string' && name === PLUGIN_DIR_NAME
        })
        if (depends) names.push(entry)
      } catch {
        // An unreadable descriptor is not a reverse dependency.
      }
    }
    return names
  }

  /** List one directory's entry names, or an empty list. */
  private async directoryEntries(path: string): Promise<readonly string[]> {
    if (this.deps.readdir !== undefined) return await this.deps.readdir(path)
    try {
      return await readdir(path)
    } catch {
      return []
    }
  }

  /**
   * Read the project descriptor and report whether RemoteControl is enabled.
   *
   * RemoteControl is an engine plugin, so "installing" it would be misleading:
   * the project only has to list it in `Plugins`.
   */
  private async probeRemoteControl(projectDir: string | undefined, projectName: string | undefined): Promise<ToolchainRemoteControlStatus> {
    if (projectDir === undefined || projectDir === '') return { enabled: false }
    const name = projectName !== undefined && projectName !== ''
      ? projectName
      : projectDir.replace(/[\\/]+$/u, '').split(/[\\/]/u).pop() ?? ''
    if (name === '') return { enabled: false }
    const descriptor = join(projectDir, `${name}.uproject`)
    const raw = await this.readTextFile(descriptor)
    if (raw === undefined) return { enabled: false, descriptor }
    let enabled = false
    try {
      const parsed: unknown = JSON.parse(raw)
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const plugins = (parsed as Record<string, unknown>)['Plugins']
        if (Array.isArray(plugins)) {
          for (const entry of plugins) {
            if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) continue
            const record = entry as Record<string, unknown>
            const pluginName = record['Name']
            if (typeof pluginName !== 'string' || pluginName.toLowerCase() !== 'remotecontrol') continue
            enabled = record['Enabled'] !== false
            break
          }
        }
      }
    } catch {
      return { enabled: false, descriptor }
    }
    if (enabled) return { enabled: true, descriptor, disablePrompt: buildRemoteControlDisablePrompt(descriptor) }
    return { enabled: false, descriptor, prompt: buildRemoteControlPrompt(descriptor) }
  }

  /** Newest InsightCore commit, cached like the plugin's. */
  private async latestInsightCommit(signal?: AbortSignal): Promise<string | undefined> {
    const now = this.now()
    if (this.insightRemote !== undefined && now - this.insightRemote.at < this.insightRemote.ttlMs) return this.insightRemote.value
    const latest = this.deps.latestInsightCommit
    if (latest === undefined) return undefined
    const value = await latest(signal).catch(() => undefined)
    this.insightRemote = { at: now, value, ttlMs: value === undefined ? this.remoteFailureTtlMs : this.remoteTtlMs }
    return value
  }

  /** Locate the InsightCore dependency plugin and read its checkout identity. */
  private async probeDependency(projectDir: string | undefined, remoteCommit: string | undefined): Promise<ToolchainDependencyStatus> {
    const base: ToolchainDependencyStatus = {
      id: 'insight-core',
      name: 'InsightCore',
      repoUrl: INSIGHT_REPO_URL,
      ref: INSIGHT_REF,
      installed: false,
    }
    if (projectDir === undefined || projectDir === '') return base
    const installPath = join(projectDir, 'Plugins', INSIGHT_CORE_DIR_NAME)
    if (!(await this.directoryExists(installPath))) return base

    const linkTarget = await this.linkOf(installPath)
    const gitDirExists = await this.directoryExists(join(installPath, '.git'))
    const mode: ToolchainInstallMode = linkTarget !== undefined ? 'junction' : gitDirExists ? 'git' : 'copy'
    let localCommit: string | undefined
    let localBranch: string | undefined
    const git = this.gitRunner()
    if (git !== undefined && mode !== 'copy') {
      try { localCommit = (await git(['rev-parse', 'HEAD'], installPath)).trim() } catch { localCommit = undefined }
      try { localBranch = (await git(['rev-parse', '--abbrev-ref', 'HEAD'], installPath)).trim() } catch { localBranch = undefined }
    }
    if (localCommit === undefined && mode !== 'copy') {
      const head = await this.readHeadWithoutGit(installPath).catch(() => undefined)
      if (head?.commit !== undefined) {
        localCommit = head.commit
        localBranch = head.branch ?? localBranch
      }
    }
    // A sparse checkout keeps only the plugin files; report that explicitly
    // because it is the recommended layout for this dependency.
    let sparse: boolean | undefined
    let sparsePaths: string[] | undefined
    if (mode !== 'copy') {
      if (git !== undefined) {
        try { sparse = (await git(['config', '--bool', 'core.sparseCheckout'], installPath)).trim() === 'true' } catch { sparse = undefined }
        if (sparse === true) {
          try {
            sparsePaths = (await git(['sparse-checkout', 'list'], installPath))
              .split(/\r?\n/u)
              .map(line => line.trim())
              .filter(line => line !== '')
          } catch {
            sparsePaths = undefined
          }
        }
      }
      if (sparse === undefined) sparse = await this.fileExistsViaRead(join(installPath, '.git', 'info', 'sparse-checkout'))
      if (sparse === true && sparsePaths === undefined) {
        sparsePaths = await this.sparsePathsFromFile(join(installPath, '.git', 'info', 'sparse-checkout'))
      }
    }
    const updateAvailable = localCommit !== undefined && remoteCommit !== undefined && localCommit !== remoteCommit
    const status: ToolchainDependencyStatus = {
      ...base,
      installed: true,
      installPath,
      mode,
      ...(localCommit === undefined ? {} : { localCommit }),
      ...(localBranch === undefined || localBranch === '' ? {} : { localBranch }),
      ...(sparse === undefined ? {} : { sparse }),
      ...(sparsePaths === undefined ? {} : { sparsePaths }),
      ...(remoteCommit === undefined ? {} : { remoteCommit }),
      ...(updateAvailable ? { updateAvailable: true } : {}),
    }
    const prompt = status.updateAvailable === true ? buildDependencyPrompt(status) : undefined
    return prompt === undefined ? status : { ...status, prompt }
  }

  /** The engine root, when the connected editor can name it. */
  private async engineDirValue(signal?: AbortSignal): Promise<string | undefined> {
    if (this.deps.engineDir === undefined) return undefined
    return await this.deps.engineDir(signal).catch(() => undefined)
  }

  /**
   * Repository-relative directories from a sparse-checkout file.
   *
   * Cone-mode files list `/Dir/` entries plus root markers (a `/*` include and
   * `!` excludes); older pattern files list include/exclude patterns, which are
   * reported verbatim.
   */
  private async sparsePathsFromFile(path: string): Promise<string[] | undefined> {
    const text = await this.readTextFile(path)
    if (text === undefined) return undefined
    const directories: string[] = []
    for (const line of text.split(/\r?\n/u)) {
      const trimmed = line.trim()
      if (trimmed === '' || trimmed === '/*' || trimmed.startsWith('!')) continue
      const relative = trimmed.replace(/^\//u, '').replace(/\/$/u, '')
      if (relative !== '' && !relative.includes('*')) directories.push(relative)
    }
    return directories.length === 0 ? undefined : directories
  }

  /** Whether one text file can be read (used for the sparse-checkout marker). */
  private async fileExistsViaRead(path: string): Promise<boolean> {
    return (await this.readTextFile(path)) !== undefined
  }

  /** Read one file as text, or `undefined`. */
  private async readTextFile(path: string): Promise<string | undefined> {
    if (this.deps.readFile !== undefined) return await this.deps.readFile(path).catch(() => undefined)
    try {
      return await readFile(path, 'utf8')
    } catch {
      return undefined
    }
  }

  /**
   * Read a checkout's HEAD without running git.
   *
   * The host may not have `git` on its PATH (for instance when the harness was
   * launched from a GUI), so a project checkout would otherwise show no commit
   * at all. HEAD plus the ref file (or packed-refs) answer the same question.
   */
  private async readHeadWithoutGit(installPath: string): Promise<{ commit?: string; branch?: string } | undefined> {
    let gitDir = join(installPath, '.git')
    const dotGit = await this.readTextFile(gitDir)
    if (dotGit !== undefined) {
      const match = /^gitdir:\s*(.+)$/mu.exec(dotGit.trim())
      if (match?.[1] !== undefined) {
        gitDir = isAbsolutePath(match[1].trim()) ? match[1].trim() : join(installPath, match[1].trim())
      }
    }
    const head = await this.readTextFile(join(gitDir, 'HEAD'))
    if (head === undefined) return undefined
    const trimmed = head.trim()
    const refMatch = /^ref:\s*(.+)$/u.exec(trimmed)
    if (refMatch?.[1] === undefined) {
      return /^[0-9a-f]{7,64}$/iu.test(trimmed) ? { commit: trimmed } : undefined
    }
    const ref = refMatch[1].trim()
    const branch = ref.replace(/^refs\/heads\//u, '')
    const direct = (await this.readTextFile(join(gitDir, ref)))?.trim()
    if (direct !== undefined && /^[0-9a-f]{7,64}$/iu.test(direct)) return { commit: direct, branch }
    const commonDirText = await this.readTextFile(join(gitDir, 'commondir'))
    const commonDir = commonDirText === undefined
      ? gitDir
      : (isAbsolutePath(commonDirText.trim()) ? commonDirText.trim() : join(gitDir, commonDirText.trim()))
    const packed = await this.readTextFile(join(commonDir, 'packed-refs'))
    if (packed !== undefined) {
      for (const line of packed.split('\n')) {
        const match = /^([0-9a-f]{7,64})\s+(refs\/.+)$/iu.exec(line.trim())
        if (match?.[2] === ref) {
          const commit = match[1]
          if (commit !== undefined) return { commit, branch }
        }
      }
    }
    return { branch }
  }

  /** Compute one status from the individual probes. */
  private async compute(signal?: AbortSignal): Promise<ToolchainStatus> {
    const checkedAt = this.now()
    const editor = await this.editorInfo(signal).catch(() => undefined)
    const base = {
      repoUrl: AUTOMATION_REPO_URL,
      ref: AUTOMATION_REF,
      checkedAt,
    } as const
    if (editor?.projectDir === undefined || editor.projectDir === '') {
      return { ...base, state: 'disconnected', connected: false, mode: 'missing', dirtyFiles: 0 }
    }

    const projectDir = editor.projectDir
    const projectName = editor.projectName ?? projectDir.replace(/[\\/]+$/, '').split(/[\\/]/).pop()
    const engineDir = await this.engineDirValue(signal)
    // A plugin can live in the project or in the engine it runs from; check the
    // project first (the tracked installation the update flow owns), then the
    // engine copies (plain `Plugins` and Marketplace installs).
    const primaryInstallPath = join(projectDir, 'Plugins', PLUGIN_DIR_NAME)
    const candidates: string[] = [
      primaryInstallPath,
      join(projectDir, 'Plugins', 'Marketplace', PLUGIN_DIR_NAME),
    ]
    if (engineDir !== undefined && engineDir !== '') {
      candidates.push(join(engineDir, 'Plugins', PLUGIN_DIR_NAME))
      candidates.push(join(engineDir, 'Plugins', 'Marketplace', PLUGIN_DIR_NAME))
    }
    let installPath = primaryInstallPath
    let installLocation: ToolchainInstallLocation | undefined
    for (const candidate of candidates) {
      if (await this.directoryExists(candidate)) {
        installPath = candidate
        installLocation = inside(projectDir, candidate) ? 'project' : 'engine'
        break
      }
    }
    // Only <Project>/Plugins/EditorAutomation is the panel's own copy. A
    // Marketplace copy (even inside the project) and any engine copy are
    // managed elsewhere, so their actions stay hidden.
    const managed = installLocation === undefined
      ? true
      : installLocation === 'project' && installPath === primaryInstallPath
    const described = {
      ...base,
      connected: true,
      projectDir,
      ...(projectName === undefined || projectName === '' ? {} : { projectName }),
      ...(editor.engineVersion === undefined ? {} : { engineVersion: editor.engineVersion }),
      installPath,
      ...(installLocation === undefined ? {} : { location: installLocation }),
      managed,
    }

    const exists = await this.directoryExists(installPath)
    if (!exists) return { ...described, state: 'not-installed', mode: 'missing', dirtyFiles: 0 }

    const linkTarget = await this.linkOf(installPath)
    const gitDirExists = await this.directoryExists(join(installPath, '.git'))
    const mode: ToolchainInstallMode = linkTarget !== undefined ? 'junction' : gitDirExists ? 'git' : 'copy'

    const git = this.gitRunner()
    let localCommit: string | undefined
    let localBranch: string | undefined
    let dirtyFiles = 0
    if (git !== undefined && mode !== 'copy') {
      try {
        // `git -C` follows a junction, so a linked install reports its target's
        // checkout — which is exactly the checkout the update flow would touch.
        localCommit = (await git(['rev-parse', 'HEAD'], installPath, signal)).trim()
      } catch {
        localCommit = undefined
      }
      try {
        localBranch = (await git(['rev-parse', '--abbrev-ref', 'HEAD'], installPath, signal)).trim()
      } catch {
        localBranch = undefined
      }
      try {
        const status = await git(['status', '--porcelain'], installPath, signal)
        dirtyFiles = status.split('\n').filter(line => line.trim() !== '').length
      } catch {
        dirtyFiles = 0
      }
    }

    if (localCommit === undefined && mode !== 'copy') {
      // git is not necessarily on the host's PATH; HEAD and the ref files still
      // say which commit this checkout is at.
      const head = await this.readHeadWithoutGit(installPath).catch(() => undefined)
      if (head?.commit !== undefined) {
        localCommit = head.commit
        localBranch = head.branch ?? localBranch
      }
    }

    const remoteCommit = await this.latestCommitOfRef(signal).catch(() => undefined)
    const withCommits = {
      ...described,
      mode,
      dirtyFiles,
      ...(localCommit === undefined ? {} : { localCommit }),
      ...(localBranch === undefined || localBranch === '' ? {} : { localBranch }),
      ...(remoteCommit === undefined ? {} : { remoteCommit }),
    }

    if (mode === 'copy') {
      // A copy carries no version identity: it cannot be compared, and the panel
      // asks the agent to convert it to a checkout instead of guessing.
      return { ...withCommits, state: 'unknown' }
    }
    if (localCommit === undefined || remoteCommit === undefined) return { ...withCommits, state: 'unknown' }
    if (localCommit !== remoteCommit) return { ...withCommits, state: 'update-available' }
    return { ...withCommits, state: dirtyFiles > 0 ? 'local-changes' : 'current' }
  }

  /**
   * Editor identity, cached for a short window.
   *
   * EditorAutomation's `GetEditorInfo` is tried first; when it cannot answer
   * (the plugin is not installed, or that older build lacks the function), the
   * plain-Remote-Control engine probe supplies the project path instead, so the
   * banner can still say "not installed" about the right project.
   */
  private async editorInfo(signal?: AbortSignal): Promise<ProjectInfoView | undefined> {
    const now = this.now()
    if (this.editor !== undefined && now - this.editor.at < this.editor.ttlMs) return this.editor.value
    let value = await this.deps.getEditorInfo(signal).catch(() => undefined)
    if ((value?.projectDir ?? '') === '' && this.deps.probeProjectInfo !== undefined) {
      value = await this.deps.probeProjectInfo(signal).catch(() => undefined)
    }
    this.editor = { at: now, value, ttlMs: this.editorTtlMs }
    return value
  }

  /** Newest commit of the tracked ref, cached on both success and failure. */
  private async latestCommitOfRef(signal?: AbortSignal): Promise<string | undefined> {
    const now = this.now()
    if (this.remote !== undefined && now - this.remote.at < this.remote.ttlMs) return this.remote.value
    const latest = this.deps.latestCommit
    if (latest === undefined) return undefined
    const value = await latest(signal).catch(() => undefined)
    this.remote = { at: now, value, ttlMs: value === undefined ? this.remoteFailureTtlMs : this.remoteTtlMs }
    return value
  }

  /** The git runner, defaulting to the real `git` executable. */
  private gitRunner(): ((args: readonly string[], cwd: string, signal?: AbortSignal) => Promise<string>) | undefined {
    if (this.deps.git !== undefined) return this.deps.git
    return async (args, cwd, signal) => {
      const controller = new AbortController()
      const forward = (): void => { controller.abort() }
      signal?.addEventListener('abort', forward, { once: true })
      try {
        const result = await execFileAsync('git', ['-C', cwd, ...args], {
          timeout: 5_000,
          windowsHide: true,
          maxBuffer: 1 << 20,
          signal: controller.signal,
        })
        return result.stdout
      } finally {
        signal?.removeEventListener('abort', forward)
      }
    }
  }

  /** Directory probe with a structural default. */
  private async directoryExists(path: string): Promise<boolean> {
    if (this.deps.isDirectory !== undefined) return await this.deps.isDirectory(path).catch(() => false)
    try {
      const info = await lstat(path)
      return info.isDirectory() || info.isSymbolicLink()
    } catch {
      return false
    }
  }

  /** Link target of a junction/symlink, or `undefined`. */
  private async linkOf(path: string): Promise<string | undefined> {
    if (this.deps.linkTarget !== undefined) return await this.deps.linkTarget(path).catch(() => undefined)
    try {
      const info = await lstat(path)
      if (!info.isSymbolicLink()) return undefined
      return await readlink(path)
    } catch {
      return undefined
    }
  }
}

/**
 * Newest commit of one repository's branch, through the public GitHub API.
 *
 * No token is involved: both repositories are public, the answer is cached for
 * two minutes by the probe, and a failure is a normal "cannot tell" rather than
 * an error.
 *
 * @param slug - GitHub `owner/name`.
 * @param ref - branch name.
 * @param signal - caller cancellation.
 * @returns the commit sha, or `undefined`.
 */
export async function fetchLatestCommit(slug: string, ref: string, signal?: AbortSignal): Promise<string | undefined> {
  const controller = new AbortController()
  const forward = (): void => { controller.abort() }
  signal?.addEventListener('abort', forward, { once: true })
  const timer = setTimeout(() => { controller.abort() }, 5_000)
  try {
    const response = await fetch(`https://api.github.com/repos/${slug}/commits/${ref}`, {
      headers: { accept: 'application/vnd.github+json', 'user-agent': 'dsh-unreal' },
      signal: controller.signal,
    })
    if (!response.ok) return undefined
    const body: unknown = await response.json()
    if (body === null || typeof body !== 'object') return undefined
    const sha = (body as Record<string, unknown>)['sha']
    return typeof sha === 'string' && /^[0-9a-f]{7,64}$/i.test(sha) ? sha : undefined
  } catch {
    return undefined
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', forward)
  }
}

/**
 * Newest commit of the tracked EditorAutomation branch.
 *
 * @param signal - caller cancellation.
 * @returns the commit sha, or `undefined`.
 */
export async function fetchLatestAutomationCommit(signal?: AbortSignal): Promise<string | undefined> {
  return await fetchLatestCommit(AUTOMATION_REPO_SLUG, AUTOMATION_REF, signal)
}

/**
 * Newest commit of the tracked InsightCore branch.
 *
 * @param signal - caller cancellation.
 * @returns the commit sha, or `undefined`.
 */
export async function fetchLatestInsightCommit(signal?: AbortSignal): Promise<string | undefined> {
  return await fetchLatestCommit(INSIGHT_REPO_SLUG, INSIGHT_REF, signal)
}

/**
 * The message the RemoteControl Disable button sends.
 *
 * @param descriptor - the project descriptor that lists the plugin.
 * @returns the prompt.
 */
export function buildRemoteControlDisablePrompt(descriptor: string): string {
  return [
    '[dsh-unreal] 请禁用 RemoteControl 插件。',
    `- 项目描述文件：${descriptor}`,
    '- 注意：禁用后 dsh-unreal 的所有工具都会失效，直到重新启用。',
    '步骤：1) 备份 uproject；2) 把 "Plugins" 数组里 RemoteControl 条目的 Enabled 改成 false（或删除该条目）；3) 关闭编辑器（先 get_dirty_assets / is_pie_running 确认安全）；4) 重新打开编辑器，确认工具链面板显示 Not enabled。每步告诉我结果。',
  ].join('\n')
}

/**
 * The message the RemoteControl Enable button sends.
 *
 * @param descriptor - the project descriptor that must list the plugin.
 * @returns the prompt.
 */
export function buildRemoteControlPrompt(descriptor: string): string {
  return [
    '[dsh-unreal] 请启用 RemoteControl 插件（引擎自带，不需要安装/克隆）。',
    `- 项目描述文件：${descriptor}`,
    '- EditorAutomation 通过 Remote Control 暴露接口，未启用时 dsh-unreal 的工具全部不可用。',
    '步骤：1) 备份 uproject；2) 在 "Plugins" 数组里加入 {"Name": "RemoteControl", "Enabled": true}（已存在但 Enabled 为 false 时改成 true）；3) 关闭编辑器（先 get_dirty_assets / is_pie_running 确认安全）；4) 重新打开编辑器并用 unreal_ping 验证。每步告诉我结果。',
  ].join('\n')
}

/**
 * The message a missing dependency's Install button sends.
 *
 * @param installPath - where the sparse checkout goes.
 * @returns the prompt.
 */
export function buildDependencyInstallPrompt(installPath: string): string {
  return [
    '[dsh-unreal] 请安装依赖插件 InsightCore（EditorAutomation 依赖它；单独安装可以修复半安装状态）。',
    `- 源码仓库：${INSIGHT_REPO_URL}（ref ${INSIGHT_REF}）`,
    `- 安装位置：${installPath}`,
    '- 请用**稀疏检出**安装（仓库里还有 CLI 源码和 78MB 测试 trace，插件不需要）：',
    `  git clone --depth 1 --filter=blob:none --sparse ${INSIGHT_REPO_URL} "${installPath}"`,
    `  git -C "${installPath}" sparse-checkout set Source`,
    '- 完成后关闭并重新打开编辑器，确认工具链面板显示 Installed。每步告诉我结果。',
  ].join('\n')
}

/**
 * The message the dependency's Uninstall button sends (only offered when the
 * tracked plugin is not installed, so nothing requires the dependency).
 *
 * @param dependency - the installed dependency.
 * @returns the prompt, or `undefined` when the directory is unknown.
 */
export function buildDependencyUninstallPrompt(dependency: ToolchainDependencyStatus): string | undefined {
  if (dependency.installPath === undefined) return undefined
  return [
    '[dsh-unreal] 请卸载依赖插件 InsightCore（当前没有插件依赖它）。',
    `- 插件目录：${dependency.installPath}（项目级，只影响当前 uproject）`,
    `- 安装方式：${dependency.mode ?? '未知'}${dependency.sparse === true ? '，sparse checkout' : ''}`,
    '步骤：1) 先 get_dirty_assets / is_pie_running 确认可以关闭编辑器；2) 关闭编辑器；3) 把目录改名成备份（不要直接永久删除），sparse checkout 只删工作区目录本体；4) 重新打开编辑器并确认工具链面板不再显示该依赖。每步告诉我结果。',
  ].join('\n')
}

/**
 * The message the dependency item's Update button sends.
 *
 * The dependency is a sparse checkout, so the update keeps the sparse working
 * tree and only advances the commit; the rebuilt module must match the editor.
 *
 * @param dependency - the dependency status being updated.
 * @returns the prompt, or `undefined` when there is nothing to update.
 */
export function buildDependencyPrompt(dependency: ToolchainDependencyStatus): string | undefined {
  if (dependency.updateAvailable !== true || dependency.installPath === undefined) return undefined
  const local = dependency.localCommit === undefined ? '未知' : dependency.localCommit.slice(0, 12)
  const remote = dependency.remoteCommit === undefined ? '未知' : dependency.remoteCommit.slice(0, 12)
  return [
    '[dsh-unreal] 请更新依赖插件 InsightCore（EditorAutomation 依赖它）。',
    `- 插件目录：${dependency.installPath}（sparse checkout，保持稀疏，不要关闭 sparse）`,
    `- 本地 commit：${local}；远端 ${dependency.ref}：${remote}`,
    `- 源码仓库：${dependency.repoUrl}`,
    '步骤：1) 先确认工作区没有本地修改（git status），有就先备份/提交；2) git fetch origin 后同步到 origin/' + dependency.ref + '（git reset --hard origin/' + dependency.ref + '，或 ff-only merge），保持 sparse-checkout 设置不变；3) 关闭编辑器（先 get_dirty_assets / is_pie_running 确认安全）；4) 用 UBT 编译 <项目>Editor Win64 Development -Project=<uproject>，重新生成 UnrealEditor-InsightCore 模块；5) 重新打开编辑器并用 unreal_ping 验证，然后刷新工具链面板确认状态。每步告诉我结果。',
  ].join('\n')
}

/**
 * The message the panel sends into the conversation when the user asks for an
 * install, an update, or a merge of a copy installation.
 *
 * The agent reads it as an ordinary user request; every fact the detection found
 * is in the text, so the turn can start without re-asking the user.
 *
 * @param status - the status the button was rendered from.
 * @returns the prompt text, or `undefined` for a status that has no action.
 */
export function buildToolchainPrompt(status: ToolchainStatus): string | undefined {
  const where = status.projectName === undefined ? '' : `（${status.projectName}${status.engineVersion === undefined ? '' : `，UE ${status.engineVersion}`}）`
  const repo = `${status.repoUrl}（ref ${status.ref}）`
  if (status.state === 'not-installed' && status.projectDir !== undefined) {
    return [
      '[dsh-unreal] 请安装 EditorAutomation 插件。',
      `- 项目目录：${status.projectDir}${where}`,
      `- 源码仓库：${repo}`,
      `- 目标目录：${status.installPath}（当前不存在）`,
      `- 依赖插件 InsightCore：源码仓库 ${INSIGHT_REPO_URL}（ref ${INSIGHT_REF}），安装到 ${join(status.projectDir, 'Plugins', INSIGHT_CORE_DIR_NAME)}`,
      '  依赖请用**稀疏检出**安装（仓库里还有 CLI 源码和 78MB 测试 trace，插件不需要）：',
      `  git clone --depth 1 --filter=blob:none --sparse ${INSIGHT_REPO_URL} "${join(status.projectDir, 'Plugins', INSIGHT_CORE_DIR_NAME)}"`,
      `  git -C "${join(status.projectDir, 'Plugins', INSIGHT_CORE_DIR_NAME)}" sparse-checkout set Source`,
      '步骤：1) 先按上面命令稀疏安装依赖插件 InsightCore（EditorAutomation 依赖它，缺失会加载失败）；2) 把 EditorAutomation 仓库 clone 到目标目录（保持是 git checkout，不要只拷文件）；3) 在 <uproject> 的 Plugins 数组里加上 {"Name": "EditorAutomation", "Enabled": true}，并确认 "RemoteControl" 也在列表里且 Enabled 不为 false（改之前先备份 uproject），否则编辑器/构建会报 Unable to find plugin 或工具全部不可用；4) 关闭编辑器（先 get_dirty_assets / is_pie_running 确认安全）；5) 用 UBT 编译 <项目>Editor Win64 Development -Project=<uproject>；6) 重新打开编辑器并用 unreal_ping 验证。每步告诉我结果。',
    ].join('\n')
  }
  if (status.state === 'unknown' && status.mode === 'copy') {
    return [
      '[dsh-unreal] 请把 EditorAutomation 的安装方式从"纯拷贝"换成可更新的 git checkout。',
      `- 项目目录：${status.projectDir}${where}`,
      `- 插件目录：${status.installPath}（当前是 copy，无法检测版本）`,
      `- 源码仓库：${repo}`,
      '步骤：1) 先确认插件目录里有没有本地修改，有就先备份/迁移到仓库分支或提交；2) 用仓库 checkout 替换该目录（git clone 或 junction 到统一 checkout，注意 5.5/5.8 的 Binaries 会互相覆盖，跨引擎要分目录）；3) 关闭编辑器后重新编译、重启并 unreal_ping 验证。',
    ].join('\n')
  }

  if (status.state === 'unknown' && status.mode !== 'copy') {
    return [
      '[dsh-unreal] EditorAutomation 已安装，但无法判断版本（远端查询失败或本地 git 不可读），请修复更新检测。',
      `- 项目目录：${status.projectDir}${where}`,
      `- 插件目录：${status.installPath}（mode: ${status.mode}）`,
      `- 源码仓库：${repo}`,
      '步骤：1) 在插件目录执行 git fetch / git status，确认 checkout 与远端是否可用；2) 修复（必要时重新 clone / 设置 upstream）；3) 告诉我当前 commit 与能否检测更新；需要动编辑器/重编时先问我。',
    ].join('\n')
  }
  if (status.state === 'update-available' || status.state === 'local-changes') {
    const local = status.localCommit === undefined ? '未知' : status.localCommit.slice(0, 12)
    const remote = status.remoteCommit === undefined ? '未知' : status.remoteCommit.slice(0, 12)
    const dirty = status.dirtyFiles > 0 ? `有本地未提交修改（${String(status.dirtyFiles)} 个文件），合并时不要丢改动` : '工作区干净'
    return [
      status.state === 'update-available'
        ? '[dsh-unreal] 请更新 EditorAutomation 插件。'
        : '[dsh-unreal] EditorAutomation 工作区有本地修改，请检查并提交或合并。',
      `- 项目目录：${status.projectDir}${where}`,
      `- 插件目录：${status.installPath}（mode: ${status.mode}${status.localBranch === undefined ? '' : `，分支 ${status.localBranch}`}）`,
      `- 本地 commit：${local}；远端 ${status.ref}：${remote}；${dirty}`,
      `- 源码仓库：${repo}`,
      '步骤：1) git fetch 后先看 diff（git log --oneline 本地..远端、git diff）并处理本地修改（保留用户改动，必要时提交或 stash）；2) 同步到目标 commit；3) 关闭编辑器（先确认无脏资产/无 PIE）→ 重编 <项目>Editor → 重启 → unreal_ping 验证；4) 如果过程中发现需要用户决定的地方，先问我。',
    ].join('\n')
  }
  return undefined
}

/**
 * The message the item's uninstall action sends.
 *
 * Uninstalling is destructive (the directory, and for a UE plugin the built
 * module, go away), so the prompt asks the agent to back the directory up
 * instead of deleting it outright, to warn when the install is engine-wide, and
 * to verify the resulting state.
 *
 * @param component - the component to remove.
 * @returns the prompt, or `undefined` when there is nothing to uninstall.
 */
export function buildUninstallPrompt(component: ToolchainComponentStatus): string | undefined {
  if (component.state === 'not-installed' || component.state === 'disconnected') return undefined
  const dirty = component.dirtyFiles > 0
    ? `有 ${String(component.dirtyFiles)} 处本地修改，删除前必须先备份`
    : '没有本地修改'
  const scope = component.location === 'engine'
    ? '（引擎级安装：会影响所有使用该引擎的项目，请删除前再确认一次）'
    : '（项目级安装：只影响当前 uproject）'
  const dependents = component.referencedBy !== undefined && component.referencedBy.length > 0
    ? `\n- ⚠ 以下项目插件声明依赖它，卸载后它们会加载失败：${component.referencedBy.join('、')}`
    : ''
  return [
    '[dsh-unreal] 请卸载 EditorAutomation 插件。',
    `- 插件目录：${component.installPath ?? '未知'}${scope}`,
    `- 安装方式：${component.mode ?? '未知'}；${dirty}${dependents}`,
    '步骤：1) 先 get_dirty_assets / is_pie_running 确认可以关闭编辑器；2) junction 只删链接本身，不要删目标；git 检出先备份或提交本地修改；3) 关闭编辑器后把目录改名成备份（不要直接永久删除），必要时再清理；4) 询问用户是否同时移除依赖插件 InsightCore（<Project>/Plugins/InsightCore），默认只在用户同意时移除；5) 从 <uproject> 的 Plugins 数组里移除 EditorAutomation 条目（改之前先备份 uproject），否则构建/启动会报 Unable to find plugin；6) 重新编译项目/引擎；7) 重新打开编辑器，确认插件已缺失、工具调用会失败，并把结果告诉我。',
  ].join('\n')
}
