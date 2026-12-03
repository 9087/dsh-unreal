/**
 * Client-side cache of enum entries, fetched from the host on demand.
 *
 * Enum values reach the browser as numbers (Remote Control's wire convention), and
 * a record only stores the label for an enum-typed *field* it enriched — a nested
 * struct member's enum value has no label. The Details tree asks the host for the
 * Type's entries once, when such a row is first painted, and labels the number
 * from the answer for the rest of the page. One entry per canonical Type, one
 * in-flight request per Type.
 *
 * @module dsh-unreal/client/enum-cache
 */

import { fetchEnumEntries } from './wire.ts'
import type { EnumEntryView, RpcCaller } from './wire.ts'

/** Type → value → entry, for the current page. Empty answers are not cached. */
const cache = new Map<string, ReadonlyMap<number, EnumEntryView>>()

/** Type → in-flight request, so several rows cost one RPC. */
const pending = new Map<string, Promise<ReadonlyMap<number, EnumEntryView>>>()

/**
 * The entry of one numeric value, without fetching.
 *
 * @param type - canonical enum Type.
 * @param value - the numeric enum value.
 * @returns the entry, or `undefined` when the Type has not been fetched yet.
 */
export function cachedEnumEntry(type: string, value: number): EnumEntryView | undefined {
  return cache.get(type)?.get(value)
}

/**
 * Ensure one enum Type's entries are loaded, sharing an in-flight request.
 *
 * @param caller - the host rpc caller.
 * @param type - canonical enum Type.
 * @param signal - caller cancellation.
 * @returns value → entry; empty when the host has none or the request failed.
 */
export async function ensureEnumEntries(
  caller: RpcCaller,
  type: string,
  signal: AbortSignal,
): Promise<ReadonlyMap<number, EnumEntryView>> {
  const known = cache.get(type)
  if (known !== undefined) return known
  const inFlight = pending.get(type)
  if (inFlight !== undefined) return await inFlight
  const request = (async (): Promise<ReadonlyMap<number, EnumEntryView>> => {
    const entries = await fetchEnumEntries(caller, type, signal)
    const byValue = new Map<number, EnumEntryView>()
    for (const entry of entries ?? []) byValue.set(entry.value, entry)
    if (entries !== undefined) cache.set(type, byValue)
    return byValue
  })()
  pending.set(type, request)
  try {
    return await request
  } finally {
    pending.delete(type)
  }
}

/**
 * The label one entry shows.
 *
 * The C++ name is the identity; the engine's display name is appended only when
 * it adds something (an enum whose display names equal its C++ names otherwise
 * reads as `Single (Single)`).
 *
 * @param entry - one enum entry.
 * @returns the label, never empty.
 */
export function enumEntryLabel(entry: EnumEntryView): string {
  const displayName = entry.displayName
  return displayName === undefined || displayName === '' || displayName === entry.name
    ? entry.name
    : `${entry.name} (${displayName})`
}
