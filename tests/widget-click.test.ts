/**
 * Unit tests for the widget-click card: the title puts the widget right after
 * the action's colon, and the body is the sent Options (button, click type,
 * point, modifiers) instead of a parameter table.
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { actionTitle } from '../src/client/card-title.ts'
import type { MsgKey } from '../src/client/locales.ts'
import { WIDGET_CLICK_ENUM_TYPE, widgetClickEnumType, widgetClickOptions } from '../src/client/widget-click.ts'
import type { OperationView } from '../src/client/wire.ts'

const WIDGET = '/Game/UI/WBP.WBP:WidgetTree.Key_7'
const INPUT_LIBRARY = '/Script/EditorAutomation.Default__EditorAutomationInputLibrary'

/** One widget-click record with the fields the card reads. */
function operation(overrides: Partial<OperationView> = {}): OperationView {
  return { id: 'click-1', time: 1_700_000_000_000, tool: 'unreal_widget_click', ok: true, ...overrides }
}

/** The primary RC call a recorded widget click carries. */
function sendClick(parameters: Record<string, unknown>): OperationView['rcCalls'] {
  return [{
    objectPath: INPUT_LIBRARY,
    functionName: 'SendClick',
    parametersJson: JSON.stringify(parameters),
    outParametersJson: '{}',
  }]
}

/** A translator over the two templates the title uses. */
function translator(): (key: MsgKey) => string {
  const base: Partial<Record<MsgKey, string>> = {
    'card.widgetClick': 'Click Widget: {name}',
    'tool.widget_click': 'Click Widget',
  }
  return key => base[key] ?? String(key)
}

describe('widget click Options', () => {
  it('reads the sent Options: button, double click, point and modifiers', () => {
    const options = widgetClickOptions(operation({
      objectPath: WIDGET,
      params: { objectPath: WIDGET, button: 'RightMouseButton', clickType: 'double', relativeX: 0.25, relativeY: 0.75 },
      rcCalls: sendClick({
        Widget: WIDGET,
        Options: {
          Button: 'RightMouseButton',
          ClickType: 1,
          RelativePosition: { X: '0.25', Y: '0.75' },
          ModifierKeys: { bControl: 'true', bShift: 'true' },
        },
      }),
    }))
    assert.deepEqual(options, {
      widget: WIDGET,
      button: 'RightMouseButton',
      clickType: 'double',
      position: { x: '0.25', y: '0.75' },
      modifiers: ['control', 'shift'],
    })
  })

  it('falls back to the tool payload when an old record has no RC calls', () => {
    const options = widgetClickOptions(operation({
      params: { objectPath: WIDGET, button: 'LeftMouseButton', clickType: 'single', relativeX: 0.5, relativeY: 0.5 },
    }))
    assert.deepEqual(options, {
      widget: WIDGET,
      button: 'LeftMouseButton',
      clickType: 'single',
      position: { x: '0.5', y: '0.5' },
      modifiers: [],
    })
  })

  it('maps the sent enum value: ClickType 0 is single, 1 is double', () => {
    const options = (clickType: number): string | undefined => widgetClickOptions(operation({
      objectPath: WIDGET,
      rcCalls: sendClick({
        Widget: WIDGET,
        Options: { Button: 'LeftMouseButton', ClickType: clickType, RelativePosition: { X: '0.5', Y: '0.5' } },
      }),
    }))?.clickType
    assert.equal(options(0), 'single')
    assert.equal(options(1), 'double')
  })

  it('is undefined when the record carries no click parameters at all', () => {
    assert.equal(widgetClickOptions(operation()), undefined)
  })
})

describe('widget click enum type', () => {
  it('reads the click-type enum from the recorded Details shape', () => {
    const recorded = operation({
      details: {
        v: 1,
        sections: [{
          kind: 'inputs',
          fields: [{
            name: 'Options',
            type: 'struct(/Script/EditorAutomation.EditorAutomationSendClickOptions)',
            members: [
              { name: 'Button', type: 'string' },
              { name: 'ClickType', type: 'enum(/Script/EditorAutomation.EEditorAutomationClickType)' },
            ],
          }],
        }],
      },
    })
    assert.equal(widgetClickEnumType(recorded), 'enum(/Script/EditorAutomation.EEditorAutomationClickType)')
  })

  it('falls back to the plugin enum for a record without Details', () => {
    assert.equal(widgetClickEnumType(operation()), WIDGET_CLICK_ENUM_TYPE)
  })
})

describe('widget click title', () => {
  it('shows the widget right after the action colon', () => {
    assert.equal(
      actionTitle(operation({ objectPath: WIDGET }), translator()),
      `Click Widget: ${WIDGET}`,
    )
  })

  it('falls back to the plain tool label when the record names no widget', () => {
    assert.equal(actionTitle(operation(), translator()), 'Click Widget')
  })

  it('reads the widget from the payload when the record objectPath is empty', () => {
    assert.equal(
      actionTitle(operation({ objectPath: '', params: { objectPath: WIDGET } }), translator()),
      `Click Widget: ${WIDGET}`,
    )
  })
})
