/** Unit tests for the read-only EditorAutomation toolchain detection. */

import assert from 'node:assert/strict'
import { join } from 'node:path'
import { describe, it } from 'node:test'

import { AUTOMATION_REF, AUTOMATION_REPO_URL, INSIGHT_REPO_URL, ToolchainProbe, buildInsightPrompt, buildToolchainPrompt, buildUninstallPrompt } from '../src/toolchain.ts'
import type { ToolchainComponentStatus, ToolchainProbeDeps } from '../src/toolchain.ts'

const PROJECT_DIR = 'C:/Projects/TestProject'
const INSTALL_PATH = join(PROJECT_DIR, 'Plugins', 'EditorAutomation')
const LOCAL_COMMIT = 'aaaaaaaa11111111222222223333333344444444'
const REMOTE_COMMIT = 'bbbbbbbb11111111222222223333333344444444'

interface FakeOptions {
  readonly installExists?: boolean
  readonly linked?: boolean
  readonly gitCheckout?: boolean
  readonly localCommit?: string
  readonly remoteCommit?: string
  readonly dirty?: boolean
  readonly remoteFails?: boolean
}

/** Build one probe over fakes; returns it with the recorded git calls. */
function makeProbe(options: FakeOptions = {}): { probe: ToolchainProbe; gitCalls: string[] } {
  const {
    installExists = true,
    linked = false,
    gitCheckout = true,
    localCommit = LOCAL_COMMIT,
    remoteCommit = REMOTE_COMMIT,
    dirty = false,
    remoteFails = false,
  } = options
  const gitCalls: string[] = []
  const deps: ToolchainProbeDeps = {
    getEditorInfo: async () => ({
      projectDir: PROJECT_DIR,
      projectName: 'TestProject',
      engineVersion: '5.8.2',
    }),
    isDirectory: async path => {
      if (path === INSTALL_PATH) return installExists
      if (path === join(INSTALL_PATH, '.git')) return installExists && gitCheckout && !linked
      return false
    },
    linkTarget: async () => (linked ? 'C:/Projects/EditorAutomation' : undefined),
    git: async args => {
      gitCalls.push(args.join(' '))
      if (args[0] === 'rev-parse' && args[1] === 'HEAD') {
        if (!gitCheckout) throw new Error('not a git repository')
        return `${localCommit}\n`
      }
      if (args[0] === 'rev-parse' && args[1] === '--abbrev-ref') return 'main\n'
      if (args[0] === 'status') return dirty ? ' M Source/X.cpp\n?? Docs/new.md\n' : ''
      throw new Error(`unexpected git ${args.join(' ')}`)
    },
    latestCommit: async () => {
      if (remoteFails) throw new Error('offline')
      return remoteCommit
    },
  }
  return { probe: new ToolchainProbe(deps), gitCalls }
}

describe('ToolchainProbe', () => {
  it('reports disconnected when no editor answered', async () => {
    const probe = new ToolchainProbe({ getEditorInfo: async () => undefined })
    const status = await probe.status()
    assert.equal(status.state, 'disconnected')
    assert.equal(status.connected, false)
    assert.equal(status.repoUrl, AUTOMATION_REPO_URL)
    assert.equal(status.ref, AUTOMATION_REF)
  })

  it('reports not-installed when EditorAutomation is missing but plain Remote Control answers', async () => {
    // `GetEditorInfo` is EditorAutomation's own function, so it fails while the
    // plugin is absent; the engine path functions ride plain Remote Control and
    // still name the project.
    const probe = new ToolchainProbe({
      getEditorInfo: async () => {
        throw new Error('EditorAutomation is not installed')
      },
      probeProjectInfo: async () => ({ projectDir: PROJECT_DIR, projectName: 'TestProject', engineVersion: '5.8.2' }),
      isDirectory: async () => false,
    })
    const status = await probe.status()
    assert.equal(status.state, 'not-installed')
    assert.equal(status.connected, true)
    assert.equal(status.projectDir, PROJECT_DIR)
    assert.equal(status.installPath, INSTALL_PATH)
  })

  it('reports disconnected when neither EditorAutomation nor Remote Control answers', async () => {
    const probe = new ToolchainProbe({
      getEditorInfo: async () => undefined,
      probeProjectInfo: async () => undefined,
    })
    const status = await probe.status()
    assert.equal(status.state, 'disconnected')
    assert.equal(status.connected, false)
  })

  it('reports not-installed when the project has no plugin directory', async () => {
    const { probe } = makeProbe({ installExists: false })
    const status = await probe.status()
    assert.equal(status.state, 'not-installed')
    assert.equal(status.connected, true)
    assert.equal(status.projectName, 'TestProject')
    assert.equal(status.mode, 'missing')
  })

  it('reports current when the checkout matches the tracked ref and is clean', async () => {
    const { probe } = makeProbe({ remoteCommit: LOCAL_COMMIT })
    const status = await probe.status()
    assert.equal(status.state, 'current')
    assert.equal(status.mode, 'git')
    assert.equal(status.localCommit, LOCAL_COMMIT)
    assert.equal(status.remoteCommit, LOCAL_COMMIT)
    assert.equal(status.dirtyFiles, 0)
  })

  it('reports update-available when the checkout is behind', async () => {
    const { probe } = makeProbe()
    const status = await probe.status()
    assert.equal(status.state, 'update-available')
    assert.equal(status.localCommit, LOCAL_COMMIT)
    assert.equal(status.remoteCommit, REMOTE_COMMIT)
  })

  it('reports local-changes when the newest commit is checked out but files are edited', async () => {
    const { probe } = makeProbe({ remoteCommit: LOCAL_COMMIT, dirty: true })
    const status = await probe.status()
    assert.equal(status.state, 'local-changes')
    assert.equal(status.dirtyFiles, 2)
  })

  it('treats a plain copy as an unknown version and asks the agent to adopt a checkout', async () => {
    const { probe, gitCalls } = makeProbe({ gitCheckout: false })
    const status = await probe.status()
    assert.equal(status.state, 'unknown')
    assert.equal(status.mode, 'copy')
    assert.deepEqual(gitCalls, [])
    const prompt = buildToolchainPrompt(status)
    assert.ok(prompt !== undefined)
    assert.match(prompt, /copy/u)
    assert.match(prompt, /EditorAutomation/u)
  })

  it('follows a junction with git so a linked install reports its checkout', async () => {
    const { probe, gitCalls } = makeProbe({ linked: true })
    const status = await probe.status()
    assert.equal(status.mode, 'junction')
    assert.equal(status.state, 'update-available')
    assert.ok(gitCalls.some(call => call === 'rev-parse HEAD'))
  })

  it('still reports an installed checkout when the remote answer fails', async () => {
    const { probe } = makeProbe({ remoteFails: true })
    const status = await probe.status()
    assert.equal(status.state, 'unknown')
    assert.equal(status.localCommit, LOCAL_COMMIT)
    assert.equal(status.remoteCommit, undefined)
  })

  it('caches the editor identity between calls inside the cached window', async () => {
    let clock = 1_000
    let editorCalls = 0
    const deps: ToolchainProbeDeps = {
      getEditorInfo: async () => {
        editorCalls += 1
        return { projectDir: PROJECT_DIR, projectName: 'TestProject' }
      },
      isDirectory: async path => path === INSTALL_PATH || path === join(INSTALL_PATH, '.git'),
      linkTarget: async () => undefined,
      git: async args => {
        if (args[0] === 'rev-parse' && args[1] === 'HEAD') return LOCAL_COMMIT
        if (args[0] === 'rev-parse') return 'main\n'
        return ''
      },
      latestCommit: async () => LOCAL_COMMIT,
      now: () => clock,
    }
    const probe = new ToolchainProbe(deps)
    await probe.status()
    assert.equal(editorCalls, 1)
    clock += 5_000
    await probe.status()
    assert.equal(editorCalls, 1, 'the editor identity should not be re-read inside its window')
  })
})

describe('buildToolchainPrompt', () => {
  it('describes an install with the project, repo and target directory', async () => {
    const { probe } = makeProbe({ installExists: false })
    const status = await probe.status()
    const prompt = buildToolchainPrompt(status)
    assert.ok(prompt !== undefined)
    assert.match(prompt, /请安装 EditorAutomation 插件/u)
    assert.match(prompt, /C:\/Projects\/TestProject/u)
    assert.match(prompt, /github\.com\/9087\/EditorAutomation/u)
    assert.match(prompt, /Plugins[\\/]EditorAutomation/u)
  })

  it('describes an update with both commits and the dirty-file warning', async () => {
    const { probe } = makeProbe({ dirty: true })
    const status = await probe.status()
    const prompt = buildToolchainPrompt(status)
    assert.ok(prompt !== undefined)
    assert.match(prompt, /请更新 EditorAutomation 插件/u)
    assert.match(prompt, /aaaaaaaa1111/u)
    assert.match(prompt, /bbbbbbbb1111/u)
    assert.match(prompt, /2 个文件/u)
  })

  it('has no prompt when the checkout is already current', async () => {
    const { probe } = makeProbe({ remoteCommit: LOCAL_COMMIT })
    const status = await probe.status()
    assert.equal(buildToolchainPrompt(status), undefined)
  })
})

const INSIGHT_COMMIT = 'cccccccc11111111222222223333333344444444'

const ENGINE_DIR = 'C:/Engine'

describe('ToolchainProbe', () => {
  it('detects an engine-level plugin install when the project has none', async () => {
    const engineInstall = join(ENGINE_DIR, 'Plugins', 'EditorAutomation')
    const probe = new ToolchainProbe({
      getEditorInfo: async () => ({ projectDir: PROJECT_DIR, projectName: 'TestProject' }),
      engineDir: async () => ENGINE_DIR,
      isDirectory: async target => target === engineInstall || target === join(engineInstall, '.git'),
      linkTarget: async () => undefined,
      git: async args => {
        if (args[0] === 'rev-parse' && args[1] === 'HEAD') return LOCAL_COMMIT
        if (args[0] === 'rev-parse') return 'main\n'
        return ''
      },
      latestCommit: async () => LOCAL_COMMIT,
    })
    const status = await probe.status()
    assert.equal(status.installPath, engineInstall)
    assert.equal(status.mode, 'git')
    assert.equal(status.state, 'current')
    assert.equal(status.managed, false)
  })
})

describe('ToolchainProbe.report', () => {
  it('lists both repositories with a prompt each', async () => {
    const probe = new ToolchainProbe({
      getEditorInfo: async () => ({ projectDir: PROJECT_DIR, projectName: 'TestProject', engineVersion: '5.8.2' }),
      isDirectory: async () => false,
      latestCommit: async () => LOCAL_COMMIT,
      latestInsightCommit: async () => INSIGHT_COMMIT,
    })
    const report = await probe.report()
    assert.equal(report.connected, true)
    assert.equal(report.projectName, 'TestProject')
    assert.equal(report.components.length, 2)

    const plugin = report.components[0]
    assert.ok(plugin !== undefined)
    assert.equal(plugin.id, 'editor-automation')
    assert.equal(plugin.kind, 'ue-plugin')
    assert.equal(plugin.state, 'not-installed')
    assert.ok(plugin.prompt !== undefined)
    assert.match(plugin.prompt, /请安装 EditorAutomation/u)

    const insight = report.components[1]
    assert.ok(insight !== undefined)
    assert.equal(insight.id, 'insight-cli')
    assert.equal(insight.kind, 'external-program')
    assert.equal(insight.repoUrl, INSIGHT_REPO_URL)
    assert.equal(insight.remoteCommit, INSIGHT_COMMIT)
    assert.equal(insight.state, 'not-installed')
    assert.ok(insight.prompt !== undefined)
    assert.match(insight.prompt, /InsightCLI/u)
  })

  it('detects InsightCLI in the project Program layout', async () => {
    const insightSource = join(PROJECT_DIR, 'Source', 'Programs', 'InsightCli')
    const insightBinary = join(PROJECT_DIR, 'Binaries', 'Win64', 'InsightCli.exe')
    const probe = new ToolchainProbe({
      getEditorInfo: async () => ({ projectDir: PROJECT_DIR, projectName: 'TestProject' }),
      isDirectory: async target =>
        target === INSTALL_PATH
        || target === join(INSTALL_PATH, '.git')
        || target === insightSource
        || target === join(insightSource, '.git'),
      linkTarget: async () => undefined,
      fileExists: async target => target === insightBinary,
      git: async (args, cwd) => {
        if (cwd === insightSource) {
          if (args[0] === 'rev-parse' && args[1] === 'HEAD') return INSIGHT_COMMIT
          if (args[0] === 'rev-parse') return 'main\n'
          return ''
        }
        if (args[0] === 'rev-parse' && args[1] === 'HEAD') return LOCAL_COMMIT
        if (args[0] === 'rev-parse') return 'main\n'
        return ''
      },
      latestCommit: async () => LOCAL_COMMIT,
      latestInsightCommit: async () => INSIGHT_COMMIT,
    })
    const report = await probe.report()
    const insight = report.components.find(component => component.id === 'insight-cli')
    assert.ok(insight !== undefined)
    assert.equal(insight.state, 'current')
    assert.equal(insight.mode, 'git')
    assert.equal(insight.installPath, insightSource)
    assert.equal(insight.localCommit, INSIGHT_COMMIT)
  })
})

describe('buildInsightPrompt', () => {
  const base: ToolchainComponentStatus = {
    id: 'insight-cli',
    kind: 'external-program',
    state: 'not-installed',
    repoUrl: INSIGHT_REPO_URL,
    ref: 'main',
    dirtyFiles: 0,
  }

  it('asks for clone/build/install when missing', () => {
    const prompt = buildInsightPrompt(base)
    assert.ok(prompt !== undefined)
    assert.match(prompt, /UE Program/u)
    assert.match(prompt, /Source[\\/]Programs[\\/]InsightCli/u)
    assert.match(prompt, /github\.com\/9087\/InsightCli/u)
  })

  it('has no prompt for states without an action', () => {
    assert.equal(buildInsightPrompt({ ...base, state: 'current' }), undefined)
  })
})

describe('buildUninstallPrompt', () => {
  const plugin: ToolchainComponentStatus = {
    id: 'editor-automation',
    kind: 'ue-plugin',
    state: 'current',
    repoUrl: AUTOMATION_REPO_URL,
    ref: AUTOMATION_REF,
    mode: 'git',
    installPath: 'C:/Projects/TestProject/Plugins/EditorAutomation',
    location: 'project',
    dirtyFiles: 0,
  }

  it('warns about the project scope and asks for a backup rename for a plugin', () => {
    const prompt = buildUninstallPrompt(plugin)
    assert.ok(prompt !== undefined)
    assert.match(prompt, /卸载 EditorAutomation/u)
    assert.match(prompt, /项目级/u)
    assert.match(prompt, /备份/u)
    assert.match(prompt, /EditorAutomation/u)
  })

  it('warns when the plugin installation is engine-wide', () => {
    const prompt = buildUninstallPrompt({ ...plugin, installPath: 'C:/Engine/Plugins/EditorAutomation', location: 'engine' })
    assert.ok(prompt !== undefined)
    assert.match(prompt, /引擎级/u)
    assert.match(prompt, /所有使用该引擎的项目/u)
  })

  it('describes removing InsightCLI without an editor restart', () => {
    const prompt = buildUninstallPrompt({
      id: 'insight-cli',
      kind: 'external-program',
      state: 'current',
      repoUrl: INSIGHT_REPO_URL,
      ref: 'main',
      mode: 'git',
      installPath: 'C:/Projects/TestProject/Source/Programs/InsightCli',
      location: 'project',
      dirtyFiles: 1,
    })
    assert.ok(prompt !== undefined)
    assert.match(prompt, /卸载 InsightCLI/u)
    assert.match(prompt, /不需要重启编辑器/u)
  })

  it('has nothing to uninstall before installation', () => {
    assert.equal(buildUninstallPrompt({ ...plugin, state: 'not-installed', mode: 'missing' }), undefined)
  })
})

describe('managed scope', () => {
  it('offers no update or uninstall action for an engine plugin behind the ref', async () => {
    const engineInstall = join(ENGINE_DIR, 'Plugins', 'EditorAutomation')
    const probe = new ToolchainProbe({
      getEditorInfo: async () => ({ projectDir: PROJECT_DIR, projectName: 'TestProject' }),
      engineDir: async () => ENGINE_DIR,
      isDirectory: async target => target === engineInstall || target === join(engineInstall, '.git'),
      linkTarget: async () => undefined,
      git: async args => {
        if (args[0] === 'rev-parse' && args[1] === 'HEAD') return LOCAL_COMMIT
        if (args[0] === 'rev-parse') return 'main\n'
        return ''
      },
      latestCommit: async () => REMOTE_COMMIT,
      latestInsightCommit: async () => undefined,
    })
    const report = await probe.report()
    const editor = report.components[0]
    assert.ok(editor !== undefined)
    assert.equal(editor.state, 'update-available')
    assert.equal(editor.managed, false)
    assert.equal(editor.prompt, undefined)
    assert.equal(editor.uninstallPrompt, undefined)
  })

  it('keeps actions for the project-owned copy', async () => {
    const probe = new ToolchainProbe({
      getEditorInfo: async () => ({ projectDir: PROJECT_DIR, projectName: 'TestProject' }),
      isDirectory: async target => target === INSTALL_PATH || target === join(INSTALL_PATH, '.git'),
      linkTarget: async () => undefined,
      git: async args => {
        if (args[0] === 'rev-parse' && args[1] === 'HEAD') return LOCAL_COMMIT
        if (args[0] === 'rev-parse') return 'main\n'
        return ''
      },
      latestCommit: async () => REMOTE_COMMIT,
      latestInsightCommit: async () => undefined,
    })
    const report = await probe.report()
    const editor = report.components[0]
    assert.ok(editor !== undefined)
    assert.equal(editor.managed, true)
    assert.equal(editor.state, 'update-available')
    assert.ok(editor.prompt !== undefined)
    assert.ok(editor.uninstallPrompt !== undefined)
  })
})

describe('git-free checkout reading', () => {
  it('reads HEAD and the branch ref when the git executable is unavailable', async () => {
    const files = new Map<string, string>([
      [join(INSTALL_PATH, '.git', 'HEAD'), 'ref: refs/heads/main\n'],
      [join(INSTALL_PATH, '.git', 'refs', 'heads', 'main'), `${LOCAL_COMMIT}\n`],
    ])
    const probe = new ToolchainProbe({
      getEditorInfo: async () => ({ projectDir: PROJECT_DIR, projectName: 'TestProject' }),
      isDirectory: async target => target === INSTALL_PATH || target === join(INSTALL_PATH, '.git'),
      linkTarget: async () => undefined,
      git: async () => {
        throw new Error('git is not installed on the host PATH')
      },
      readFile: async target => files.get(target),
      latestCommit: async () => LOCAL_COMMIT,
      latestInsightCommit: async () => undefined,
    })
    const status = await probe.status()
    assert.equal(status.localCommit, LOCAL_COMMIT)
    assert.equal(status.localBranch, 'main')
    assert.equal(status.state, 'current')
  })
})
