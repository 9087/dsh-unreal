/**
 * Unit tests for the enum-info card: the record decodes into the entry list the
 * card draws, one `value = Name` line each, and a record with no readable
 * entries keeps the generic Details view.
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { enumEntryLine, enumInfoCard } from '../src/client/enum-info.ts'
import type { OperationView } from '../src/client/wire.ts'

const TYPE = 'enum(/Script/EditorAutomation.EEditorAutomationClickType)'
const PATH = '/Script/EditorAutomation.EEditorAutomationClickType'

/** One enum-info record with the fields the card reads. */
function operation(overrides: Partial<OperationView> = {}): OperationView {
  return { id: 'enum-1', time: 1_700_000_000_000, tool: 'unreal_get_enum_info', ok: true, ...overrides }
}

/** A result payload shaped like the tool's own. */
function result(rows: readonly unknown[], overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { targetType: TYPE, path: PATH, count: rows.length, rows, text: '…', truncated: false, cached: false, ...overrides }
}

describe('enum info card', () => {
  it('decodes the entry list in the Engine order', () => {
    const card = enumInfoCard(operation({
      result: result([
        { name: 'Single', value: 0, displayName: 'Single' },
        { name: 'Double', value: 1, displayName: 'Double' },
      ]),
    }))
    assert.deepEqual(card, {
      type: TYPE,
      path: PATH,
      entries: [
        { name: 'Single', value: 0, displayName: 'Single' },
        { name: 'Double', value: 1, displayName: 'Double' },
      ],
    })
  })

  it('skips rows that carry no usable name or value', () => {
    const card = enumInfoCard(operation({
      result: result([
        { name: 'Single', value: 0 },
        { name: '', value: 1 },
        { name: 'NoValue' },
        'garbage',
      ]),
    }))
    assert.deepEqual(card?.entries, [{ name: 'Single', value: 0, displayName: '' }])
  })

  it('falls back to the record target Type when the result does not repeat it', () => {
    const card = enumInfoCard(operation({
      targetType: TYPE,
      result: result([{ name: 'Single', value: 0 }], { targetType: undefined, path: '' }),
    }))
    assert.equal(card?.type, TYPE)
    assert.equal(card?.path, '')
  })

  it('is undefined when the record carries no entries', () => {
    assert.equal(enumInfoCard(operation()), undefined)
    assert.equal(enumInfoCard(operation({ result: result([]) })), undefined)
    assert.equal(enumInfoCard(operation({ result: { targetType: TYPE, rows: 'nope' } })), undefined)
  })
})

describe('enum entry line', () => {
  it('reads value = name', () => {
    assert.equal(enumEntryLine({ name: 'Single', value: 0, displayName: 'Single' }), '0 = Single')
    assert.equal(enumEntryLine({ name: 'Single', value: 0, displayName: '' }), '0 = Single')
  })

  it('adds the Engine display name only when it differs', () => {
    assert.equal(
      enumEntryLine({ name: 'GameViewport', value: 0, displayName: 'Game Viewport' }),
      '0 = GameViewport (Game Viewport)',
    )
  })
})
