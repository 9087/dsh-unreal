/** Unit tests for the read-only EditorAutomation toolchain detection. */

import assert from 'node:assert/strict'
import { join } from 'node:path'
import { describe, it } from 'node:test'

import { AUTOMATION_REF, AUTOMATION_REPO_URL, INSIGHT_REPO_URL, ToolchainProbe, buildToolchainPrompt, buildUninstallPrompt } from '../src/toolchain.ts'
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
  it('lists the plugin and its InsightCore dependency', async () => {
    const probe = new ToolchainProbe({
      getEditorInfo: async () => ({ projectDir: PROJECT_DIR, projectName: 'TestProject', engineVersion: '5.8.2' }),
      isDirectory: async () => false,
      latestCommit: async () => LOCAL_COMMIT,
    })
    const report = await probe.report()
    assert.equal(report.connected, true)
    assert.equal(report.projectName, 'TestProject')
    assert.equal(report.components.length, 1)

    const plugin = report.components[0]
    assert.ok(plugin !== undefined)
    assert.equal(plugin.id, 'editor-automation')
    assert.equal(plugin.kind, 'ue-plugin')
    assert.equal(plugin.state, 'not-installed')
    assert.ok(plugin.prompt !== undefined)
    assert.match(plugin.prompt, /EditorAutomation/u)
    // The install prompt also asks for the dependency plugin, sparsely cloned.
    assert.match(plugin.prompt, /InsightCore/u)
    assert.match(plugin.prompt, /github\.com\/9087\/InsightCli/u)
    assert.match(plugin.prompt, /--sparse/u)
    assert.match(plugin.prompt, /sparse-checkout set/u)

    assert.ok(report.dependency !== undefined)
    assert.equal(report.dependency.id, 'insight-core')
    assert.equal(report.dependency.name, 'InsightCore')
    assert.equal(report.dependency.repoUrl, INSIGHT_REPO_URL)
    assert.equal(report.dependency.installed, false)
  })

  it('reports the InsightCore checkout under <Project>/Plugins', async () => {
    const dependencyPath = join(PROJECT_DIR, 'Plugins', 'InsightCore')
    const probe = new ToolchainProbe({
      getEditorInfo: async () => ({ projectDir: PROJECT_DIR, projectName: 'TestProject' }),
      isDirectory: async target =>
        target === INSTALL_PATH
        || target === join(INSTALL_PATH, '.git')
        || target === dependencyPath
        || target === join(dependencyPath, '.git'),
      linkTarget: async () => undefined,
      git: async (args, cwd) => {
        if (cwd === dependencyPath) {
          if (args[0] === 'config') return 'true\n'
          if (args[0] === 'sparse-checkout') return 'Programs\nScripts\nSource\n'
          if (args[0] === 'rev-parse' && args[1] === 'HEAD') return INSIGHT_COMMIT
          if (args[0] === 'rev-parse') return 'main\n'
          return ''
        }
        if (args[0] === 'rev-parse' && args[1] === 'HEAD') return LOCAL_COMMIT
        if (args[0] === 'rev-parse') return 'main\n'
        return ''
      },
      latestCommit: async () => LOCAL_COMMIT,
    })
    const report = await probe.report()
    assert.ok(report.dependency !== undefined)
    assert.equal(report.dependency.installed, true)
    assert.equal(report.dependency.installPath, dependencyPath)
    assert.equal(report.dependency.mode, 'git')
    assert.equal(report.dependency.localCommit, INSIGHT_COMMIT)
    assert.equal(report.dependency.sparse, true)
    assert.deepEqual(report.dependency.sparsePaths, ['Programs', 'Scripts', 'Source'])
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
    })
    const status = await probe.status()
    assert.equal(status.localCommit, LOCAL_COMMIT)
    assert.equal(status.localBranch, 'main')
    assert.equal(status.state, 'current')
  })
})

describe('InsightCore dependency update', () => {
  it('reports updateAvailable with a sparse-preserving prompt when behind', async () => {
    const dependencyPath = join(PROJECT_DIR, 'Plugins', 'InsightCore')
    const newer = 'dddddddd11111111222222223333333344444444'
    const probe = new ToolchainProbe({
      getEditorInfo: async () => ({ projectDir: PROJECT_DIR, projectName: 'TestProject' }),
      isDirectory: async target =>
        target === INSTALL_PATH
        || target === join(INSTALL_PATH, '.git')
        || target === dependencyPath
        || target === join(dependencyPath, '.git'),
      linkTarget: async () => undefined,
      git: async (args, cwd) => {
        if (cwd === dependencyPath) {
          if (args[0] === 'config') return 'true\n'
          if (args[0] === 'sparse-checkout') return 'Source\n'
          if (args[0] === 'rev-parse' && args[1] === 'HEAD') return INSIGHT_COMMIT
          if (args[0] === 'rev-parse') return 'main\n'
          return ''
        }
        if (args[0] === 'rev-parse' && args[1] === 'HEAD') return LOCAL_COMMIT
        if (args[0] === 'rev-parse') return 'main\n'
        return ''
      },
      latestCommit: async () => LOCAL_COMMIT,
      latestInsightCommit: async () => newer,
    })
    const report = await probe.report()
    assert.ok(report.dependency !== undefined)
    assert.equal(report.dependency.updateAvailable, true)
    assert.equal(report.dependency.remoteCommit, newer)
    assert.ok(report.dependency.prompt !== undefined)
    assert.match(report.dependency.prompt, /sparse/u)
    assert.match(report.dependency.prompt, /origin\/main/u)
  })
})

describe('RemoteControl enable state', () => {
  const descriptor = join(PROJECT_DIR, 'TestProject.uproject')

  const probeWithDescriptor = (content: string): ToolchainProbe => new ToolchainProbe({
    getEditorInfo: async () => ({ projectDir: PROJECT_DIR, projectName: 'TestProject' }),
    isDirectory: async target => target === INSTALL_PATH || target === join(INSTALL_PATH, '.git'),
    linkTarget: async () => undefined,
    git: async args => {
      if (args[0] === 'rev-parse' && args[1] === 'HEAD') return LOCAL_COMMIT
      if (args[0] === 'rev-parse') return 'main\n'
      return ''
    },
    latestCommit: async () => LOCAL_COMMIT,
    readFile: async target => (target === descriptor ? content : undefined),
  })

  it('reports an enabled plugin as enabled', async () => {
    const report = await probeWithDescriptor(JSON.stringify({
      Plugins: [{ Name: 'RemoteControl', Enabled: true }],
    })).report()
    assert.equal(report.remoteControl?.enabled, true)
    assert.equal(report.remoteControl?.prompt, undefined)
  })

  it('offers an enable prompt when the descriptor omits it', async () => {
    const report = await probeWithDescriptor(JSON.stringify({
      Plugins: [{ Name: 'ModelingToolsEditorMode', Enabled: true }],
    })).report()
    assert.equal(report.remoteControl?.enabled, false)
    assert.ok(report.remoteControl?.prompt !== undefined)
    assert.match(report.remoteControl.prompt, /RemoteControl/u)
    assert.match(report.remoteControl.prompt, /TestProject\.uproject/u)
  })
})

describe('reverse dependencies', () => {
  it('lists project plugins whose descriptor depends on EditorAutomation', async () => {
    const pluginsRoot = join(PROJECT_DIR, 'Plugins')
    const otherDir = join(pluginsRoot, 'OtherPlugin')
    const descriptor = join(otherDir, 'OtherPlugin.uplugin')
    const probe = new ToolchainProbe({
      getEditorInfo: async () => ({ projectDir: PROJECT_DIR, projectName: 'TestProject' }),
      isDirectory: async target => target === INSTALL_PATH || target === join(INSTALL_PATH, '.git'),
      linkTarget: async () => undefined,
      git: async args => {
        if (args[0] === 'rev-parse' && args[1] === 'HEAD') return LOCAL_COMMIT
        if (args[0] === 'rev-parse') return 'main\n'
        return ''
      },
      latestCommit: async () => LOCAL_COMMIT,
      readdir: async target => {
        if (target === pluginsRoot) return ['EditorAutomation', 'InsightCore', 'OtherPlugin']
        if (target === otherDir) return ['OtherPlugin.uplugin', 'Source']
        return []
      },
      readFile: async target => (target === descriptor
        ? JSON.stringify({ Plugins: [{ Name: 'EditorAutomation', Enabled: true }] })
        : undefined),
    })
    const report = await probe.report()
    const editor = report.components[0]
    assert.ok(editor !== undefined)
    assert.deepEqual(editor.referencedBy, ['OtherPlugin'])
    assert.ok(editor.uninstallPrompt !== undefined)
    assert.match(editor.uninstallPrompt, /OtherPlugin/u)
  })
})

describe('standalone dependency install', () => {
  it('offers a sparse install prompt while nothing is installed', async () => {
    const probe = new ToolchainProbe({
      getEditorInfo: async () => ({ projectDir: PROJECT_DIR, projectName: 'TestProject' }),
      isDirectory: async () => false,
      latestCommit: async () => LOCAL_COMMIT,
    })
    const report = await probe.report()
    assert.equal(report.dependency?.installed, false)
    assert.ok(report.dependency?.prompt !== undefined)
    assert.match(report.dependency.prompt, /--sparse/u)
    assert.match(report.dependency.prompt, /sparse-checkout set Source/u)
    assert.equal(report.dependency.uninstallPrompt, undefined)
  })
})
