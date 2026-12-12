/**
 * Tool-specific card customizations.
 *
 * A customization is a client-side render function keyed by tool name. It composes
 * the shared Details building blocks (`RcCallDetails`, `CallsDetails`,
 * `DefaultDetailsView`, `KeyValueRows`) into whatever the tool's card should show;
 * it never changes the Details view itself, and Raw data is always untouched.
 *
 * `CustomCardBody` is the one shared wrapper every customization runs in: it puts
 * the custom content first and, when the record failed, the same short failure line
 * the Details view uses below it.
 *
 * @module dsh-unreal/client/card-customizations
 */

import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'

import css from './panel.module.css'
import { FailureNotice } from './card-failure.tsx'
import { CallsDetails, DefaultDetailsView, KeyValueRows, ListCard, PropertyChangeSection, PropertyValueSection, RcCallDetails, ScreenshotSection } from './details-view.tsx'
import type { ListCardRow, Tr } from './details-view.tsx'
import { enumEntryLine, enumInfoCard } from './enum-info.ts'
import { cachedEnumEntry, ensureEnumEntries, enumEntryLabel } from './enum-cache.ts'
import { classDefinition } from './class-definition.ts'
import { shortObjectName } from './card-title.ts'
import { formatValue, typeLeaf } from './format.ts'
import { TypeScriptCodeBlock } from './typescript-code.tsx'
import { DataTableRowTable } from './datatable-table.tsx'
import { rowObjectFromJson, rowObjectFromResult } from './datatable-row.ts'
import { typeLabel } from './type-label.ts'
import { type WidgetClickModifier, type WidgetClickOptionsView, widgetClickEnumType, widgetClickOptions } from './widget-click.ts'
import type { MsgKey } from './locales.ts'
import type { OperationView, RpcCaller } from './wire.ts'

/** The render context one customization receives. */
export interface CardRenderContext {
  /** The record the card is for. */
  readonly operation: OperationView
  /** Message lookup for this seat's language. */
  readonly tr: Tr
  /** Channel caller, for content that still needs host data (images, signatures). */
  readonly caller?: RpcCaller | undefined
  /** The shared building blocks a customization composes. */
  readonly components: {
    readonly DefaultDetailsView: typeof DefaultDetailsView
    readonly RcCallDetails: typeof RcCallDetails
    readonly CallsDetails: typeof CallsDetails
    readonly KeyValueRows: typeof KeyValueRows
  }
}

/** One tool's custom card. */
export interface CardCustomization {
  /** Optional record predicate; when it says no, the card has no custom view. */
  readonly match?: ((operation: OperationView) => boolean) | undefined
  /** The custom body. Return `undefined` to show only the shared failure line. */
  readonly render: (context: CardRenderContext) => ReactNode
}

/** Tool name → customizations, first matching entry wins. */
const registry = new Map<string, readonly CardCustomization[]>()

/**
 * Register one tool's custom card.
 *
 * @param tool - wire tool name, e.g. `unreal_ping`.
 * @param customization - its renderer (and optional predicate).
 * @returns an unregister function, for tests and hot reload.
 */
export function registerCardCustomization(tool: string, customization: CardCustomization): () => void {
  const current = registry.get(tool) ?? []
  registry.set(tool, [...current, customization])
  return () => {
    const remaining = (registry.get(tool) ?? []).filter(candidate => candidate !== customization)
    if (remaining.length === 0) registry.delete(tool)
    else registry.set(tool, remaining)
  }
}

/**
 * The customization a record should use, if any.
 *
 * @param operation - the recorded call.
 * @returns the matching customization, or `undefined` when the card has no custom view.
 */
export function resolveCardCustomization(operation: OperationView): CardCustomization | undefined {
  return (registry.get(operation.tool) ?? []).find(candidate =>
    candidate.match === undefined || candidate.match(operation))
}

/**
 * One parsed object from the record's nested-JSON text.
 *
 * @param text - JSON text stored on the record.
 * @returns the object, or `undefined` when it is absent/unreadable.
 */
function parseRecord(text: string | undefined): Record<string, unknown> | undefined {
  if (text === undefined || text.trim() === '') return undefined
  try {
    const value = JSON.parse(text) as unknown
    return value !== null && typeof value === 'object' && !Array.isArray(value)
      ? value as Record<string, unknown>
      : undefined
  } catch {
    return undefined
  }
}

/** The editor identity a ping record reported: from the GetEditorInfo call, else its result. */
export function pingIdentity(operation: OperationView): { readonly processId?: string; readonly projectDir?: string } | undefined {
  const call = operation.rcCalls?.find(candidate => candidate.functionName === 'GetEditorInfo')
  const outInfo = parseRecord(call?.outParametersJson)?.['OutInfo']
  const fromCall = outInfo !== null && typeof outInfo === 'object' && !Array.isArray(outInfo)
    ? outInfo as Record<string, unknown>
    : undefined
  const result = operation.result !== null && typeof operation.result === 'object' && !Array.isArray(operation.result)
    ? operation.result as Record<string, unknown>
    : undefined
  const processId = fromCall?.['ProcessId'] ?? result?.['processId']
  const projectDir = fromCall?.['ProjectDir'] ?? result?.['projectDir']
  const id = typeof processId === 'string' || typeof processId === 'number' ? String(processId) : undefined
  const dir = typeof projectDir === 'string' && projectDir !== '' ? projectDir : undefined
  if (id === undefined && dir === undefined) return undefined
  return {
    ...(id === undefined ? {} : { processId: id }),
    ...(dir === undefined ? {} : { projectDir: dir }),
  }
}

registerCardCustomization('unreal_ping', {
  render: ({ operation, tr }) => {
    const identity = pingIdentity(operation)
    if (identity === undefined) {
      return operation.ok ? <div className={css.detailNote}>{tr('custom.noEditorIdentity')}</div> : undefined
    }
    return (
      <KeyValueRows rows={[
        ...(identity.projectDir === undefined ? [] : [{ label: tr('info.projectDir'), value: identity.projectDir }]),
        ...(identity.processId === undefined ? [] : [{ label: tr('info.processId'), value: identity.processId }]),
      ]} />
    )
  },
})

/** Fill `{name}` placeholders in one localized template. */
function fillTemplate(template: string, values: Readonly<Record<string, string>>): string {
  return template.replace(/\{(\w+)\}/g, (_match, key: string) => values[key] ?? '')
}

registerCardCustomization('unreal_list_assets', {
  render: ({ operation, tr }) => {
    const data = listAssetsData(operation)
    if (data === undefined) return undefined
    const typeName = data.classPath === '' ? '' : typeLeaf(data.classPath) ?? data.classPath
    const templateKey = data.classPath === ''
      ? (data.recursive ? 'custom.listAssets.allRecursive' : 'custom.listAssets.all')
      : (data.recursive ? 'custom.listAssets.typeRecursive' : 'custom.listAssets.type')
    return (
      <div className={css.detailSection}>
        <div className={css.customSentence}>{fillTemplate(tr(templateKey), {
          dir: data.directoryPath,
          type: typeName,
        })}</div>
        {data.assets.length === 0
          ? <div className={css.detailNote}>{tr('custom.listAssets.empty')}</div>
          : (
              <div className={css.customList}>
                {data.assets.map(asset => <span className={css.customListRow} key={asset}>{asset}</span>)}
              </div>
            )}
      </div>
    )
  },
})

/** Every value the List Assets card needs, taken from the RC call first. */
interface ListAssetsData {
  readonly directoryPath: string
  readonly recursive: boolean
  readonly classPath: string
  readonly assets: readonly string[]
}

/** Whether a JSON value is a plain object. */
function isRecordValue(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * Read one List Assets record from its raw RC call, falling back to the tool payloads.
 *
 * @param operation - the recorded call.
 * @returns the directory, flags, type filter and asset paths; `undefined` when the
 *   record carries no readable parameters.
 */
export function listAssetsData(operation: OperationView): ListAssetsData | undefined {
  const call = operation.rcCalls?.[0]
  const parameters = parseRecord(call?.parametersJson)
    ?? (isRecordValue(operation.params) ? operation.params : undefined)
  if (parameters === undefined) return undefined
  const directoryPath = parameters['DirectoryPath'] ?? parameters['directoryPath'] ?? operation.objectPath
  const recursive = parameters['bRecursive'] === true
    || parameters['bRecursive'] === 'true'
    || parameters['recursive'] === true
  const classPath = parameters['ClassPath'] ?? parameters['classPath']
  const outParameters = parseRecord(call?.outParametersJson)
  const resultRecord = isRecordValue(operation.result) ? operation.result : undefined
  const rawAssets = Array.isArray(outParameters?.['OutAssets'])
    ? outParameters['OutAssets']
    : (Array.isArray(resultRecord?.['result']) ? resultRecord['result'] as unknown[] : [])
  return {
    directoryPath: typeof directoryPath === 'string' ? directoryPath : '',
    recursive,
    classPath: typeof classPath === 'string' ? classPath : '',
    assets: rawAssets.map(asset => typeof asset === 'string' ? asset : JSON.stringify(asset)),
  }
}

/** One decoded log entry. */
interface RecentLogEntry {
  readonly time: string
  readonly verbosity: number
  readonly category: string
  readonly message: string
}

/** Every value the Read Recent Log card needs, taken from the RC call first. */
interface RecentLogData {
  readonly entries: readonly RecentLogEntry[]
  readonly totalRecorded: number
  readonly truncated: boolean
  readonly minVerbosity: number
  readonly categoryFilter: string
}

/**
 * Read one GetRecentLog record from its raw RC call, falling back to the tool payloads.
 *
 * @param operation - the recorded call.
 * @returns the filtered log page; `undefined` when the record carries no readable
 *   parameters.
 */
export function recentLogData(operation: OperationView): RecentLogData | undefined {
  const call = operation.rcCalls?.[0]
  const parameters = parseRecord(call?.parametersJson)
    ?? (isRecordValue(operation.params) ? operation.params : undefined)
  if (parameters === undefined) return undefined
  const minVerbosity = Number(parameters['MinVerbosity'] ?? parameters['minVerbosity'] ?? 3)
  const category = parameters['CategoryFilter'] ?? parameters['categoryFilter']
  const outParameters = parseRecord(call?.outParametersJson)
  const page = isRecordValue(outParameters?.['OutPage'])
    ? outParameters['OutPage'] as Record<string, unknown>
    : undefined
  const resultRecord = isRecordValue(operation.result) ? operation.result : undefined
  const rawEntries = Array.isArray(page?.['Entries'])
    ? page['Entries'] as unknown[]
    : (Array.isArray(resultRecord?.['entries']) ? resultRecord['entries'] as unknown[] : [])
  const entries = rawEntries.map(entry => {
    const record = isRecordValue(entry) ? entry : {}
    return {
      time: String(record['Time'] ?? ''),
      verbosity: Number(record['Verbosity'] ?? 0),
      category: String(record['Category'] ?? ''),
      message: String(record['Message'] ?? ''),
    }
  })
  const rawTotal = page?.['TotalRecorded'] ?? resultRecord?.['totalRecorded']
  const total = Number(rawTotal ?? entries.length)
  return {
    entries,
    totalRecorded: Number.isFinite(total) ? total : entries.length,
    truncated: page?.['bTruncated'] === 'true'
      || page?.['bTruncated'] === true
      || resultRecord?.['truncated'] === true,
    minVerbosity: Number.isFinite(minVerbosity) ? minVerbosity : 3,
    categoryFilter: typeof category === 'string' ? category : '',
  }
}

/** The locale key of one verbosity level's label. */
function logLevelKey(verbosity: number): 'custom.recentLog.level.fatal' | 'custom.recentLog.level.error' | 'custom.recentLog.level.warning' {
  if (verbosity === 1) return 'custom.recentLog.level.fatal'
  if (verbosity === 2) return 'custom.recentLog.level.error'
  return 'custom.recentLog.level.warning'
}

/** The severity colour class of one verbosity level. */
function logLevelClass(verbosity: number): string {
  if (verbosity === 1) return css.logLevelFatal ?? ''
  if (verbosity === 2) return css.logLevelError ?? ''
  if (verbosity === 3) return css.logLevelWarning ?? ''
  return ''
}

registerCardCustomization('unreal_get_recent_log', {
  render: ({ operation, tr }) => {
    if (!operation.ok) return undefined
    const data = recentLogData(operation)
    if (data === undefined) return undefined
    const level = tr(logLevelKey(data.minVerbosity))
    const hasCategory = data.categoryFilter !== ''
    const count = data.entries.length
    const summaryKey = count === 1
      ? (hasCategory ? 'custom.recentLog.summaryOneCategory' : 'custom.recentLog.summaryOne')
      : (hasCategory ? 'custom.recentLog.summaryCategory' : 'custom.recentLog.summary')
    return (
      <div className={css.detailSection}>
        <div className={css.customSentence}>{fillTemplate(tr(summaryKey), {
          count: String(count),
          level,
          category: data.categoryFilter,
        })}</div>
        {count === 0
          ? <div className={css.detailNote}>{tr('custom.recentLog.empty')}</div>
          : (
              <div className={css.logList}>
                {data.entries.map((entry, index) => (
                  <div className={css.logRow} key={`${entry.time}-${String(index)}`}>
                    <span className={css.logTime}>{entry.time}</span>
                    <span className={`${css.logLevel} ${logLevelClass(entry.verbosity)}`.trim()}>
                      {tr(logLevelKey(entry.verbosity))}
                    </span>
                    <span className={css.logCategory}>{entry.category}</span>
                    <span className={css.logMessage}>{entry.message}</span>
                  </div>
                ))}
              </div>
            )}
        {data.totalRecorded > 0 && (
          <div className={css.detailNote}>
            {fillTemplate(tr('custom.recentLog.total'), { total: String(data.totalRecorded) })}
          </div>
        )}
        {data.truncated && <div className={css.detailNote}>{tr('custom.recentLog.truncated')}</div>}
      </div>
    )
  },
})

/** The folders of one ListFolders record, taken from the RC call first. */
interface ListFoldersData {
  readonly directoryPath: string
  readonly recursive: boolean
  readonly folders: readonly string[]
}

export function listFoldersData(operation: OperationView): ListFoldersData | undefined {
  const call = operation.rcCalls?.[0]
  const parameters = parseRecord(call?.parametersJson)
    ?? (isRecordValue(operation.params) ? operation.params : undefined)
  if (parameters === undefined) return undefined
  const directoryPath = parameters['DirectoryPath'] ?? parameters['directoryPath']
  const recursive = parameters['bRecursive'] === true
    || parameters['bRecursive'] === 'true'
    || parameters['recursive'] === true
  const outParameters = parseRecord(call?.outParametersJson)
  const resultRecord = isRecordValue(operation.result) ? operation.result : undefined
  const raw = Array.isArray(outParameters?.['OutFolders'])
    ? outParameters['OutFolders']
    : (Array.isArray(resultRecord?.['result']) ? resultRecord['result'] as unknown[] : [])
  return {
    directoryPath: typeof directoryPath === 'string' ? directoryPath : '',
    recursive,
    folders: raw.map(folder => String(folder)),
  }
}

registerCardCustomization('unreal_list_folders', {
  render: ({ operation, tr }) => {
    const data = listFoldersData(operation)
    if (data === undefined) return undefined
    const templateKey = data.recursive ? 'custom.listFolders.allRecursive' : 'custom.listFolders.all'
    return (
      <div className={css.detailSection}>
        <div className={css.customSentence}>{fillTemplate(tr(templateKey), { dir: data.directoryPath })}</div>
        {data.folders.length === 0
          ? <div className={css.detailNote}>{tr('custom.listFolders.empty')}</div>
          : (
              <div className={css.customList}>
                {data.folders.map(folder => <span className={css.customListRow} key={folder}>{folder}</span>)}
              </div>
            )}
      </div>
    )
  },
})

/**
 * An enum lookup is a listing, so the custom card is the listing: one line per
 * entry reads `value = Name` (plus the Engine display name when it spells the
 * entry differently). The title already prints the enum's full path, so the card
 * body starts straight with the entries; Details still has the reflected tables.
 */
registerCardCustomization('unreal_get_enum_info', {
  render: ({ operation, tr }) => {
    const card = enumInfoCard(operation)
    if (card === undefined) return undefined
    const rows: ListCardRow[] = card.entries.map(entry => ({
      key: `${String(entry.value)}-${entry.name}`,
      text: enumEntryLine(entry),
    }))
    return <ListCard rows={rows} emptyText={tr('custom.enumInfo.empty')} />
  },
})

/**
 * A class lookup drawn as the C++-ish declaration a reader expects: one block of
 * fields and BlueprintCallable methods, not the generic property/function tables.
 */
registerCardCustomization('unreal_get_class_info', {
  render: ({ operation }) => {
    const code = classDefinition(operation)
    if (code === undefined) return undefined
    return (
      <div className={css.detailSection} data-unreal-class-definition>
        <TypeScriptCodeBlock code={code} />
      </div>
    )
  },
})

/**
 * The current Level as three plain facts: which asset, its name, and whether it
 * has unsaved changes. The generic parameter tables say nothing more.
 */
registerCardCustomization('unreal_get_current_level_info', {
  render: ({ operation, tr }) => {
    const payload = recordPayload(operation)
    if (payload === undefined) return undefined
    const levelPath = textFrom(payload, ['levelPath', 'LevelPath'])
    const levelName = textFrom(payload, ['levelName', 'LevelName'])
    const dirty = boolFrom(payload, ['dirty', 'bDirty'])
    const rows = [
      ...(levelPath === undefined ? [] : [{ label: tr('custom.level.path'), value: levelPath }]),
      ...(levelName === undefined ? [] : [{ label: tr('custom.level.name'), value: levelName }]),
      ...(dirty === undefined ? [] : [{ label: tr('custom.level.dirty'), value: dirty ? tr('raw.yes') : tr('raw.no') }]),
    ]
    if (rows.length === 0) return undefined
    return (
      <div className={css.detailSection} data-unreal-level-info>
        <KeyValueRows rows={rows} />
      </div>
    )
  },
})

/** One recorded nested-JSON text as a compact readable value. */
function nestedValueText(text: string | undefined): string | undefined {
  if (text === undefined) return undefined
  try {
    return formatValue(JSON.parse(text) as unknown)
  } catch {
    return text
  }
}

/**
 * A template-widget property write: which widget, which property, and the value
 * that was written. The record carries all three in its params.
 */
registerCardCustomization('unreal_set_umg_widget_property', {
  render: ({ operation, tr }) => {
    const params = isRecordValue(operation.params) ? operation.params : undefined
    if (params === undefined) return undefined
    const widget = textFrom(params, ['widget'])
    const propertyPath = textFrom(params, ['propertyPath'])
    const value = nestedValueText(textFrom(params, ['valueJson']))
    const rows = [
      ...(widget === undefined ? [] : [{ label: tr('custom.mutation.widget'), value: shortObjectName(widget) ?? widget }]),
      ...(propertyPath === undefined ? [] : [{ label: tr('custom.mutation.property'), value: propertyPath }]),
      ...(value === undefined ? [] : [{ label: tr('custom.mutation.value'), value }]),
    ]
    if (rows.length === 0) return undefined
    return (
      <div className={css.detailSection} data-unreal-widget-property-write>
        <KeyValueRows rows={rows} />
      </div>
    )
  },
})

/**
 * A panel-slot property write: which slot, which property, and the value that was
 * written. Same shape as the widget-property card, with the slot named instead.
 */
registerCardCustomization('unreal_set_umg_widget_slot_property', {
  render: ({ operation, tr }) => {
    const params = isRecordValue(operation.params) ? operation.params : undefined
    if (params === undefined) return undefined
    const slot = textFrom(params, ['slot'])
    const propertyPath = textFrom(params, ['propertyPath'])
    const value = nestedValueText(textFrom(params, ['valueJson']))
    const rows = [
      ...(slot === undefined ? [] : [{ label: tr('custom.mutation.slot'), value: shortObjectName(slot) ?? slot }]),
      ...(propertyPath === undefined ? [] : [{ label: tr('custom.mutation.property'), value: propertyPath }]),
      ...(value === undefined ? [] : [{ label: tr('custom.mutation.value'), value }]),
    ]
    if (rows.length === 0) return undefined
    return (
      <div className={css.detailSection} data-unreal-widget-slot-property-write>
        <KeyValueRows rows={rows} />
      </div>
    )
  },
})

/**
 * A DataTable's shape: the row struct it declares and the row names as the list.
 * The title already names the table asset, so the body is the rows themselves.
 */
registerCardCustomization('unreal_get_datatable_info', {
  render: ({ operation, tr }) => {
    const result = isRecordValue(operation.result) ? operation.result : undefined
    if (result === undefined) return undefined
    const rawNames = Array.isArray(result['rowNames']) ? result['rowNames'] : []
    const rowStructType = textFrom(result, ['rowStructType'])
    const rows: ListCardRow[] = rawNames.map((name, index) => ({
      key: `${String(index)}-${String(name)}`,
      text: String(name),
    }))
    return (
      <ListCard
        summary={rowStructType === undefined ? undefined : fillTemplate(tr('custom.datatable.struct'), { name: rowStructType })}
        rows={rows}
        emptyText={tr('custom.datatable.empty')}
      />
    )
  },
})

/** A DataTable row read: the row struct's fields as JSON, or a note that it is gone. */
registerCardCustomization('unreal_get_datatable_row', {
  render: ({ operation, tr, caller }) => {
    const result = isRecordValue(operation.result) ? operation.result : undefined
    if (result === undefined) return undefined
    if (result['found'] !== true) {
      return <div className={css.detailNote}>{tr('custom.datatable.rowMissing')}</div>
    }
    // A row is a record: paint it as the typed table it is (headers = fields).
    const values = rowObjectFromResult(result)
    if (values !== undefined) {
      return <DataTableRowTable values={values} rowStructType={textFrom(result, ['rowStructType'])} dataTable={textFrom(result, ['dataTable'])} caller={caller} tr={tr} />
    }
    const rowJson = textFrom(result, ['rowJson'])
    if (rowJson === undefined) return undefined
    return (
      <div className={css.detailSection} data-unreal-datatable-row>
        <TypeScriptCodeBlock code={rowJson} />
      </div>
    )
  },
})

/** The body of a DataTable row write: which table and row, plus the JSON written. */
function datatableWriteBody(operation: OperationView, tr: Tr, caller: RpcCaller | undefined, includeJson: boolean): ReactNode {
  const params = isRecordValue(operation.params) ? operation.params : undefined
  const table = textFrom(params, ['dataTable'])
  const rowName = textFrom(params, ['rowName'])
  const rows = [
    ...(table === undefined ? [] : [{ label: tr('custom.datatable.table'), value: table }]),
    ...(rowName === undefined ? [] : [{ label: tr('custom.datatable.rowName'), value: rowName }]),
  ]
  if (rows.length === 0) return undefined
  const rowJson = includeJson ? textFrom(params, ['rowJson']) : undefined
  const values = rowObjectFromJson(rowJson)
  const result = isRecordValue(operation.result) ? operation.result : undefined
  const rowStructType = result === undefined ? undefined : textFrom(result, ['rowStructType'])
  return (
    <div className={css.detailSection} data-unreal-datatable-write>
      <KeyValueRows rows={rows} />
      {values === undefined
        ? (rowJson === undefined ? null : <TypeScriptCodeBlock code={rowJson} />)
        : <DataTableRowTable values={values} rowStructType={rowStructType} dataTable={table} caller={caller} tr={tr} />}
    </div>
  )
}

registerCardCustomization('unreal_set_datatable_row', {
  render: ({ operation, tr, caller }) => datatableWriteBody(operation, tr, caller, true),
})

registerCardCustomization('unreal_add_datatable_row', {
  render: ({ operation, tr, caller }) => datatableWriteBody(operation, tr, caller, true),
})

registerCardCustomization('unreal_remove_datatable_row', {
  render: ({ operation, tr, caller }) => datatableWriteBody(operation, tr, caller, false),
})

/** A DataTable creation: where it landed, the row struct it was given and whether it was saved. */
registerCardCustomization('unreal_create_datatable', {
  render: ({ operation, tr }) => {
    const params = isRecordValue(operation.params) ? operation.params : undefined
    const assetPath = textFrom(params, ['assetPath'])
    const rowStructType = textFrom(params, ['rowStructType'])
    const saved = params?.['save'] === true
    const rows = [
      ...(assetPath === undefined ? [] : [{ label: tr('custom.datatable.path'), value: assetPath }]),
      ...(rowStructType === undefined || rowStructType === '' ? [] : [{ label: tr('custom.datatable.rowStructType'), value: rowStructType }]),
      { label: tr('custom.datatable.saved'), value: saved ? tr('raw.yes') : tr('raw.no') },
    ]
    return (
      <div className={css.detailSection} data-unreal-datatable-create>
        <KeyValueRows rows={rows} />
      </div>
    )
  },
})

/** A DataTable deletion: the target and whether the asset really went away. */
registerCardCustomization('unreal_delete_datatable', {
  render: ({ operation, tr }) => {
    const params = isRecordValue(operation.params) ? operation.params : undefined
    const result = isRecordValue(operation.result) ? operation.result : undefined
    const table = textFrom(params, ['dataTable'])
    const deleted = result?.['deleted'] === true
    const rows = [
      ...(table === undefined ? [] : [{ label: tr('custom.datatable.table'), value: table }]),
      { label: tr('custom.datatable.deleted'), value: deleted ? tr('raw.yes') : tr('raw.no') },
    ]
    return (
      <div className={css.detailSection} data-unreal-datatable-delete>
        <KeyValueRows rows={rows} />
      </div>
    )
  },
})

/**
 * The payload object of one record: the RC call's `OutInfo`, a nested `result`, or the
 * tool result itself.
 *
 * @param operation - the recorded call.
 * @returns the object carrying the card's fields, when readable.
 */
function recordPayload(operation: OperationView): Record<string, unknown> | undefined {
  const out = parseRecord(operation.rcCalls?.[0]?.outParametersJson)
  const info = out?.['OutInfo']
  if (isRecordValue(info)) return info
  const result = isRecordValue(operation.result) ? operation.result : undefined
  if (result !== undefined && isRecordValue(result['result'])) return result['result']
  return result
}

function textFrom(record: Record<string, unknown> | undefined, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const value = record?.[key]
    if (typeof value === 'string' && value !== '') return value
  }
  return undefined
}

function boolFrom(record: Record<string, unknown> | undefined, keys: readonly string[]): boolean | undefined {
  for (const key of keys) {
    const value = record?.[key]
    if (value === true || value === 'true') return true
    if (value === false || value === 'false') return false
  }
  return undefined
}

function numberFrom(record: Record<string, unknown> | undefined, keys: readonly string[]): number | undefined {
  for (const key of keys) {
    const value = record?.[key]
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return undefined
}

/** Enum labels for the numeric Blueprint fields the tool returns. */
const BLUEPRINT_TYPE_NAMES = ['Normal', 'Const', 'Macro Library', 'Interface', 'Level Script', 'Function Library']
const BLUEPRINT_STATUS_NAMES = ['Unknown', 'Dirty', 'Error', 'Up To Date', 'Being Created', 'Up To Date With Warnings']

function numberedLabel(value: number, names: readonly string[]): string {
  const name = names[value]
  return name === undefined ? String(value) : `${String(value)} (${name})`
}

registerCardCustomization('unreal_get_asset_info', {
  render: ({ operation, tr }) => {
    if (!operation.ok) return undefined
    const payload = recordPayload(operation)
    if (payload === undefined) return undefined
    const rows = [
      { label: tr('custom.asset.path'), value: textFrom(payload, ['AssetPath', 'ObjectPath']) },
      { label: tr('custom.asset.package'), value: textFrom(payload, ['PackagePath']) },
      { label: tr('custom.asset.name'), value: textFrom(payload, ['AssetName', 'Name']) },
      { label: tr('custom.asset.class'), value: textFrom(payload, ['AssetClass', 'Class']) },
    ].filter((row): row is { readonly label: string; readonly value: string } => row.value !== undefined)
    if (rows.length === 0) return undefined
    return (
      <div className={css.detailSection}>
        <KeyValueRows rows={rows} />
      </div>
    )
  },
})

registerCardCustomization('unreal_get_blueprint_info', {
  render: ({ operation, tr }) => {
    if (!operation.ok) return undefined
    const payload = recordPayload(operation)
    if (payload === undefined) return undefined
    const rows: { readonly label: string; readonly value: string }[] = []
    const assetPath = textFrom(payload, ['assetPath', 'AssetPath'])
    if (assetPath !== undefined) rows.push({ label: tr('custom.blueprint.assetPath'), value: assetPath })
    const parent = textFrom(payload, ['parentClass', 'ParentClass'])
    if (parent !== undefined && parent !== '') rows.push({ label: tr('custom.blueprint.parent'), value: parent })
    const generated = textFrom(payload, ['generatedClass', 'GeneratedClass'])
    if (generated !== undefined && generated !== '') rows.push({ label: tr('custom.blueprint.generated'), value: generated })
    const type = numberFrom(payload, ['blueprintType', 'BlueprintType'])
    if (type !== undefined) rows.push({ label: tr('custom.blueprint.type'), value: numberedLabel(type, BLUEPRINT_TYPE_NAMES) })
    const status = numberFrom(payload, ['status', 'Status'])
    if (status !== undefined) rows.push({ label: tr('custom.blueprint.status'), value: numberedLabel(status, BLUEPRINT_STATUS_NAMES) })
    const dirty = boolFrom(payload, ['dirty', 'bDirty'])
    if (dirty !== undefined) rows.push({ label: tr('custom.blueprint.dirty'), value: dirty ? tr('raw.yes') : tr('raw.no') })
    const compiling = boolFrom(payload, ['beingCompiled', 'bBeingCompiled'])
    if (compiling !== undefined) rows.push({ label: tr('custom.blueprint.compiling'), value: compiling ? tr('raw.yes') : tr('raw.no') })
    if (rows.length === 0) return undefined
    return (
      <div className={css.detailSection}>
        <KeyValueRows rows={rows} />
      </div>
    )
  },
})

registerCardCustomization('unreal_get_editor_info', {
  render: ({ operation, tr }) => {
    if (!operation.ok) return undefined
    const payload = recordPayload(operation)
    if (payload === undefined) return undefined
    const rows: { readonly label: string; readonly value: string }[] = []
    const processId = textFrom(payload, ['processId', 'ProcessId']) ?? String(numberFrom(payload, ['processId', 'ProcessId']) ?? '')
    if (processId !== '') rows.push({ label: tr('info.processId'), value: processId })
    const engine = textFrom(payload, ['engineVersion', 'EngineVersion'])
    if (engine !== undefined) rows.push({ label: tr('info.engineVersion'), value: engine })
    const project = textFrom(payload, ['projectName', 'ProjectName'])
    if (project !== undefined) rows.push({ label: tr('info.projectName'), value: project })
    const dir = textFrom(payload, ['projectDir', 'ProjectDir'])
    if (dir !== undefined) rows.push({ label: tr('info.projectDir'), value: dir })
    const isEditor = boolFrom(payload, ['isEditor', 'bIsEditor'])
    if (isEditor !== undefined) rows.push({ label: tr('info.isEditor'), value: isEditor ? tr('raw.yes') : tr('raw.no') })
    if (rows.length === 0) return undefined
    return (
      <div className={css.detailSection}>
        <KeyValueRows rows={rows} />
      </div>
    )
  },
})

/** A property read, taken from the RC call first. */
interface PropertyReadData {
  readonly valueJson: string
}

/** A property write, taken from the RC call first. */
interface PropertyWriteData {
  readonly oldValueJson: string
  readonly newValueJson: string
  readonly changed: boolean
}

/** Read one GetPropertyValue record's raw value. */
/** The object/property a read or write record targeted. */
function propertyTarget(operation: OperationView): { readonly objectPath: string; readonly propertyPath: string } | undefined {
  const call = operation.rcCalls?.[0]
  const parameters = parseRecord(call?.parametersJson)
    ?? (isRecordValue(operation.params) ? operation.params : undefined)
  const objectPath = parameters?.['ObjectPath'] ?? parameters?.['objectPath'] ?? operation.objectPath
  const propertyPath = parameters?.['PropertyPath'] ?? parameters?.['propertyPath'] ?? operation.propertyPath
  if (typeof objectPath !== 'string' || typeof propertyPath !== 'string') return undefined
  return { objectPath, propertyPath }
}

/** Read one GetPropertyValue record's raw value. */
export function propertyReadData(operation: OperationView): PropertyReadData | undefined {
  const call = operation.rcCalls?.[0]
  const outParameters = parseRecord(call?.outParametersJson)
  const resultRecord = isRecordValue(operation.result) ? operation.result : undefined
  const value = outParameters?.['OutValueJson']
    ?? outParameters?.['ValueJson']
    ?? resultRecord?.['valueJson']
  if (typeof value !== 'string') return undefined
  return { valueJson: value }
}

/** Read one SetPropertyValue record's before/after values. */
export function propertyWriteData(operation: OperationView): PropertyWriteData | undefined {
  const call = operation.rcCalls?.[0]
  const outParameters = parseRecord(call?.outParametersJson)
  const outWrite = isRecordValue(outParameters?.['OutWrite'])
    ? outParameters['OutWrite'] as Record<string, unknown>
    : undefined
  const resultRecord = isRecordValue(operation.result) ? operation.result : undefined
  const oldValue = outWrite?.['OldValueJson']
    ?? outParameters?.['OldValueJson']
    ?? resultRecord?.['oldValueJson']
  const newValue = outWrite?.['NewValueJson']
    ?? outParameters?.['NewValueJson']
    ?? resultRecord?.['newValueJson']
  if (typeof oldValue !== 'string' || typeof newValue !== 'string') return undefined
  return {
    oldValueJson: oldValue,
    newValueJson: newValue,
    changed: resultRecord?.['changed'] === false ? false : oldValue !== newValue,
  }
}

/** The empty-value placeholder used by both property cards. */
registerCardCustomization('unreal_get_property_value', {
  render: ({ operation, tr, caller }) => {
    if (!operation.ok) return undefined
    const target = propertyTarget(operation)
    const data = propertyReadData(operation)
    if (target === undefined || data === undefined) return undefined
    return (
      <PropertyValueSection
        objectPath={target.objectPath}
        propertyPath={target.propertyPath}
        valueJson={data.valueJson}
        label={tr('custom.propertyValue')}
        tr={tr}
        caller={caller}
      />
    )
  },
})

registerCardCustomization('unreal_set_property_value', {
  render: ({ operation, tr, caller }) => {
    if (!operation.ok) return undefined
    const target = propertyTarget(operation)
    const data = propertyWriteData(operation)
    if (target === undefined || data === undefined) return undefined
    return (
      <>
        <PropertyChangeSection
          objectPath={target.objectPath}
          propertyPath={target.propertyPath}
          oldValueJson={data.oldValueJson}
          newValueJson={data.newValueJson}
          oldLabel={tr('custom.propertyOld')}
          newLabel={tr('custom.propertyNew')}
          tr={tr}
          caller={caller}
        />
        {!data.changed && <div className={css.detailNote}>{tr('custom.propertyUnchanged')}</div>}
      </>
    )
  },
})

/** The resolved Type of one GetPropertyType record. */
export function propertyTypeResult(operation: OperationView): string | undefined {
  if (operation.propertyType !== undefined && operation.propertyType !== '') return operation.propertyType
  const call = operation.rcCalls?.[0]
  const out = parseRecord(call?.outParametersJson)
  const info = out?.['OutInfo']
  if (typeof info === 'string' && info !== '') return info
  if (isRecordValue(info)) {
    const type = info['Type']
    if (typeof type === 'string' && type !== '') return type
  }
  const result = isRecordValue(operation.result) ? operation.result : undefined
  const fromResult = result?.['propertyType']
  return typeof fromResult === 'string' && fromResult !== '' ? fromResult : undefined
}

registerCardCustomization('unreal_get_property_type', {
  render: ({ operation, tr }) => {
    if (!operation.ok) return undefined
    const type = propertyTypeResult(operation)
    if (type === undefined) return undefined
    return (
      <KeyValueRows rows={[
        { label: tr('column.type'), value: typeLabel(type) ?? type },
      ]} />
    )
  },
})

registerCardCustomization('unreal_delete_blueprint', {
  // The title already names the deleted asset; a parameter table would only repeat it.
  render: () => undefined,
})

registerCardCustomization('unreal_screenshot', {
  render: ({ operation, tr, caller }) => {
    if (!operation.ok) return undefined
    const result = isRecordValue(operation.result) ? operation.result : undefined
    const target = textFrom(result, ['target']) ?? 'screenshot'
    const exists = result?.['exists'] === true
    const bytes = numberFrom(result, ['bytes'])
    const filePath = textFrom(result, ['filePath'])
    return (
      <>
        {exists
          ? (
              <>
                <KeyValueRows rows={[
                  ...(filePath === undefined ? [] : [{ label: tr('custom.screenshot.path'), value: filePath }]),
                  { label: tr('custom.screenshot.target'), value: target },
                  ...(bytes === undefined
                    ? []
                    : [{ label: tr('custom.screenshot.size'), value: fillTemplate(tr('custom.screenshot.bytes'), { bytes: String(bytes) }) }]),
                ]} />
                <ScreenshotSection recordId={operation.id} caller={caller} tr={tr} />
              </>
            )
          : <div className={css.detailNote}>{fillTemplate(tr('custom.screenshot.missing'), { target })}</div>}
      </>
    )
  },
})

registerCardCustomization('unreal_capture_widget_screenshot', {
  render: ({ operation, tr, caller }) => {
    if (!operation.ok) return undefined
    const result = isRecordValue(operation.result) ? operation.result : undefined
    const params = isRecordValue(operation.params) ? operation.params : undefined
    const exists = result?.['exists'] === true
    const filePath = textFrom(result, ['filePath'])
    const objectPath = textFrom(result, ['objectPath']) ?? textFrom(params, ['objectPath'])
    const bytes = numberFrom(result, ['bytes'])
    const width = numberFrom(result, ['width'])
    const height = numberFrom(result, ['height'])
    const target = objectPath ?? 'widget'
    return (
      <>
        {exists
          ? (
              <>
                <KeyValueRows rows={[
                  ...(filePath === undefined ? [] : [{ label: tr('custom.screenshot.path'), value: filePath }]),
                  ...(bytes === undefined
                    ? []
                    : [{ label: tr('custom.screenshot.size'), value: fillTemplate(tr('custom.screenshot.bytes'), { bytes: String(bytes) }) }]),
                  ...(width === undefined || height === undefined
                    ? []
                    : [{
                        label: tr('custom.screenshot.dimensions'),
                        value: fillTemplate(tr('custom.screenshot.pixels'), { width: String(width), height: String(height) }),
                      }]),
                ]} />
                <ScreenshotSection recordId={operation.id} caller={caller} tr={tr} />
              </>
            )
          : <div className={css.detailNote}>{fillTemplate(tr('custom.screenshot.missing'), { target })}</div>}
      </>
    )
  },
})

/** The live UMG root paths of one GetWidgetRoots record. */
function widgetRootsData(operation: OperationView): readonly string[] | undefined {
  const result = isRecordValue(operation.result) ? operation.result : undefined
  if (Array.isArray(result?.['roots'])) {
    return result['roots'].map(root => String(root))
  }
  const out = parseRecord(operation.rcCalls?.[0]?.outParametersJson)
  if (Array.isArray(out?.['OutRoots'])) {
    return out['OutRoots'].map(root => String(root))
  }
  return undefined
}

registerCardCustomization('unreal_get_widget_roots', {
  render: ({ operation, tr }) => {
    const roots = widgetRootsData(operation)
    if (roots === undefined) return undefined
    return (
      <div className={css.detailSection}>
        <div className={css.customSentence}>{tr('custom.widgetRoots.summary')}</div>
        {roots.length === 0
          ? <div className={css.detailNote}>{tr('custom.widgetRoots.empty')}</div>
          : (
              <div className={css.customList}>
                {roots.map(root => <span className={css.customListRow} key={root}>{root}</span>)}
              </div>
            )}
      </div>
    )
  },
})

registerCardCustomization('unreal_save_blueprint', {
  // The title carries the saved Blueprint path; no extra body is useful.
  render: () => undefined,
})

registerCardCustomization('unreal_remove_graph_node', {
  // The title carries the removed node path; no extra body is useful.
  render: () => undefined,
})

registerCardCustomization('unreal_compile_blueprint', {
  // The title already carries the Blueprint path; a successful compile needs no body.
  render: () => undefined,
})

registerCardCustomization('unreal_set_tool_groups', {
  // The title says which groups were enabled/disabled; there is no body to add.
  render: () => undefined,
})

registerCardCustomization('unreal_start_pie', {
  // The title carries the level (and the new-window flag); no parameter table is needed.
  render: () => undefined,
})

registerCardCustomization('unreal_open_level', {
  // The title names the opened level; there is nothing else to show.
  render: () => undefined,
})

registerCardCustomization('unreal_convert_blueprint_to_typescript', {
  render: ({ operation, tr }) => {
    if (!operation.ok) return undefined
    const result = isRecordValue(operation.result) ? operation.result : undefined
    const typescript = typeof result?.['typescript'] === 'string' ? result['typescript'] : ''
    if (typescript === '') return undefined
    const nodes = numberFrom(result, ['nodeCount']) ?? 0
    const lines = numberFrom(result, ['lineCount']) ?? 0
    return (
      <div className={css.detailSection} data-unreal-graph-ts>
        <TypeScriptCodeBlock code={typescript} />
        <div className={css.detailNote}>
          {fillTemplate(tr('custom.renderGraph.meta'), { nodes: String(nodes), lines: String(lines) })}
        </div>
      </div>
    )
  },
})

registerCardCustomization('unreal_get_blueprint_graphs', {
  render: ({ operation, tr }) => {
    if (!operation.ok) return undefined
    const result = isRecordValue(operation.result) ? operation.result : undefined
    if (result === undefined) return undefined
    const blueprint = typeof result['blueprint'] === 'string' ? result['blueprint'] : ''
    const graphs = Array.isArray(result['graphs']) ? result['graphs'] as unknown[] : []
    const rows = graphs.flatMap((entry, index) => {
      if (!isRecordValue(entry)) return []
      const name = String(entry['graphName'] ?? '')
      const classPath = String(entry['graphClassPath'] ?? '')
      return [{
        key: `${String(index)}-${name}`,
        text: classPath === '' ? name : `${name} — ${classPath}`,
      }]
    })
    return (
      <ListCard
        summary={fillTemplate(tr('custom.listGraphs.summary'), { name: blueprint })}
        rows={rows}
        emptyText={tr('custom.listGraphs.empty')}
      />
    )
  },
})

registerCardCustomization('unreal_get_graph_nodes', {
  render: ({ operation, tr }) => {
    if (!operation.ok) return undefined
    const result = isRecordValue(operation.result) ? operation.result : undefined
    if (result === undefined) return undefined
    const graph = typeof result['graph'] === 'string' ? result['graph'] : ''
    const nodes = Array.isArray(result['nodes']) ? result['nodes'] as unknown[] : []
    const rows = nodes.flatMap((entry, index) => {
      if (!isRecordValue(entry)) return []
      const title = String(entry['nodeTitle'] ?? '')
      const classPath = String(entry['nodeClassPath'] ?? '')
      const member = String(entry['memberName'] ?? '')
      return [{
        key: `${String(index)}-${title}`,
        text: `${title}${classPath === '' ? '' : ` — ${classPath}`}${member === '' ? '' : ` → ${member}`}`,
      }]
    })
    return (
      <ListCard
        summary={fillTemplate(tr('custom.graphNodes.summary'), { name: graph })}
        rows={rows}
        emptyText={tr('custom.graphNodes.empty')}
      />
    )
  },
})

registerCardCustomization('unreal_get_blueprint_graph_structure', {
  render: ({ operation, tr }) => {
    if (!operation.ok) return undefined
    const result = isRecordValue(operation.result) ? operation.result : undefined
    const structure = result !== undefined && isRecordValue(result['structure']) ? result['structure'] : undefined
    if (structure === undefined) return undefined
    const blueprint = typeof result?.['blueprint'] === 'string' ? result['blueprint'] : ''
    const className = typeof structure['className'] === 'string' ? structure['className'] : ''
    const parentClassName = typeof structure['parentClassName'] === 'string' ? structure['parentClassName'] : ''
    const variables = Array.isArray(structure['variables']) ? structure['variables'] : []
    const graphs = Array.isArray(structure['graphs']) ? structure['graphs'] as unknown[] : []
    const skipped = Array.isArray(structure['skippedGraphs']) ? structure['skippedGraphs'] : []
    const rows: ListCardRow[] = []
    if (className !== '') {
      rows.push({
        key: 'class',
        text: parentClassName === '' ? className : `${className} extends ${parentClassName}`,
      })
    }
    if (variables.length > 0) {
      rows.push({
        key: 'variables',
        text: fillTemplate(tr('custom.graphStructure.variables'), { count: String(variables.length) }),
      })
    }
    graphs.forEach((entry, index) => {
      if (!isRecordValue(entry)) return
      const name = String(entry['name'] ?? '')
      const kind = entry['kind'] === 'function' ? tr('custom.graphStructure.function') : tr('custom.graphStructure.ubergraph')
      const nodes = Array.isArray(entry['nodes']) ? entry['nodes'].length : 0
      rows.push({
        key: `graph-${String(index)}-${name}`,
        text: `${name} — ${kind} · ${fillTemplate(tr('custom.graphStructure.nodes'), { count: String(nodes) })}`,
      })
    })
    skipped.forEach((entry, index) => {
      rows.push({
        key: `skipped-${String(index)}`,
        text: fillTemplate(tr('custom.graphStructure.skipped'), { name: String(entry) }),
      })
    })
    return (
      <ListCard
        summary={fillTemplate(tr('custom.graphStructure.summary'), { name: blueprint })}
        rows={rows}
        emptyText={tr('custom.graphStructure.empty')}
      />
    )
  },
})

registerCardCustomization('unreal_get_node_pins', {
  render: ({ operation, tr }) => {
    if (!operation.ok) return undefined
    const result = isRecordValue(operation.result) ? operation.result : undefined
    if (result === undefined) return undefined
    const node = typeof result['node'] === 'string' ? result['node'] : ''
    const pins = Array.isArray(result['pins']) ? result['pins'] as unknown[] : []
    const rows = pins.flatMap((entry, index) => {
      if (!isRecordValue(entry)) return []
      const name = String(entry['pinName'] ?? '')
      const direction = String(entry['direction'] ?? '')
      const type = String(entry['pinType'] ?? '')
      const defaultValue = String(entry['defaultValue'] ?? '')
      const defaultObjectPath = String(entry['defaultObjectPath'] ?? '')
      const connections = Array.isArray(entry['connections']) ? entry['connections'].map(String) : []
      const details: string[] = []
      if (defaultValue !== '') details.push(`= ${defaultValue}`)
      else if (defaultObjectPath !== '') details.push(`= ${defaultObjectPath}`)
      if (entry['linked'] === true) details.push(connections.length === 0 ? '→ linked' : `→ ${connections.join(', ')}`)
      return [{
        key: `${String(index)}-${name}`,
        text: `${name} [${direction}] ${type}${details.length === 0 ? '' : ` — ${details.join(' ')}`}`,
      }]
    })
    return (
      <ListCard
        summary={fillTemplate(tr('custom.nodePins.summary'), { name: node })}
        rows={rows}
        emptyText={tr('custom.nodePins.empty')}
      />
    )
  },
})

registerCardCustomization('unreal_get_dirty_assets', {
  render: ({ operation, tr }) => {
    if (!operation.ok) return undefined
    const result = isRecordValue(operation.result) ? operation.result : undefined
    if (result === undefined) return undefined
    const dirty = Array.isArray(result['dirty']) ? result['dirty'] as unknown[] : []
    const rows = dirty.flatMap((entry, index) => {
      if (!isRecordValue(entry)) return []
      const packageName = String(entry['packageName'] ?? '')
      const paths = Array.isArray(entry['assetPaths']) ? entry['assetPaths'].map(String) : []
      const mapSuffix = entry['isMap'] === true ? tr('custom.dirtyAssets.mapSuffix') : ''
      return [{
        key: `${String(index)}-${packageName}`,
        text: `${packageName}${mapSuffix}${paths.length === 0 ? '' : ` — ${paths.join(', ')}`}`,
      }]
    })
    return (
      <ListCard
        summary={tr('custom.dirtyAssets.summary')}
        rows={rows}
        emptyText={tr('custom.dirtyAssets.empty')}
      />
    )
  },
})

/** The locale key of each modifier label, in the click card's Options block. */
const MODIFIER_KEYS: Record<WidgetClickModifier, MsgKey> = {
  control: 'custom.click.control',
  alt: 'custom.click.alt',
  shift: 'custom.click.shift',
  command: 'custom.click.command',
}

/**
 * One click's Options, with the click type labelled by the Engine enum.
 *
 * The click type is recorded as a number (0 = Single, 1 = Double), so the card
 * labels it with the enum entry's own name — `Single`, not a hand-written phrase
 * that could drift from the Engine's spelling. The entries arrive once from the
 * host; until then the localized fallback keeps the row readable.
 */
function WidgetClickOptionsCard(props: {
  readonly options: WidgetClickOptionsView
  readonly enumType: string
  readonly caller?: RpcCaller | undefined
  readonly tr: Tr
}): ReactNode {
  const { options, enumType, caller, tr } = props
  const numeric = options.clickType === 'double' ? 1 : 0
  const [enumLabel, setEnumLabel] = useState<string | undefined>(() => {
    const known = cachedEnumEntry(enumType, numeric)
    return known === undefined ? undefined : enumEntryLabel(known)
  })
  useEffect(() => {
    if (caller === undefined) return
    const controller = new AbortController()
    let alive = true
    void ensureEnumEntries(caller, enumType, controller.signal)
      .then((entries) => {
        if (!alive) return
        const entry = entries.get(numeric)
        if (entry !== undefined) setEnumLabel(enumEntryLabel(entry))
      })
      .catch(() => {})
    return () => { alive = false; controller.abort() }
  }, [caller, enumType, numeric])
  const rows: { readonly label: string; readonly value: string }[] = []
  if (options.button !== undefined) rows.push({ label: tr('custom.click.button'), value: options.button })
  rows.push({
    label: tr('custom.click.clickType'),
    value: enumLabel ?? tr(options.clickType === 'double' ? 'custom.click.double' : 'custom.click.single'),
  })
  if (options.position !== undefined) {
    rows.push({ label: tr('custom.click.position'), value: `${options.position.x}, ${options.position.y}` })
  }
  if (options.modifiers.length > 0) {
    rows.push({
      label: tr('custom.click.modifiers'),
      value: options.modifiers.map(modifier => tr(MODIFIER_KEYS[modifier])).join(', '),
    })
  }
  return (
    <div className={css.detailSection} data-unreal-click-options>
      <div className={css.sectionTitle}>{tr('custom.clickOptions')}</div>
      <KeyValueRows rows={rows} />
    </div>
  )
}

/**
 * A synthetic widget click: the widget is already in the title, so the body is
 * the Options that were sent (button, click type, point, modifiers) instead of a
 * parameter table that would repeat the title's widget.
 */
registerCardCustomization('unreal_widget_click', {
  render: ({ operation, tr, caller }) => {
    const options = widgetClickOptions(operation)
    if (options === undefined) return undefined
    return (
      <WidgetClickOptionsCard
        options={options}
        enumType={widgetClickEnumType(operation)}
        caller={caller}
        tr={tr}
      />
    )
  },
})

/**
 * The shared wrapper every custom card renders inside.
 *
 * Custom content comes first; on a failed record the shared failure notice follows it,
 * so every customization gets the same error behaviour without writing it again.
 * The Details view shows the same notice after its own content; Raw data stays raw.
 *
 * @param props - the record, translator and the customization's content.
 * @returns the wrapped custom body.
 */
export function CustomCardBody(props: {
  readonly operation: OperationView
  readonly tr: Tr
  readonly children?: ReactNode
}): ReactNode {
  // A customization whose whole content is the title (e.g. Delete Blueprint) renders
  // no body at all: an empty padded strip under the title would be noise.
  if (props.children === undefined && props.operation.ok) return undefined
  return (
    <div className={css.customCard} data-unreal-custom>
      {props.children}
      <FailureNotice operation={props.operation} tr={props.tr} />
    </div>
  )
}

/**
 * Every insight tool renders the same compact card: its parameters and the
 * command's JSON text. The generic reflection Details view is far too heavy for
 * a trace query whose whole payload is already JSON.
 */
const INSIGHT_TOOLS = [
  'unreal_insight_status',
  'unreal_insight_info',
  'unreal_insight_frames',
  'unreal_insight_query',
  'unreal_insight_cpu',
  'unreal_insight_gpu',
  'unreal_insight_rhi',
  'unreal_insight_slate',
  'unreal_insight_anim',
  'unreal_insight_io',
  'unreal_insight_net',
  'unreal_insight_niagara',
  'unreal_insight_physics',
  'unreal_insight_shaders',
  'unreal_insight_threads',
  'unreal_insight_tasks',
  'unreal_insight_symbols',
  'unreal_insight_counters',
  'unreal_insight_memory',
  'unreal_insight_marks',
  'unreal_insight_loadtime',
  'unreal_insight_gc',
]

/** The JSON an insight record carries: the parsed `json` field, else the result. */
function insightJsonText(operation: OperationView): string | undefined {
  const result = isRecordValue(operation.result) ? operation.result : undefined
  const json = result !== undefined && result['json'] !== undefined ? result['json'] : result
  if (json === undefined) return undefined
  return typeof json === 'string' ? json : JSON.stringify(json, null, 2)
}

/** The scalar parameters an insight record carried, as key->text rows. */
function insightParamRows(operation: OperationView): { label: string; value: string }[] {
  const params = isRecordValue(operation.params) ? operation.params : undefined
  if (params === undefined) return []
  return Object.entries(params)
    .filter(([, value]) => typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean')
    .map(([label, value]) => ({ label, value: String(value) }))
}

for (const tool of INSIGHT_TOOLS) {
  registerCardCustomization(tool, {
    render: ({ operation, components }) => {
      const rows = insightParamRows(operation)
      const jsonText = insightJsonText(operation)
      return (
        <>
          {rows.length > 0 && (
            <div className={css.detailSection}>
              <components.KeyValueRows rows={rows} />
            </div>
          )}
          {jsonText !== undefined && (
            <div className={css.detailSection}>
              <pre className={css.payload}>{jsonText}</pre>
            </div>
          )}
        </>
      )
    },
  })
}
