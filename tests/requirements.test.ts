/** Unit tests for the editor-side tool prerequisite. */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import type { EditorAutomationClient } from '../src/kit/client.ts'
import { KitError } from '../src/kit/errors.ts'
import { EditorAutomationRequirement } from '../src/requirements.ts'

/** A client fake that records pings and answers the project path. */
class FakeClient {
  pingCalls = 0
  pingError: Error | undefined
  projectCallError: Error | undefined
  projectDir: string | undefined

  async ping(): Promise<string> {
    this.pingCalls += 1
    if (this.pingError !== undefined) throw this.pingError
    return 'pong'
  }

  async callOn(_objectPath: string, functionName: string): Promise<unknown> {
    if (this.projectCallError !== undefined) throw this.projectCallError
    if (functionName === 'ConvertRelativePathToFull') return this.convertedProjectDir
    return this.projectDir
  }

  /** What `ConvertRelativePathToFull` answers (the absolute form). */
  convertedProjectDir: string | undefined
}

function asClient(fake: FakeClient): EditorAutomationClient {
  return fake as unknown as EditorAutomationClient
}

describe('EditorAutomationRequirement', () => {
  it('passes when the editor answers and caches the answer', async () => {
    const fake = new FakeClient()
    let clock = 0
    const requirement = new EditorAutomationRequirement(asClient(fake), { now: () => clock })
    await requirement.ensure()
    await requirement.ensure()
    assert.equal(fake.pingCalls, 1)
    clock += 6_000
    await requirement.ensure()
    assert.equal(fake.pingCalls, 2)
  })

  it('reports a missing plugin when Remote Control answers but EditorAutomation does not', async () => {
    const fake = new FakeClient()
    fake.pingError = new Error('unknown function Ping')
    fake.projectDir = 'C:/Projects/Petridish/'
    const requirement = new EditorAutomationRequirement(asClient(fake))
    await assert.rejects(
      () => requirement.ensure(),
      (error: unknown) => {
        assert.ok(error instanceof KitError)
        assert.equal(error.code, 'unreal/editor-automation-missing')
        assert.match(error.message, /C:\/Projects\/Petridish/u)
        assert.ok(error.hint !== undefined)
        return true
      },
    )
    // The failure is cached: a second call does not ping again.
    const pingsAfterFailure = fake.pingCalls
    await assert.rejects(() => requirement.ensure())
    assert.equal(fake.pingCalls, pingsAfterFailure)
  })

  it('reports an unreachable editor when Remote Control itself does not answer', async () => {
    const fake = new FakeClient()
    fake.pingError = new Error('connect ECONNREFUSED')
    fake.projectCallError = new Error('connect ECONNREFUSED')
    const requirement = new EditorAutomationRequirement(asClient(fake))
    await assert.rejects(
      () => requirement.ensure(),
      (error: unknown) => {
        assert.ok(error instanceof KitError)
        assert.equal(error.code, 'rc/unreachable')
        return true
      },
    )
  })

  it('re-checks immediately after invalidate', async () => {
    const fake = new FakeClient()
    const requirement = new EditorAutomationRequirement(asClient(fake), { now: () => 0 })
    await requirement.ensure()
    await requirement.ensure()
    assert.equal(fake.pingCalls, 1)
    requirement.invalidate()
    await requirement.ensure()
    assert.equal(fake.pingCalls, 2)
  })
})

describe('EditorAutomationRequirement path reporting', () => {
  it('names the project with an absolute path when the engine reports it relative', async () => {
    const fake = new FakeClient()
    fake.pingError = new Error('unknown function Ping')
    fake.projectDir = '../../../../../../PROJECTS/Petridish'
    fake.convertedProjectDir = 'C:/Projects/Petridish'
    const requirement = new EditorAutomationRequirement(asClient(fake))
    await assert.rejects(
      () => requirement.ensure(),
      (error: unknown) => {
        assert.ok(error instanceof KitError)
        assert.match(error.message, /C:\/Projects\/Petridish/u)
        assert.doesNotMatch(error.message, /\.\.\//u)
        return true
      },
    )
  })
})
