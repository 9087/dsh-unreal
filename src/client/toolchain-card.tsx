/**
 * Collapsed trigger cards for toolchain prompts.
 *
 * A prompt delivered through the host's wake-up seam with a `source` marker is
 * rendered by the shell as a turn-trigger card — the collapsed row reminders and
 * review comments use. Its title comes from a closed switch on `source.kind`, so
 * an unknown kind gets a generic title; like `dsh-diff-approval`, this bridge
 * reads the chat snapshot to map a rendered card's node key back to the prompt we
 * delivered, then corrects the title in the DOM.
 *
 * @module dsh-unreal/client/toolchain-card
 */

import { useEffect } from 'react'
import type { ReactNode } from 'react'

/** One delivered prompt, by the node key the shell puts on its card. */
interface DeliveredCard {
  readonly title: string
}

/** Narrow an unknown value to a record. */
function recordOf(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  return value as Record<string, unknown>
}

/** Pull the node array out of a chat snapshot, by any shape the shell has used. */
function nodesOf(snapshot: unknown): readonly unknown[] {
  const root = recordOf(snapshot)
  const nodes = recordOf(root?.['nodes'])
  if (nodes === undefined) return []
  const values = nodes['values']
  if (typeof values === 'function') {
    try {
      const listed = (values as () => unknown).call(nodes)
      if (Array.isArray(listed)) return listed
    } catch {
      // Fall through to the order/get path.
    }
  }
  const order = root?.['order']
  const get = nodes['get']
  if (Array.isArray(order) && typeof get === 'function') {
    const collected: unknown[] = []
    for (const key of order) {
      if (typeof key !== 'string') continue
      try {
        const node = (get as (key: string) => unknown).call(nodes, key)
        if (node !== undefined) collected.push(node)
      } catch {
        // Skip unreadable nodes.
      }
    }
    return collected
  }
  return []
}

/** Build the node key → delivered title map from one chat snapshot. */
function buildCards(snapshot: unknown): Map<string, DeliveredCard> {
  const cards = new Map<string, DeliveredCard>()
  for (const node of nodesOf(snapshot)) {
    const row = recordOf(node)
    if (row === undefined || typeof row['key'] !== 'string') continue
    const data = recordOf(row['data'])
    const source = recordOf(data?.['source'])
    if (source?.['kind'] !== 'toolchain') continue
    const title = source['title']
    cards.set(row['key'] as string, { title: typeof title === 'string' && title !== '' ? title : 'Toolchain' })
  }
  return cards
}

let published = new Map<string, DeliveredCard>()
const listeners = new Set<() => void>()

/** Wake every DOM reader; a publish is not a DOM change, so the observer alone never learns of it. */
function notify(): void {
  for (const listener of [...listeners]) listener()
}

/** Publish the shown conversation's delivered toolchain cards. */
export function publishToolchainCards(snapshot: unknown): void {
  published = buildCards(snapshot)
  notify()
}

/** Forget the published cards (the seat unmounted). */
export function withdrawToolchainCards(): void {
  published = new Map()
  notify()
}

/** What the shell renders a wake card as. */
const CARD = '[data-chat-flow-kind="turn-trigger"]'

/** Find the card's title span by shape (text span without its own icon). */
function titleSpanOf(card: Element): Element | undefined {
  const header = card.querySelector('button[aria-expanded]')
  if (header === null) return undefined
  for (const child of [...header.children]) {
    if (child.tagName !== 'SPAN') continue
    if (child.querySelector('svg') !== null) continue
    return child
  }
  return undefined
}

/** Correct one card's title when it belongs to a delivered toolchain prompt. */
function retitle(card: Element): boolean {
  const key = card.getAttribute('data-chat-node-key')
  if (key === null) return false
  const meta = published.get(key)
  if (meta === undefined) return false
  const span = titleSpanOf(card)
  if (span === undefined) return false
  if (span.textContent !== meta.title) span.textContent = meta.title
  card.setAttribute('data-unreal-toolchain-card', '')
  return true
}

/** Title every rendered trigger card that belongs to one of our delivered prompts. */
function titleCards(): void {
  if (typeof document === 'undefined') return
  for (const card of document.querySelectorAll(CARD)) retitle(card)
}

/**
 * Keep delivered toolchain cards titled as the chat re-renders.
 *
 * @returns a disposer that stops observing.
 */
export function attachToolchainCardTitles(): () => void {
  if (typeof document === 'undefined') return () => {}
  let frame = 0
  let disposed = false
  const ensure = (): void => {
    frame = 0
    if (disposed) return
    titleCards()
  }
  const schedule = (): void => {
    if (disposed || frame !== 0) return
    frame = requestAnimationFrame(ensure)
  }
  const observer = new MutationObserver(schedule)
  observer.observe(document.body, { childList: true, subtree: true, characterData: true })
  listeners.add(schedule)
  schedule()
  return () => {
    disposed = true
    listeners.delete(schedule)
    observer.disconnect()
    if (frame !== 0) cancelAnimationFrame(frame)
    frame = 0
  }
}

/** The chat snapshot selector hook, merged onto session-scope slots by ui-chat. */
type ChatSelector = <Selected>(selector: (snapshot: unknown) => Selected) => Selected

/** Props the shell injects into a session-scoped seat. */
export interface ToolchainCardSeatProps {
  /** The session this seat's page is showing. */
  sessionId?: unknown
  /** The chat snapshot selector, when this shell merges it onto session-scope slots. */
  useChat?: unknown
}

/** A hook stand-in for a shell that does not hand this seat the chat snapshot. */
const noChat: ChatSelector = <Selected,>(selector: (snapshot: unknown) => Selected): Selected => selector(undefined)

/**
 * The invisible seat that publishes the shown conversation for the card titles.
 *
 * @param props - the shell-injected session id and chat hook.
 * @returns null; this seat is invisible by design.
 */
export function ToolchainCardSeat(props: ToolchainCardSeatProps): ReactNode {
  const useChat: ChatSelector = typeof props.useChat === 'function' ? props.useChat as ChatSelector : noChat
  const snapshot = useChat((value: unknown) => value)
  useEffect(() => {
    publishToolchainCards(snapshot)
    return () => { withdrawToolchainCards() }
  }, [snapshot])
  return null
}
