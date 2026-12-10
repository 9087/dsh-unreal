/**
 * Turn one DataTable row into a header/value table.
 *
 * The wire row is ordinary JSON (UE 5.8 writes camelCase keys and enum entry
 * names, nested structs are objects), but a row is a *record*: the useful view
 * is one header per field and the values in order, not a JSON block. These pure
 * helpers keep that mapping testable outside React; the card component only
 * paints the result.
 *
 * @module dsh-unreal/client/datatable-row
 */

/** One row rendered as a table: field names and their display values. */
export interface DataTableRowTable {
  /** Column headers, in the row's own field order. */
  readonly headers: readonly string[]
  /** One display string per header. */
  readonly cells: readonly string[]
}

/**
 * Render one field value as a table cell.
 *
 * Scalars keep their JSON text; a nested struct or array is shown as its compact
 * JSON so one cell never expands into a tree inside a row.
 *
 * @param value - one field value from the parsed row.
 * @returns the display text.
 */
export function cellText(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  try {
    return JSON.stringify(value) ?? String(value)
  } catch {
    return String(value)
  }
}

/**
 * Build the table for one parsed row object.
 *
 * @param value - the parsed row.
 * @returns the table, or `undefined` when the value is not a non-empty object.
 */
export function rowTable(value: unknown): DataTableRowTable | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  const record = value as Record<string, unknown>
  const headers = Object.keys(record)
  if (headers.length === 0) return undefined
  return { headers, cells: headers.map(header => cellText(record[header])) }
}

/**
 * Build the table from the row's JSON text.
 *
 * @param json - the row JSON, when the record carries text instead of a parsed object.
 * @returns the table, or `undefined` when the text is absent or not a JSON object.
 */
export function rowTableFromJson(json: string | undefined): DataTableRowTable | undefined {
  if (json === undefined || json.trim() === '') return undefined
  try {
    return rowTable(JSON.parse(json))
  } catch {
    return undefined
  }
}

/**
 * Build the table for one `get_datatable_row` result.
 *
 * The tool returns both the parsed `row` and the raw `rowJson`; prefer the parsed
 * object and fall back to parsing the text for older records.
 *
 * @param result - the tool result payload.
 * @returns the table, or `undefined` when no row could be read.
 */
export function rowTableFromResult(result: Record<string, unknown> | undefined): DataTableRowTable | undefined {
  if (result === undefined) return undefined
  const parsed = rowTable(result['row'])
  if (parsed !== undefined) return parsed
  const json = result['rowJson']
  return typeof json === 'string' ? rowTableFromJson(json) : undefined
}

/**
 * Read one parsed row as a record.
 *
 * @param value - a value that may be a row object.
 * @returns the record, or `undefined` for anything else.
 */
export function rowObject(value: unknown): Record<string, unknown> | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  return value as Record<string, unknown>
}

/**
 * Parse one row's JSON text into a record.
 *
 * @param json - the row JSON.
 * @returns the record, or `undefined` when absent/unparseable.
 */
export function rowObjectFromJson(json: string | undefined): Record<string, unknown> | undefined {
  if (json === undefined || json.trim() === '') return undefined
  try {
    return rowObject(JSON.parse(json))
  } catch {
    return undefined
  }
}

/**
 * Read the row object from one `get_datatable_row` result.
 *
 * @param result - the tool result payload.
 * @returns the record, or `undefined` when no row could be read.
 */
export function rowObjectFromResult(result: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (result === undefined) return undefined
  const parsed = rowObject(result['row'])
  if (parsed !== undefined) return parsed
  const json = result['rowJson']
  return typeof json === 'string' ? rowObjectFromJson(json) : undefined
}