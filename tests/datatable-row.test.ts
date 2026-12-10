/** Unit tests for the DataTable row → header/value table mapping. */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { cellText, rowTable, rowTableFromJson, rowTableFromResult } from '../src/client/datatable-row.ts'

describe('cellText', () => {
  it('keeps scalar text and flattens nested values', () => {
    assert.equal(cellText('Bone_Left'), 'Bone_Left')
    assert.equal(cellText(3), '3')
    assert.equal(cellText(true), 'true')
    assert.equal(cellText(null), '')
    assert.equal(cellText(undefined), '')
    assert.equal(cellText({ x: 1 }), '{"x":1}')
    assert.equal(cellText([1, 2]), '[1,2]')
  })
})

describe('rowTable', () => {
  it('builds headers and cells in the row order', () => {
    assert.deepEqual(
      rowTable({ name: 'Hand_L', mirroredName: 'Hand_R', mirrorEntryType: 'Bone', bEnabled: true }),
      {
        headers: ['name', 'mirroredName', 'mirrorEntryType', 'bEnabled'],
        cells: ['Hand_L', 'Hand_R', 'Bone', 'true'],
      },
    )
  })

  it('rejects values that are not a non-empty record', () => {
    assert.equal(rowTable(null), undefined)
    assert.equal(rowTable([]), undefined)
    assert.equal(rowTable({}), undefined)
    assert.equal(rowTable('text'), undefined)
  })
})

describe('rowTableFromJson', () => {
  it('parses the row text the tool records', () => {
    assert.deepEqual(rowTableFromJson('{"Tag":"UI.Root","DevComment":""}'), {
      headers: ['Tag', 'DevComment'],
      cells: ['UI.Root', ''],
    })
  })

  it('returns undefined for absent or malformed text', () => {
    assert.equal(rowTableFromJson(undefined), undefined)
    assert.equal(rowTableFromJson(''), undefined)
    assert.equal(rowTableFromJson('not json'), undefined)
    assert.equal(rowTableFromJson('[1,2]'), undefined)
  })
})

describe('rowTableFromResult', () => {
  it('prefers the parsed row and falls back to rowJson', () => {
    assert.deepEqual(rowTableFromResult({ found: true, row: { A: 1 } }), { headers: ['A'], cells: ['1'] })
    assert.deepEqual(rowTableFromResult({ found: true, rowJson: '{"B":2}' }), { headers: ['B'], cells: ['2'] })
    assert.equal(rowTableFromResult({ found: false }), undefined)
    assert.equal(rowTableFromResult(undefined), undefined)
  })
})
