/**
 * Browser E2E for the chronological history list.
 *
 * The panel is an action log, so it reads like the chat: the oldest card at the
 * top, the newest at the bottom, opened already scrolled to the bottom. Cards
 * more than five minutes apart are separated by one time divider row, and the
 * durable history is read back in pages as the reader scrolls toward the top
 * instead of being dragged in whole on first paint.
 *
 * The history is real: the rows are seeded into the plugin's storage document
 * format, the host boots with them, and the panel reads them through its normal
 * channel.
 */

import { expect, test } from '@playwright/test'

import { EXPECTED_CALLS, bootSession, type BootedSession } from './helpers/session.ts'
import { openHistoryPanel, rows } from './helpers/gui.ts'

test.describe.configure({ mode: 'serial' })

/** Older rows seeded ahead of boot, one minute apart, so paging has work to do. */
const SEEDED = 60
/** Everything the panel must eventually show: seeds + fixture calls + legacy row. */
const TOTAL = SEEDED + EXPECTED_CALLS.length + 1

let session: BootedSession | undefined

test.beforeAll(async () => {
  session = await bootSession({ tag: 'timeline', openPanel: false, seedRows: SEEDED })
  if (session === undefined) test.skip(true, 'no dsh executable on PATH; set DSH_BIN')
})

test.afterAll(async () => {
  await session?.close()
})

test('opens on the newest card, pages the older ones in, and divides the runs', async () => {
  const booted = session
  if (booted === undefined) return
  const { page } = booted
  await openHistoryPanel(page)

  const scroller = page.locator('[data-unreal-scroller]').first()
  const dividers = page.locator('[data-unreal-divider]')

  // The newest call is the last card: the list is chronological, not newest-first.
  await expect(rows(page).last()).toHaveAttribute('data-unreal-row-id', /-e2e-enum-failed$/)

  // It opens already at the bottom, showing that newest card.
  const fromBottom = await scroller.evaluate(element =>
    element.scrollHeight - element.scrollTop - element.clientHeight)
  expect(fromBottom).toBeLessThanOrEqual(2)
  // Nothing to jump back to while the newest card is on screen.
  await expect(page.locator('[data-unreal-jump-latest]')).toHaveCount(0)

  // One read only: the first paint must not carry the whole history.
  const firstRead = await rows(page).count()
  expect(firstRead).toBeGreaterThan(0)
  expect(firstRead).toBeLessThan(TOTAL)

  // Three dividers: one opening the list, one where the seeded run hands over to
  // the hour-old legacy call, and one where the fixture run resumes.
  await expect(dividers).toHaveCount(3)
  // The divider carries a clock, and a full date too when the run is not today's.
  await expect(dividers.first()).toContainText(/\d{2}:\d{2}:\d{2}/)

  // The panel re-reads the history every few seconds and card bodies can grow
  // after paint; neither may leave the view above the newest card.
  await page.waitForTimeout(5_000)
  const settled = await scroller.evaluate(element =>
    element.scrollHeight - element.scrollTop - element.clientHeight)
  expect(settled).toBeLessThanOrEqual(2)

  // Scrolling to the top widens the window one page at a time until the whole
  // history is loaded, and the oldest seeded row ends up first.
  await scroller.evaluate((element) => {
    element.scrollTop = 0
    element.dispatchEvent(new Event('scroll'))
  })
  await expect(rows(page)).toHaveCount(TOTAL, { timeout: 30_000 })
  await expect(rows(page).first()).toHaveAttribute('data-unreal-row-id', /seed-bulk-000$/)
  await expect(dividers).toHaveCount(3)

  // Loading older cards keeps the reader where they were instead of jumping.
  const scrollTop = await scroller.evaluate(element => element.scrollTop)
  expect(scrollTop).toBeGreaterThan(0)

  // Scrolled away, the panel offers a one-click way back to the newest card.
  const jump = page.locator('[data-unreal-jump-latest]')
  await scroller.evaluate((element) => { element.scrollTop = 0 })
  await expect(jump).toBeVisible()
  await jump.click()
  await expect(jump).toHaveCount(0)
  const fromBottomAgain = await scroller.evaluate(element =>
    element.scrollHeight - element.scrollTop - element.clientHeight)
  expect(fromBottomAgain).toBeLessThanOrEqual(2)
})
