/** Unit tests for the type-aware DataTable cell mapping. */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  boolValue,
  cellKind,
  elementTypeOf,
  innerTypeOf,
  memberFor,
  numberText,
  quotedText,
} from '../src/client/datatable-typed.ts'

describe('cellKind', () => {
  it('classifies the scalar and container canonical types', () => {
    assert.equal(cellKind('bool'), 'bool')
    assert.equal(cellKind('string'), 'string')
    assert.equal(cellKind('text'), 'text')
    assert.equal(cellKind('name'), 'name')
    assert.equal(cellKind('int32'), 'number')
    assert.equal(cellKind('double'), 'number')
    assert.equal(cellKind('enum(/Script/Engine.EMirrorRowType)'), 'enum')
    assert.equal(cellKind('struct(/Script/SlateCore.Margin)'), 'struct')
    assert.equal(cellKind('array(int32)'), 'array')
    assert.equal(cellKind('set(name)'), 'set')
    assert.equal(cellKind('map(string,int32)'), 'map')
    assert.equal(cellKind('object(/Script/Engine.Material)'), 'unknown')
    assert.equal(cellKind(undefined), 'unknown')
  })
})

describe('helpers', () => {
  it('reads booleans from JSON and text spellings', () => {
    assert.equal(boolValue(true), true)
    assert.equal(boolValue('true'), true)
    assert.equal(boolValue('0'), false)
    assert.equal(boolValue(1), true)
    assert.equal(boolValue('maybe'), undefined)
  })

  it('quotes strings like JSON', () => {
    assert.equal(quotedText('Bone_L'), '"Bone_L"')
    assert.equal(quotedText('say "hi"'), '"say \\"hi\\""')
  })

  it('reads the element type of an array/scalar container', () => {
    assert.equal(elementTypeOf('array(struct(/Script/CoreUObject.Vector2D))'), 'struct(/Script/CoreUObject.Vector2D)')
    assert.equal(elementTypeOf('set(int32)'), 'int32')
    assert.equal(elementTypeOf('int32'), undefined)
  })

  it('unwraps struct and enum Types', () => {
    assert.equal(innerTypeOf('enum(/Script/Engine.EMirrorRowType)'), '/Script/Engine.EMirrorRowType')
    assert.equal(innerTypeOf('bool'), 'bool')
  })

  it('matches row keys to members case-insensitively', () => {
    const members = [
      { name: 'MirrorEntryType', type: 'enum(/Script/Engine.EMirrorRowType)' },
      { name: 'bEnabled', type: 'bool' },
    ]
    assert.equal(memberFor(members, 'mirrorEntryType')?.type, 'enum(/Script/Engine.EMirrorRowType)')
    assert.equal(memberFor(members, 'BENABLED')?.type, 'bool')
    assert.equal(memberFor(members, 'missing'), undefined)
  })

  it('keeps number text plain', () => {
    assert.equal(numberText(3), '3')
    assert.equal(numberText(2.5), '2.5')
  })
})
