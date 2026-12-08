/**
 * The entry list of one `unreal_get_enum_info` record, as its custom card draws it.
 *
 * An enum lookup is a listing, so the card is the listing and nothing else: the
 * resolved enum path opens it, and one line per entry reads `value = Name`, with
 * the Engine display name appended only when it spells the entry differently. The
 * generic parameter tables are still one menu click away under Details.
 *
 * @module dsh-unreal/client/enum-info
 */

import type { OperationView } from './wire.ts'

/** One enum entry, decoded from a record. */
export interface EnumEntryRowView {
  /** The entry's C++ name. */
  readonly name: string
  /** The entry's numeric value on the wire. */
  readonly value: number
  /** The Engine display name; empty when the entry has none. */
  readonly displayName: string
}

/** The data the enum-info card draws. */
export interface EnumInfoCardView {
  /** Canonical Type the record described; empty when unknown. */
  readonly type: string
  /** Resolved enum object path; empty when the record did not carry one. */
  readonly path: string
  /** The entries, in the Engine's order. */
  readonly entries: readonly EnumEntryRowView[]
}

/** Whether a value is a plain JSON object. */
function isRecordValue(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** A non-empty trimmed string, or `undefined`. */
function textOf(value: unknown): string | undefined {
  if (typeof value === 'string' && value.trim() !== '') return value
  return undefined
}

/** A finite number, or a numeric string; else `undefined`. */
function valueOf(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value)
  const text = textOf(value)
  if (text === undefined) return undefined
  const parsed = Number(text)
  return Number.isFinite(parsed) ? Math.trunc(parsed) : undefined
}

/** Decode one entry; `undefined` when it carries no usable name/value pair. */
function entryOf(raw: unknown): EnumEntryRowView | undefined {
  if (!isRecordValue(raw)) return undefined
  const name = textOf(raw['name'])
  const value = valueOf(raw['value'])
  if (name === undefined || value === undefined) return undefined
  return { name, value, displayName: textOf(raw['displayName']) ?? '' }
}

/**
 * The one-line text of one entry.
 *
 * The display name is dropped when it merely repeats the C++ name, so a plain
 * enum reads `0 = Single` instead of `0 = Single (Single)`.
 *
 * @param entry - one decoded entry.
 * @returns the row text.
 */
export function enumEntryLine(entry: EnumEntryRowView): string {
  const display = entry.displayName === '' || entry.displayName === entry.name
    ? ''
    : ` (${entry.displayName})`
  return `${String(entry.value)} = ${entry.name}${display}`
}

/**
 * Read one enum-info record into the list the card draws.
 *
 * @param operation - the recorded lookup.
 * @returns the enum Type, path and entries; `undefined` when the record carries
 *   no readable entries at all (the card then keeps its generic Details view).
 */
export function enumInfoCard(operation: OperationView): EnumInfoCardView | undefined {
  const result = isRecordValue(operation.result) ? operation.result : undefined
  if (result === undefined) return undefined
  const rawEntries = Array.isArray(result['rows']) ? result['rows'] : []
  const entries = rawEntries.flatMap((raw) => {
    const entry = entryOf(raw)
    return entry === undefined ? [] : [entry]
  })
  if (entries.length === 0) return undefined
  return {
    type: textOf(result['targetType']) ?? operation.targetType ?? '',
    path: textOf(result['path']) ?? '',
    entries,
  }
}
