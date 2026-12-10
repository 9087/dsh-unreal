/**
 * One DataTable row painted as a typed header/value table.
 *
 * The row struct decides how each cell reads: a bool is a checkbox, a string is
 * quoted, an enum shows its entry name (never the raw number), and a nested
 * struct opens into its own key/value rows like the Details tree. The scroll
 * wrapper keeps a wide row-schema usable inside the narrow card.
 *
 * @module dsh-unreal/client/datatable-table
 */

import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'

import css from './panel.module.css'
import type { MsgKey } from './locales.ts'
import { cellText } from './datatable-row.ts'
import {
  boolValue,
  cellKind,
  elementTypeOf,
  memberFor,
  numberText,
  quotedText,
} from './datatable-typed.ts'
import { cachedEnumEntry, ensureEnumEntries, enumEntryLabel } from './enum-cache.ts'
import { fetchDataTableRowStruct, fetchMembers } from './wire.ts'
import type { DetailMemberTypeView, RpcCaller } from './wire.ts'

/** Members fetched per struct Type, shared across cards on the page. */
const membersCache = new Map<string, Promise<readonly DetailMemberTypeView[] | undefined>>()

/** Row struct Types fetched per table, shared across cards on the page. */
const rowStructCache = new Map<string, Promise<string | undefined>>()

function rowStructFor(caller: RpcCaller | undefined, dataTable: string): Promise<string | undefined> {
  const cached = rowStructCache.get(dataTable)
  if (cached !== undefined) return cached
  if (caller === undefined) return Promise.resolve(undefined)
  const request = fetchDataTableRowStruct(caller, dataTable, new AbortController().signal).catch(() => undefined)
  rowStructCache.set(dataTable, request)
  return request
}

/** The row struct Type plus whether the live lookup finished. */
interface RowStructResolution {
  readonly type: string | undefined
  /** True once the lookup either answered or failed. */
  readonly settled: boolean
}

/**
 * The row struct Type for one table.
 *
 * The DataTable is asked live by path, so rows written before the row tools
 * carried types — and tables whose row struct changed since — render by the
 * current schema. The record's stored type only stands in while the lookup runs
 * and remains a fallback when the table can no longer be read.
 */
function useRowStructType(
  caller: RpcCaller | undefined,
  dataTable: string | undefined,
  provided: string | undefined,
): RowStructResolution {
  const [fetched, setFetched] = useState<string | undefined>(undefined)
  const [settled, setSettled] = useState(false)
  useEffect(() => {
    if (dataTable === undefined || caller === undefined) {
      setFetched(undefined)
      setSettled(true)
      return
    }
    let alive = true
    setSettled(false)
    void rowStructFor(caller, dataTable).then(value => {
      if (!alive) return
      setFetched(value)
      setSettled(true)
    })
    return () => { alive = false }
  }, [caller, dataTable])
  return { type: fetched ?? provided, settled }
}

function membersFor(caller: RpcCaller | undefined, type: string): Promise<readonly DetailMemberTypeView[] | undefined> {
  const cached = membersCache.get(type)
  if (cached !== undefined) return cached
  if (caller === undefined) return Promise.resolve(undefined)
  const request = fetchMembers(caller, type, new AbortController().signal).catch(() => undefined)
  membersCache.set(type, request)
  return request
}

/** Resolve one struct Type's reflected members. */
function useMembers(caller: RpcCaller | undefined, type: string | undefined): readonly DetailMemberTypeView[] | undefined {
  const [members, setMembers] = useState<readonly DetailMemberTypeView[] | undefined>(undefined)
  useEffect(() => {
    if (type === undefined) {
      setMembers(undefined)
      return
    }
    let alive = true
    void membersFor(caller, type).then(value => {
      if (alive) setMembers(value)
    })
    return () => { alive = false }
  }, [caller, type])
  return members
}

/** One enum cell: the entry name for a numeric value, the name itself otherwise. */
function EnumCell({ caller, type, value }: { readonly caller?: RpcCaller | undefined; readonly type: string; readonly value: unknown }): ReactNode {
  const [label, setLabel] = useState<string | undefined>(typeof value === 'string' ? value : undefined)
  useEffect(() => {
    if (typeof value === 'string') {
      setLabel(value)
      return
    }
    if (typeof value !== 'number') {
      setLabel(undefined)
      return
    }
    const cached = cachedEnumEntry(type, value)
    if (cached !== undefined) {
      setLabel(enumEntryLabel(cached))
      return
    }
    setLabel(undefined)
    if (caller === undefined) return
    let alive = true
    void ensureEnumEntries(caller, type, new AbortController().signal).then(entries => {
      if (!alive) return
      const entry = entries.get(value)
      setLabel(entry === undefined ? String(value) : enumEntryLabel(entry))
    })
    return () => { alive = false }
  }, [caller, type, value])
  return <span className={css.datatableEnum}>{label ?? cellText(value)}</span>
}

/** One nested struct cell: its members as key/value rows. */
function StructCell({ caller, type, value }: { readonly caller?: RpcCaller | undefined; readonly type: string; readonly value: unknown }): ReactNode {
  const members = useMembers(caller, type)
  const record = value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
  if (record === undefined) return <span className={css.mono}>{cellText(value)}</span>
  if (members === undefined) return <span className={css.mono}>{cellText(value)}</span>
  return (
    <div className={css.datatableNested}>
      {Object.entries(record).map(([key, child]) => {
        const member = memberFor(members, key)
        return (
          <div className={css.datatableNestedRow} key={key}>
            <span className={css.datatableNestedKey}>{key}</span>
            <span className={css.datatableNestedValue}>
              <TypedCell caller={caller} type={member?.type} value={child} depth={1} />
            </span>
          </div>
        )
      })}
    </div>
  )
}

/** One cell rendered by its member Type. */
function TypedCell({
  caller,
  type,
  value,
  depth,
}: {
  readonly caller?: RpcCaller | undefined
  readonly type: string | undefined
  readonly value: unknown
  readonly depth: number
}): ReactNode {
  if (depth > 2) return <span className={css.mono}>{cellText(value)}</span>
  const kind = cellKind(type)
  switch (kind) {
    case 'bool': {
      const checked = boolValue(value)
      if (checked === undefined) return <span className={css.mono}>{cellText(value)}</span>
      return <input className={css.datatableBool} type="checkbox" checked={checked} readOnly disabled tabIndex={-1} />
    }
    case 'string':
    case 'text':
    case 'name':
      return <span className={css.datatableString}>{quotedText(value)}</span>
    case 'enum':
      return <EnumCell caller={caller} type={type ?? ''} value={value} />
    case 'struct':
      return <StructCell caller={caller} type={type ?? ''} value={value} />
    case 'array':
    case 'set': {
      const elementType = elementTypeOf(type ?? '')
      if (!Array.isArray(value)) return <span className={css.mono}>{cellText(value)}</span>
      return (
        <span className={css.mono}>
          {'['}
          {value.map((item, index) => (
            <span key={String(index)}>
              {index === 0 ? '' : ', '}
              <TypedCell caller={caller} type={elementType} value={item} depth={depth + 1} />
            </span>
          ))}
          {']'}
        </span>
      )
    }
    case 'number':
      return <span className={css.mono}>{numberText(value)}</span>
    case 'map':
    case 'unknown':
      return <span className={css.mono}>{cellText(value)}</span>
  }
}

/** Props of one row table. */
export interface DataTableRowTableProps {
  /** The parsed row, key order preserved. */
  readonly values: Readonly<Record<string, unknown>>
  /** Canonical `struct(...)` Type of the table's row struct, when known. */
  readonly rowStructType?: string | undefined
  /** The table the row belongs to; resolves the row struct for old records. */
  readonly dataTable?: string | undefined
  /** Host caller, for member and enum lookups. */
  readonly caller?: RpcCaller | undefined
  /** Localized lookup for the missing-schema note. */
  readonly tr?: ((key: MsgKey) => string) | undefined
}

/**
 * Render one DataTable row as a typed header/value table.
 *
 * @param props - the row values, its struct Type and the host caller.
 * @returns the table element.
 */
export function DataTableRowTable({ values, rowStructType, dataTable, caller, tr }: DataTableRowTableProps): ReactNode {
  const resolution = useRowStructType(caller, dataTable, rowStructType)
  const members = useMembers(caller, resolution.type)
  const headers = Object.keys(values)
  const localeText = tr ?? ((key: MsgKey): string => key)
  const schemaMissing = dataTable !== undefined && resolution.settled && resolution.type === undefined
  return (
    <>
      {schemaMissing && (
        <div className={css.detailNote} data-unreal-datatable-schema-missing>
          {localeText('custom.datatable.schemaUnavailable')}
        </div>
      )}
      <div className={css.datatableTableScroll} data-unreal-datatable-table>
      <table className={css.datatableTable}>
        <thead>
          <tr>
            {headers.map(header => {
              const member = members === undefined ? undefined : memberFor(members, header)
              return (
                <th key={header} scope="col" title={member?.type ?? header}>
                  {member?.name ?? header}
                </th>
              )
            })}
          </tr>
        </thead>
        <tbody>
          <tr>
            {headers.map((header, index) => {
              const member = members === undefined ? undefined : memberFor(members, header)
              return (
                <td key={`${header}:${String(index)}`}>
                  <TypedCell caller={caller} type={member?.type} value={values[header]} depth={0} />
                </td>
              )
            })}
          </tr>
        </tbody>
      </table>
      </div>
    </>
  )
}
