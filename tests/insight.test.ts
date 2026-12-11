/** Unit tests for the host InsightCli runner. */

import assert from 'node:assert/strict'
import { join } from 'node:path'
import { describe, it } from 'node:test'

import { INSIGHT_GROUPS, INSIGHT_GROUP_SPECS, InsightCli, buildInsightGroupArgs, parseInsightOutput, validateInsightArgs } from '../src/insight.ts'

const PROJECT = 'C:/Projects/TestProject'
const ENGINE = 'C:/Engine'
const PROJECT_EXE = join(PROJECT, 'Binaries', 'Win64', 'InsightCli.exe')
const ENGINE_EXE = join(ENGINE, 'Binaries', 'Win64', 'InsightCli.exe')

describe('validateInsightArgs', () => {
  it('accepts documented groups and help/version', () => {
    assert.equal(validateInsightArgs(['frames', 'slowest', '--limit', '5']), undefined)
    assert.equal(validateInsightArgs(['--help']), undefined)
    assert.equal(validateInsightArgs(['--version']), undefined)
    for (const group of INSIGHT_GROUPS) assert.equal(validateInsightArgs([group]), undefined)
  })

  it('rejects an empty, unknown or multi-line command', () => {
    assert.ok(validateInsightArgs([]) !== undefined)
    assert.match(validateInsightArgs(['nope']) ?? '', /not an InsightCli command group/u)
    assert.ok(validateInsightArgs(['frames\nsummary']) !== undefined)
    assert.ok(validateInsightArgs(['frames', 'x'.repeat(401)]) !== undefined)
  })
})

describe('InsightCli.locate', () => {
  it('prefers the project binary, then the engine binary', async () => {
    const both = new InsightCli({
      projectDir: async () => PROJECT,
      engineDir: async () => ENGINE,
      fileExists: async target => target === PROJECT_EXE || target === ENGINE_EXE,
    })
    assert.deepEqual(await both.locate(), { path: PROJECT_EXE, source: 'project' })

    const engineOnly = new InsightCli({
      projectDir: async () => PROJECT,
      engineDir: async () => ENGINE,
      fileExists: async target => target === ENGINE_EXE,
    })
    assert.deepEqual(await engineOnly.locate(), { path: ENGINE_EXE, source: 'engine' })
  })

  it('returns undefined when nothing is installed, and honours an existing override', async () => {
    const none = new InsightCli({ projectDir: async () => PROJECT, engineDir: async () => undefined, fileExists: async () => false })
    assert.equal(await none.locate(), undefined)
    assert.equal(await none.locate('missing.exe'), undefined)

    const override = new InsightCli({
      projectDir: async () => undefined,
      engineDir: async () => undefined,
      fileExists: async target => target === 'C:/Tools/InsightCli.exe',
    })
    assert.deepEqual(await override.locate('C:/Tools/InsightCli.exe'), { path: 'C:/Tools/InsightCli.exe', source: 'override' })
  })
})

describe('InsightCli.run', () => {
  it('returns the parsed JSON of a successful run', async () => {
    const calls: string[][] = []
    const insight = new InsightCli({
      projectDir: async () => PROJECT,
      engineDir: async () => undefined,
      fileExists: async target => target === PROJECT_EXE,
      exec: async (exe, args) => {
        assert.equal(exe, PROJECT_EXE)
        calls.push([...args])
        return { exitCode: 0, stdout: '{"frames":{"count":3}}', stderr: '' }
      },
    })
    const result = await insight.run(PROJECT_EXE, 'C:/traces/a.utrace', ['frames', 'summary'])
    assert.equal(result.ok, true)
    assert.deepEqual(result.json, { frames: { count: 3 } })
    assert.deepEqual(calls[0], ['C:/traces/a.utrace', 'frames', 'summary'])
  })

  it('reports a non-zero exit and a malformed envelope', async () => {
    const failing = new InsightCli({
      projectDir: async () => PROJECT,
      engineDir: async () => undefined,
      fileExists: async () => true,
      exec: async () => ({ exitCode: 2, stdout: '', stderr: 'trace not found' }),
    })
    const failure = await failing.run(PROJECT_EXE, 'C:/missing.utrace', ['info', 'summary'])
    assert.equal(failure.ok, false)
    assert.equal(failure.exitCode, 2)

    const malformed = new InsightCli({
      projectDir: async () => PROJECT,
      engineDir: async () => undefined,
      fileExists: async () => true,
      exec: async () => ({ exitCode: 0, stdout: 'not json', stderr: '' }),
    })
    const parsed = await malformed.run(PROJECT_EXE, 'C:/a.utrace', ['info', 'summary'])
    assert.equal(parsed.json, undefined)
    assert.ok(parsed.parseError !== undefined)
  })
})

describe('parseInsightOutput', () => {
  it('parses a pure JSON envelope', () => {
    assert.deepEqual(parseInsightOutput('{"data":{"frames":3}}').value, { data: { frames: 3 } })
  })

  it('skips engine log lines printed before a pretty-printed envelope', () => {
    const mixed = [
      'LogTraceServices: Warning: [Regions] something odd',
      'LogAnalysisCache: Display: Closing analysis cache',
      '{',
      '',
      '\t"data": {',
      '',
      '\t\t"trace_name": "a.utrace"',
      '',
      '\t}',
      '',
      '}',
    ].join('\n')
    assert.deepEqual(parseInsightOutput(mixed).value, { data: { trace_name: 'a.utrace' } })
  })

  it('reports empty or log-only output as a parse error', () => {
    assert.ok(parseInsightOutput('').error !== undefined)
    assert.ok(parseInsightOutput('LogTraceServices: Warning: only logs').error !== undefined)
  })
})

describe('INSIGHT_GROUP_SPECS', () => {
  it('covers every allowlisted group with at least one action', () => {
    assert.deepEqual(INSIGHT_GROUP_SPECS.map(spec => spec.group), INSIGHT_GROUPS)
    for (const spec of INSIGHT_GROUP_SPECS) {
      assert.ok(spec.actions.length > 0, `${spec.group} has no actions`)
      assert.ok(spec.summary !== '', `${spec.group} has no summary`)
    }
  })

  it('builds one command line with only the provided options', () => {
    assert.deepEqual(buildInsightGroupArgs('cpu', 'top', { thread: 'GameThread', limit: 10 }), [
      'cpu',
      'top',
      '--limit',
      '10',
      '--thread',
      'GameThread',
    ])
    assert.deepEqual(buildInsightGroupArgs('info', 'summary', {}), ['info', 'summary'])
    assert.deepEqual(buildInsightGroupArgs('memory', 'diff', { t1: 0, t2: 5 }), ['memory', 'diff', '--t1', '0', '--t2', '5'])
    // Empty and missing values never produce a dangling flag.
    assert.deepEqual(buildInsightGroupArgs('gc', 'summary', { limit: undefined }), ['gc', 'summary'])
  })
})

describe('parseInsightOutput non-finite repair', () => {
  it('turns inf/-inf/nan into null so a frames envelope parses', () => {
    const text = [
      'LogTraceServices: Warning: something',
      '{',
      '  "data": {',
      '    "avg_frame_ms": inf,',
      '    "min_frame_ms": -inf,',
      '    "max_frame_ms": nan,',
      '    "p99": 333.5',
      '  }',
      '}',
    ].join('\n')
    assert.deepEqual(parseInsightOutput(text).value, {
      data: { avg_frame_ms: null, min_frame_ms: null, max_frame_ms: null, p99: 333.5 },
    })
  })
})
