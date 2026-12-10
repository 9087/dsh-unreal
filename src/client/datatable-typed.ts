/**
 * Type-aware presentation of DataTable row cells.
 *
 * A DataTable row is strongly typed: the row struct says which field is a bool,
 * an enum, a string or a nested struct. The plain JSON form loses that (a bool
 * becomes `true` text, an enum becomes a bare number), so the card asks for the
 * row struct's members and renders each cell like the Details tree does: a
 * checkbox for bool, a quoted string, the enum entry name, and nested rows for a
 * struct.
 *
 * Everything here is pure; the component only fetches members/enums by Type.
 *
 * @module dsh-unreal/client/datatable-typed
 */

import type { DetailMemberTypeView } from './wire.ts'

/** How one cell is presented. */
export type DataTableCellKind =
  | 'bool'
  | 'string'
  | 'text'
  | 'name'
  | 'enum'
  | 'struct'
  | 'array'
  | 'set'
  | 'map'
  | 'number'
  | 'unknown'

/** Canonical member Type → the cell it renders as. */
export function cellKind(type: string | undefined): DataTableCellKind {
  if (type === undefined) return 'unknown'
  const canonical = type.trim()
  if (canonical === 'bool') return 'bool'
  if (canonical === 'string') return 'string'
  if (canonical === 'text') return 'text'
  if (canonical === 'name') return 'name'
  if (canonical.startsWith('enum(')) return 'enum'
  if (canonical.startsWith('struct(')) return 'struct'
  if (canonical.startsWith('array(')) return 'array'
  if (canonical.startsWith('set(')) return 'set'
  if (canonical.startsWith('map(')) return 'map'
  if (
    canonical === 'byte'
    || canonical === 'int8'
    || canonical === 'int16'
    || canonical === 'int32'
    || canonical === 'int64'
    || canonical === 'uint8'
    || canonical === 'uint16'
    || canonical === 'uint32'
    || canonical === 'uint64'
    || canonical === 'float'
    || canonical === 'double'
  ) {
    return 'number'
  }
  return 'unknown'
}

/** Whether a cell kind shows its text quoted. */
export function isQuotedKind(kind: DataTableCellKind): boolean {
  return kind === 'string' || kind === 'text' || kind === 'name'
}

/** The element Type of an array/set, or `undefined` for anything else. */
export function elementTypeOf(type: string): string | undefined {
  const match = /^(?:array|set)\((.*)\)$/u.exec(type.trim())
  return match?.[1]?.trim()
}

/** The inner Type of a `struct(...)`/`enum(...)` canonical Type. */
export function innerTypeOf(type: string): string {
  const match = /^(?:struct|enum)\((.*)\)$/u.exec(type.trim())
  return match?.[1]?.trim() ?? type.trim()
}

/** Read one cell value as a boolean, accepting the JSON and text spellings. */
export function boolValue(value: unknown): boolean | undefined {
  if (typeof value === 'boolean') return value
  if (typeof value === 'number') return value !== 0
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase()
    if (normalized === 'true' || normalized === '1') return true
    if (normalized === 'false' || normalized === '0') return false
  }
  return undefined
}

/** A string cell's quoted text. */
export function quotedText(value: unknown): string {
  return JSON.stringify(value === undefined ? '' : String(value)) ?? '""'
}

/**
 * Find the row struct member behind one JSON key.
 *
 * UE 5.8 writes camelCase row keys while the reflected member keeps its C++
 * name, so the lookup is case-insensitive and also tolerates the leading
 * lowercase differences: `mirrorEntryType` finds `MirrorEntryType`.
 *
 * @param members - the row struct's reflected members.
 * @param key - the row object's key.
 * @returns the member, or `undefined` when the row has no such field.
 */
export function memberFor(
  members: readonly DetailMemberTypeView[],
  key: string,
): DetailMemberTypeView | undefined {
  const wanted = key.trim().toLowerCase()
  return members.find(member => member.name.toLowerCase() === wanted)
}

/** A number's display text without exponent surprises for the common cases. */
export function numberText(value: unknown): string {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return String(value)
}
