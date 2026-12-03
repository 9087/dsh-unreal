/**
 * Unit tests for the chronological history list: the time dividers that open a
 * run of calls and reappear whenever more than five minutes of silence
 * separated two cards.
 *
 * The card e2e asserts the same thing against a real browser, so this file
 * pins the rule itself (strictly greater than the gap, divider carries the
 * newer card's time) without a host.
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { buildTimeline } from '../src/client/format.ts'

/** A row with only the fields the timeline needs. */
function row(id: string, time: number): { readonly id: string; readonly time: number } {
  return { id, time }
}

const GAP_MS = 5 * 60 * 1000
const T0 = 1_700_000_000_000

/** The kinds in order, which is what the list draws. */
function kinds(timeline: ReturnType<typeof buildTimeline<ReturnType<typeof row>>>): readonly string[] {
  return timeline.map(entry => entry.kind)
}

describe('buildTimeline', () => {
  it('opens with a divider and keeps the cards in the order given', () => {
    const timeline = buildTimeline([row('a', T0), row('b', T0 + 1_000)], GAP_MS)
    assert.deepEqual(kinds(timeline), ['divider', 'card', 'card'])
    const divider = timeline[0]
    assert.equal(divider?.kind, 'divider')
    if (divider?.kind === 'divider') assert.equal(divider.time, T0)
  })

  it('separates two runs that are more than five minutes apart', () => {
    const resume = T0 + GAP_MS + 1_001
    const timeline = buildTimeline([row('a', T0), row('b', T0 + 1_000), row('c', resume)], GAP_MS)
    assert.deepEqual(kinds(timeline), ['divider', 'card', 'card', 'divider', 'card'])
    const divider = timeline[3]
    assert.equal(divider?.kind, 'divider')
    if (divider?.kind === 'divider') assert.equal(divider.time, resume)
  })

  it('keeps exactly five minutes of silence inside one group', () => {
    const timeline = buildTimeline([row('a', T0), row('b', T0 + GAP_MS)], GAP_MS)
    assert.deepEqual(kinds(timeline), ['divider', 'card', 'card'])
  })

  it('gives every entry a unique key, so React can move cards without remounting', () => {
    const timeline = buildTimeline([row('a', T0), row('b', T0 + GAP_MS + 1), row('c', T0 + 2 * GAP_MS + 2)], GAP_MS)
    const keys = timeline.map(entry => entry.key)
    assert.equal(new Set(keys).size, keys.length)
  })
})
