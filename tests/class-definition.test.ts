/**
 * Unit tests for the C++-ish class-definition card: canonical wire Types become
 * C++ spellings, and a class-info record becomes one declaration block.
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { classDefinition, cppType } from '../src/client/class-definition.ts'
import { buildCodeFolds } from '../src/client/typescript-folds.ts'
import type { OperationView } from '../src/client/wire.ts'

/** One class-info record with the fields the card reads. */
function operation(overrides: Partial<OperationView> = {}): OperationView {
  return { id: 'class-1', time: 1_700_000_000_000, tool: 'unreal_get_class_info', ok: true, ...overrides }
}

describe('cpp types', () => {
  it('maps scalars', () => {
    assert.equal(cppType('string'), 'FString')
    assert.equal(cppType('name'), 'FName')
    assert.equal(cppType('text'), 'FText')
    assert.equal(cppType('bool'), 'bool')
    assert.equal(cppType('int32'), 'int32')
    assert.equal(cppType('double'), 'double')
  })

  it('maps reflected structs, enums, classes and objects', () => {
    assert.equal(cppType('struct(/Script/CoreUObject.Vector)'), 'FVector')
    assert.equal(cppType('struct(/Script/SlateCore.SlateFontInfo)'), 'FSlateFontInfo')
    assert.equal(cppType('enum(/Script/Engine.ECollisionEnabled)'), 'ECollisionEnabled')
    assert.equal(cppType('class(/Script/Engine.PlayerController)'), 'PlayerController')
    assert.equal(cppType('object(/Script/Engine.Default__Actor)'), 'Actor*')
  })

  it('maps containers recursively', () => {
    assert.equal(cppType('array(struct(/Script/CoreUObject.Vector))'), 'TArray<FVector>')
    assert.equal(cppType('set(string)'), 'TSet<FString>')
    assert.equal(cppType('map(name, struct(/Script/CoreUObject.Vector))'), 'TMap<FName, FVector>')
  })

  it('keeps an unknown Type as it was reported', () => {
    assert.equal(cppType('delegate(/Script/Engine.OnClicked)'), 'delegate(/Script/Engine.OnClicked)')
  })
})

describe('class definition', () => {
  it('renders a class block with property and function declarations', () => {
    const code = classDefinition(operation({
      result: {
        path: '/Script/UMG.KGTextBlock',
        properties: [
          { name: 'Text', type: 'text' },
          { name: 'Font', type: 'struct(/Script/SlateCore.SlateFontInfo)' },
        ],
        functions: [
          {
            name: 'SetText',
            static: false,
            returnType: '',
            parameters: [{ name: 'InText', type: 'text', direction: 'input' }],
          },
          {
            name: 'GetOwningPlayer',
            static: true,
            returnType: 'class(/Script/Engine.PlayerController)',
            parameters: [{ name: 'OutX', type: 'int32', direction: 'output' }],
          },
        ],
      },
    }))
    assert.equal(code, [
      '// /Script/UMG.KGTextBlock',
      'class UKGTextBlock',
      '{',
      'public:',
      '    // #region properties',
      '    FText Text;',
      '    FSlateFontInfo Font;',
      '    // #endregion',
      '    // #region BlueprintCallable functions',
      '    void SetText(FText InText);',
      '    static PlayerController GetOwningPlayer(int32& OutX);',
      '    // #endregion',
      '};',
    ].join('\n'))
  })

  it('opens as a folded outline: one region per declaration group', () => {
    const code = classDefinition(operation({
      result: {
        path: '/Script/UMG.KGTextBlock',
        properties: [{ name: 'Text', type: 'text' }, { name: 'Font', type: 'struct(/Script/SlateCore.SlateFontInfo)' }],
        functions: [
          { name: 'SetText', static: false, returnType: '', parameters: [{ name: 'InText', type: 'text', direction: 'input' }] },
          { name: 'GetText', static: false, returnType: 'text', parameters: [] },
        ],
      },
    }))
    assert.ok(code !== undefined)
    const folds = buildCodeFolds(code.split('\n'))
    const regions = folds.filter(fold => fold.kind === 'properties' || fold.kind === 'region')
    assert.deepEqual(
      regions.map(fold => [fold.kind, fold.defaultCollapsed, fold.count]),
      [['properties', true, 2], ['region', true, 2]],
    )
  })

  it('renders only the part the record carries', () => {
    const code = classDefinition(operation({
      result: {
        path: '/Script/Engine.Actor',
        properties: [{ name: 'bHidden', type: 'bool' }],
        functions: [],
      },
    }))
    assert.equal(code, [
      '// /Script/Engine.Actor',
      'class Actor',
      '{',
      'public:',
      '    // #region properties',
      '    bool bHidden;',
      '    // #endregion',
      '};',
    ].join('\n'))
  })

  it('is undefined when the record carries no readable class shape', () => {
    assert.equal(classDefinition(operation()), undefined)
    assert.equal(classDefinition(operation({ result: { path: '/Script/Engine.Actor', properties: [], functions: [] } })), undefined)
  })
})
