/**
 * Unit tests for the enum-entry cache: an enum value inside a nested struct has
 * no stored label, so the Details tree asks the host for the Type's entries once
 * and labels the number from the answer.
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { cachedEnumEntry, ensureEnumEntries, enumEntryLabel } from '../src/client/enum-cache.ts'
import type { RpcCaller } from '../src/client/wire.ts'

/** A caller that answers the plugin channel and records what was asked. */
function fakeCaller(answer: (endpoint: string, payload: unknown) => unknown): {
  readonly caller: RpcCaller
  readonly calls: { endpoint: string; payload: unknown }[]
} {
  const calls: { endpoint: string; payload: unknown }[] = []
  const caller: RpcCaller = {
    async call(_channel, endpoint, payload) {
      calls.push({ endpoint, payload })
      return { ok: true, value: answer(endpoint, payload) }
    },
  }
  return { caller, calls }
}

describe('enum entry labels', () => {
  it('keeps the C++ name alone when a display name adds nothing', () => {
    assert.equal(enumEntryLabel({ name: 'Single', value: 0, displayName: 'Single' }), 'Single')
    assert.equal(enumEntryLabel({ name: 'Single', value: 0 }), 'Single')
    assert.equal(enumEntryLabel({ name: 'Single', value: 0, displayName: '' }), 'Single')
  })

  it('appends a display name that differs from the C++ name', () => {
    assert.equal(
      enumEntryLabel({ name: 'GameViewport', value: 0, displayName: 'Game Viewport' }),
      'GameViewport (Game Viewport)',
    )
  })
})

describe('enum entry cache', () => {
  it('fetches one Type once and serves the value by number', async () => {
    const type = 'enum(/Script/EditorAutomation.EEditorAutomationClickType)'
    const { caller, calls } = fakeCaller((_endpoint, payload) => {
      assert.deepEqual(payload, { type })
      return {
        entries: [
          { name: 'Single', value: 0, displayName: 'Single' },
          { name: 'Double', value: 1, displayName: 'Double' },
        ],
      }
    })
    assert.equal(cachedEnumEntry(type, 0), undefined)
    const entries = await ensureEnumEntries(caller, type, new AbortController().signal)
    assert.equal(entries.get(1)?.name, 'Double')
    assert.equal(cachedEnumEntry(type, 0)?.name, 'Single')
    // A second ensure reuses the cache instead of asking again.
    await ensureEnumEntries(caller, type, new AbortController().signal)
    assert.equal(calls.length, 1)
    assert.equal(calls[0]?.endpoint, 'enumEntries')
  })

  it('leaves a value the enum does not define unlabelled', async () => {
    const type = 'enum(/Script/Test.EOnlyOne)'
    const { caller } = fakeCaller(() => ({ entries: [{ name: 'Only', value: 0 }] }))
    await ensureEnumEntries(caller, type, new AbortController().signal)
    assert.equal(cachedEnumEntry(type, 0)?.name, 'Only')
    assert.equal(cachedEnumEntry(type, 3), undefined)
  })
})
