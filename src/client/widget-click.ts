/**
 * The Options one recorded `unreal_widget_click` call actually sent.
 *
 * A widget click is an input action, not a property read: what the reader wants
 * is which mouse button was pressed, single or double, where inside the widget,
 * and which modifier keys were held. The generic Details tables repeat the
 * widget path and add nothing, so the card shows this instead.
 *
 * The primary Remote Control call's `Options` is authoritative — it is exactly
 * the `FEditorAutomationSendClickOptions` struct the engine received — and
 * records written before a schema change fall back to the tool payload
 * (`params`). The module is plain TypeScript (no JSX) so the rule is unit-tested
 * without a DOM.
 *
 * @module dsh-unreal/client/widget-click
 */

import type { OperationView } from './wire.ts'

/** One agnostic modifier key recorded on a click. */
export type WidgetClickModifier = 'control' | 'alt' | 'shift' | 'command'

/** A normalized point inside the widget. */
export interface WidgetClickPosition {
  readonly x: string
  readonly y: string
}

/** The Options view of one widget click. */
export interface WidgetClickOptionsView {
  /** The widget the click targeted; empty when the record names none. */
  readonly widget: string
  /** Mouse button FKey name, e.g. `LeftMouseButton`; absent on an old record. */
  readonly button: string | undefined
  /** Single or double click. */
  readonly clickType: 'single' | 'double'
  /** Normalized position inside the widget; absent on an old record. */
  readonly position: WidgetClickPosition | undefined
  /** Modifier keys held during the click, in a stable order. */
  readonly modifiers: readonly WidgetClickModifier[]
}

/** Whether a value is a plain JSON object. */
function isRecordValue(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * Parse one record payload as JSON.
 *
 * @param text - nested-JSON text stored on the record.
 * @returns the object, or `undefined` when it is absent/unreadable.
 */
function parseRecord(text: string | undefined): Record<string, unknown> | undefined {
  if (text === undefined || text.trim() === '') return undefined
  try {
    const value = JSON.parse(text) as unknown
    return isRecordValue(value) ? value : undefined
  } catch {
    return undefined
  }
}

/** A non-empty trimmed string, or `undefined`. */
function textOf(value: unknown): string | undefined {
  if (typeof value === 'string' && value.trim() !== '') return value
  return undefined
}

/** One numeric scalar as display text, preserving the recorded spelling. */
function numberText(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  const text = textOf(value)
  if (text === undefined) return undefined
  const parsed = Number(text)
  return Number.isFinite(parsed) ? text : undefined
}

/** The mouse button of the sent Options, else the payload's own field. */
function buttonOf(
  options: Record<string, unknown> | undefined,
  params: Record<string, unknown> | undefined,
): string | undefined {
  return textOf(options?.['Button']) ?? textOf(params?.['button'])
}

/** The wire value of `EEditorAutomationClickType::Single` (`EditorAutomationInputLibrary.h`). */
const CLICK_TYPE_SINGLE = 0
/** The wire value of `EEditorAutomationClickType::Double`. */
const CLICK_TYPE_DOUBLE = 1

/**
 * Whether the sent click was a double click.
 *
 * `Options.ClickType` is `EEditorAutomationClickType` on the wire: `0` is
 * `Single`, `1` is `Double`. Only those two values exist, so anything that is
 * not the double value (including a record that predates the RC capture) is a
 * single click.
 */
function isDoubleClick(
  options: Record<string, unknown> | undefined,
  params: Record<string, unknown> | undefined,
): boolean {
  const clickType = options?.['ClickType']
  if (clickType !== undefined) {
    const value = Number(clickType)
    if (value === CLICK_TYPE_SINGLE) return false
    if (value === CLICK_TYPE_DOUBLE) return true
  }
  return params?.['clickType'] === 'double'
}

/** The normalized click point of the sent Options, else the payload's own fields. */
function positionOf(
  options: Record<string, unknown> | undefined,
  params: Record<string, unknown> | undefined,
): WidgetClickPosition | undefined {
  const sent = options?.['RelativePosition']
  if (isRecordValue(sent)) {
    const x = numberText(sent['X'])
    const y = numberText(sent['Y'])
    if (x !== undefined && y !== undefined) return { x, y }
  }
  const x = numberText(params?.['relativeX'])
  const y = numberText(params?.['relativeY'])
  return x === undefined || y === undefined ? undefined : { x, y }
}

/** The modifier keys the sent Options held, in a stable order. */
function modifiersOf(options: Record<string, unknown> | undefined): readonly WidgetClickModifier[] {
  const sent = options?.['ModifierKeys']
  if (!isRecordValue(sent)) return []
  const candidates: ReadonlyArray<readonly [string, WidgetClickModifier]> = [
    ['bControl', 'control'],
    ['bAlt', 'alt'],
    ['bShift', 'shift'],
    ['bCommand', 'command'],
  ]
  return candidates.flatMap(([field, modifier]) =>
    sent[field] === true || sent[field] === 'true' ? [modifier] : [])
}

/** The canonical Type of the click-type enum. It is the plugin's own engine enum. */
export const WIDGET_CLICK_ENUM_TYPE = 'enum(/Script/EditorAutomation.EEditorAutomationClickType)'

/**
 * The canonical Type of the click-type enum, for labelling the recorded 0/1 with
 * the Engine's own entry names instead of a hand-written phrase.
 *
 * The record's Details carry the reflected shape of the Options struct, so the
 * Type comes from the record; a row written before typed Details existed falls
 * back to the plugin's own enum, whose values are stable.
 *
 * @param operation - the recorded widget click.
 * @returns a canonical `enum(...)` Type.
 */
export function widgetClickEnumType(operation: OperationView): string {
  const inputs = operation.details?.sections.find(section => section.kind === 'inputs')
  const options = inputs?.fields?.find(field => field.name === 'Options')
  const clickType = options?.members?.find(member => member.name === 'ClickType')
  const type = clickType?.type
  return type !== undefined && type.startsWith('enum(') && type.endsWith(')')
    ? type
    : WIDGET_CLICK_ENUM_TYPE
}

/**
 * Read one widget-click record into the Options the card shows.
 *
 * @param operation - the recorded call.
 * @returns the Options view; `undefined` when the record carries no readable
 *   click parameters at all (the card then keeps its generic Details view).
 */
export function widgetClickOptions(operation: OperationView): WidgetClickOptionsView | undefined {
  const call = operation.rcCalls?.[0]
  const sentParameters = parseRecord(call?.parametersJson)
  const sentOptions = isRecordValue(sentParameters?.['Options'])
    ? sentParameters['Options'] as Record<string, unknown>
    : undefined
  const params = isRecordValue(operation.params) ? operation.params : undefined
  if (sentOptions === undefined && params === undefined) return undefined

  const widget = textOf(params?.['objectPath'])
    ?? textOf(sentParameters?.['Widget'])
    ?? operation.objectPath
    ?? ''
  return {
    widget,
    button: buttonOf(sentOptions, params),
    clickType: isDoubleClick(sentOptions, params) ? 'double' : 'single',
    position: positionOf(sentOptions, params),
    modifiers: modifiersOf(sentOptions),
  }
}
