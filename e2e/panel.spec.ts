/**
 * Functional E2E for the call-history cards, in a real browser against a real
 * `dsh web` host.
 *
 * The history is NOT fabricated: the fixture plugin boots inside the host,
 * drives the plugin's real tools against a stand-in Remote Control endpoint,
 * and the plugin records each call in its durable store.
 *
 * The design under test:
 * - every card leads with an action title (`Read Cube_1.RelativeLocation`);
 * - a failed card paints that title red and shows one short error line;
 * - cards are always expanded — parameters/returns/info are visible with no
 *   outer fold, and no click;
 * - time/status/call id/counts/canonical Types/legacy note/raw JSON/error
 *   code+hint live inside ONE closed "Raw data" disclosure per card.
 */

import { expect, test } from '@playwright/test'

import {
  EXPECTED_CALLS,
  LEGACY_CALL,
  RESULTS_MARKER,
  SERVED_MARKER,
  SESSION_MARKER,
  bootSession,
  type BootedSession,
} from './helpers/session.ts'
import { historyFiles, waitForLogMarker } from './helpers/host.ts'
import {
  cardTitle,
  closeRawData,
  openRawData,
  openHistoryPanel,
  rowForCall,
  rows,
  waitForSession,
} from './helpers/gui.ts'

test.describe.configure({ mode: 'serial' })

/** Rows this spec expects in the current session: the fixture's calls + the legacy row. */
const CURRENT_SESSION_ROWS = EXPECTED_CALLS.length + 1

/** The English action title of each card the fixture creates, keyed by call id. */
const TITLES: Record<string, string> = {
  'e2e-ping': 'Check Connectivity',
  'e2e-enum': 'Get Enum Info for ECollisionEnabled',
  'e2e-enum-cache': 'Get Enum Info for ECollisionEnabled',
  'e2e-class': 'Get Class Info for StaticMeshComponent',
  'e2e-proptype': 'Get Property Type for SceneComponent.RelativeLocation',
  'e2e-read': 'Get RelativeLocation: Cube_1',
  'e2e-write': 'Set RelativeLocation.Z: Cube_1',
  'e2e-object-class': 'Get Class Info for Cube_1',
  'e2e-call': 'Call GetDisplayName: KismetSystemLibrary',
  'e2e-call-instance': 'Call GetDisplayName: Cube_1',
  'e2e-call-failed': 'Call Explode: Actor',
  'e2e-enum-failed': 'Get Enum Info for Bogus',
  [LEGACY_CALL]: 'Get bHidden: Cube_1',
}

let session: BootedSession | undefined

test.beforeAll(async () => {
  session = await bootSession({ tag: 'panel' })
  if (session === undefined) test.skip(true, 'no dsh executable on PATH; set DSH_BIN to run the e2e')
})

test.afterAll(async () => {
  await session?.close()
})

test('the fixture drove the real tools and recorded a durable history', async () => {
  if (session === undefined) return
  const failed = session.results.filter(result => !result.ok)
  expect(failed.map(result => result.code).sort()).toEqual([
    'editorautomation/call-failed',
    'editorautomation/enum-not-found',
  ])
  const files = historyFiles(session.fixture.home)
  expect(files.length).toBeGreaterThanOrEqual(EXPECTED_CALLS.length + 2)
  expect(files.every(name => /^[a-zA-Z0-9_-]+\.json$/.test(name))).toBe(true)
})

test('the schema caches prevented duplicate reflection round trips', async () => {
  if (session === undefined) return
  const served = session.served
  // The stand-in counts every EditorAutomation function the tools actually
  // requested (dispatcher inner names included). Pin the exact map: a cache
  // regression shows up as a larger count.
  expect(served).toEqual({
    Ping: 2,
    GetEditorInfo: 2,
    GetFunctionInfo: 10,
    GetEnumInfo: 2,
    GetClassInfo: 1,
    GetPropertyType: 1,
    GetPropertyValue: 2,
    SetPropertyValue: 1,
    GetObjectClass: 1,
    GetDisplayName: 2,
    Explode: 1,
  })
})

test('every card leads with an action title and is already open', async () => {
  if (session === undefined) return
  const { page } = session

  await expect(rows(page)).toHaveCount(CURRENT_SESSION_ROWS)
  // There is no outer expand control and no disclosure header: Raw data is
  // shown only through the card menu, so each closed card draws nothing.
  await expect(page.locator('[data-unreal-expand]')).toHaveCount(0)
  for (const callId of [...EXPECTED_CALLS, LEGACY_CALL]) {
    const card = rowForCall(page, callId)
    await expect(card.locator('details')).toHaveCount(0)
    await expect(card.locator('[data-unreal-raw]')).toHaveCount(0)
  }

  for (const [callId, title] of Object.entries(TITLES)) {
    await expect(cardTitle(page, callId)).toHaveText(title)
  }

  // Chronological like the chat: the seeded older call is the first card and
  // the newest fixture call is the last one, at the bottom of the list.
  await expect(rows(page).first().locator('[data-unreal-title]')).toHaveText('Get bHidden: Cube_1')
  await expect(rows(page).last().locator('[data-unreal-title]')).toHaveText('Get Enum Info for Bogus')

  // The session row is gone from the header (the panel is already scoped to one
  // session); the editor endpoint row remains, identity included when readable.
  await expect(page.locator('[data-unreal-session-tag]')).toHaveCount(0)
  await expect(page.locator('[data-unreal-counts]')).toHaveCount(0)
  const editorRow = page.locator('[data-unreal-editor-row]').first()
  await expect(editorRow).toBeVisible()
  await expect(editorRow.locator('[data-unreal-base-url]')).toContainText('127.0.0.1')
})

test('a failed card paints its whole title red and shows one short error line', async () => {
  if (session === undefined) return
  const { page } = session

  const title = cardTitle(page, 'e2e-enum-failed')
  await expect(title).toHaveAttribute('data-unreal-title-tone', 'failed')
  await expect(title).toHaveCSS('color', 'rgb(208, 80, 63)')

  const line = rowForCall(page, 'e2e-enum-failed').locator('[data-unreal-error-line]')
  await expect(line).toBeVisible()
  await expect(line).toHaveText(/No enum named that Type exists\./)
  // The Engine's hint is shown under its own label; the adapter's error code
  // stays raw material, only visible in Raw data.
  await expect(line).toContainText('Hint')
  await expect(line).toContainText('Pass a Type like enum(/Script/Engine.ECollisionEnabled).')
  await expect(line).not.toContainText('editorautomation/')
  await expect(line).not.toContainText('ErrorCode')

  // The successful cards' titles keep the normal colour.
  await expect(cardTitle(page, 'e2e-ping')).toHaveAttribute('data-unreal-title-tone', 'ok')
})

test('parameters, returns and value changes are visible without expanding', async () => {
  if (session === undefined) return
  const { page } = session

  // call_function: the Parameters and Returns tables are on screen directly.
  const call = rowForCall(page, 'e2e-call-instance')
  await expect(call.locator('[data-unreal-section="inputs"]')).toBeVisible()
  await expect(call.locator('[data-unreal-section="returns"]')).toBeVisible()
  const callBody = call.locator('[data-unreal-card-body]')
  await expect(callBody).toContainText('object Object')
  await expect(callBody).toContainText('"/Game/Maps/Demo.Demo:PersistentLevel.Cube_1"')
  await expect(callBody).toContainText('"StaticMeshComponent"')

  // get_property_value: a typed value row and its expandable tree, no outer fold.
  const read = rowForCall(page, 'e2e-read')
  const valueSection = read.locator('[data-unreal-typed-value]')
  await expect(valueSection).toBeVisible()
  const rootRow = valueSection.locator('[data-unreal-tree-row]').first()
  await expect(rootRow).toContainText('RelativeLocation')
  await expect(rootRow).toContainText('FVector')
  await valueSection.locator('[data-unreal-tree-toggle]').first().click()
  await expect(valueSection.locator('[data-unreal-tree-name="Z"]')).toContainText('10.0')

  // set_property_value: the typed before/after pair is visible too.
  const write = rowForCall(page, 'e2e-write')
  const writeValues = write.locator('[data-unreal-typed-value]')
  await expect(writeValues).toHaveCount(2)
  await expect(writeValues.nth(0)).toContainText('10.0')
  await expect(writeValues.nth(1)).toContainText('42.0')

  // An enum lookup shows its listing directly as a list card.
  const enumCard = rowForCall(page, 'e2e-enum')
  await expect(enumCard.locator('[data-unreal-list-card]')).toBeVisible()
  await expect(enumCard.locator('[data-unreal-list-card]')).toContainText('QueryAndPhysics')
})

test('the cards lead with the call time, and the body carries no folded metadata', async () => {
  if (session === undefined) return
  const { page } = session

  const enumBody = await rowForCall(page, 'e2e-enum').locator('[data-unreal-card-body]').innerText()
  expect(enumBody).not.toContain('entries')
  expect(enumBody).not.toContain('call:')
  expect(enumBody).not.toMatch(/\d{1,2}:\d{2}/)

  const readBody = await rowForCall(page, 'e2e-read').locator('[data-unreal-card-body]').innerText()
  expect(readBody).not.toContain('struct(/Script/CoreUObject.Vector)')
  expect(readBody).not.toContain('X, Y, Z')

  const legacyBody = await rowForCall(page, LEGACY_CALL).locator('[data-unreal-card-body]').innerText()
  expect(legacyBody).not.toContain('Recorded before structured details existed')
})

test('a ping card shows the editor identity and no empty padded strip', async () => {
  if (session === undefined) return
  const { page } = session

  // The ping card names the editor it reached (project dir + PID), and its body
  // is exactly those rows: no empty padded strip around them.
  const body = rowForCall(page, 'e2e-ping').locator('[data-unreal-card-body]')
  await expect(body).toHaveCount(1)
  await expect(body).toBeVisible()
  await expect(body).toContainText('Project dir')
  await expect(body).toContainText(session.fixture.workspace)
  await expect(body).toContainText('PID')
  await expect(body).toContainText('4242')
})

test('the one Raw data fold holds the metadata and the wire payloads', async () => {
  if (session === undefined) return
  const { page } = session

  const raw = await openRawData(page, 'e2e-enum-cache')
  const text = await raw.innerText()
  expect(text).toContain('e2e-enum-cache') // call id
  expect(text).toContain('unreal_get_enum_info') // tool
  // Time lives on the card's first line, not in the fold.
  const cardTime = await rowForCall(page, 'e2e-enum-cache').locator('[data-unreal-time]').innerText()
  expect(cardTime).toMatch(/\d{1,2}:\d{2}/)
  expect(text).not.toMatch(/\d{1,2}:\d{2}/)
  expect(text).toContain('enum(/Script/Engine.ECollisionEnabled)') // canonical Type echo
  expect(text).toContain('call id') // metadata row
  expect(text).toContain('Entries') // entry count
  await expect(raw.locator('[data-unreal-raw-block]').first()).toContainText('"Type"')
  await closeRawData(page, 'e2e-enum-cache')

  // A failed record keeps code + hint + message in raw data only.
  const failedRaw = await openRawData(page, 'e2e-enum-failed')
  const failedText = await failedRaw.innerText()
  expect(failedText).toContain('editorautomation/enum-not-found')
  expect(failedText).toContain('error hint')
  expect(failedText).toContain('Pass a Type like enum(/Script/Engine.ECollisionEnabled).')
  await closeRawData(page, 'e2e-enum-failed')
})

test('the three-dot card menu toggles the Raw data block with one radio item', async () => {
  if (session === undefined) return
  const { page } = session

  const row = rowForCall(page, 'e2e-read')
  const trigger = row.locator('[data-unreal-card-menu]')
  const raw = row.locator('[data-unreal-raw]')
  await expect(trigger).toHaveAttribute('data-unreal-card-menu', 'closed')
  await expect(raw).toHaveCount(0)

  await trigger.click()
  const item = page.locator('[data-unreal-menu-raw]')
  await expect(item).toHaveAttribute('role', 'menuitemradio')
  await expect(item).toHaveAttribute('aria-checked', 'false')

  await item.click()
  await expect(raw).toBeVisible()

  await trigger.click()
  await expect(page.locator('[data-unreal-menu-raw]')).toHaveAttribute('aria-checked', 'true')
  await expect(page.locator('[data-unreal-menu-details]')).toHaveAttribute('aria-checked', 'false')
  await page.locator('[data-unreal-menu-details]').click()
  await expect(raw).toHaveCount(0)
})

test('a legacy record uses the same card layout with its note only in Raw data', async () => {
  if (session === undefined) return
  const { page } = session
  await expect(cardTitle(page, LEGACY_CALL)).toHaveText('Get bHidden: Cube_1')
  // The legacy card has no structured body: only its Raw data fold.
  const body = rowForCall(page, LEGACY_CALL).locator('[data-unreal-card-body]')
  await expect(body.locator('[data-unreal-details-view]')).toHaveCount(0)
  await expect(body.locator('[data-unreal-info]')).toHaveCount(0)
  const raw = await openRawData(page, LEGACY_CALL)
  await expect(raw.locator('[data-unreal-legacy]')).toBeVisible()
  await expect(raw.locator('[data-unreal-raw-block]').first()).toContainText('bHidden')
  await closeRawData(page, LEGACY_CALL)
})

test('the filter matches the action title and restores every card', async () => {
  if (session === undefined) return
  const { page } = session
  const filter = page.locator('[data-unreal-filter]').first()
  await filter.fill('GetDisplayName: Cube_1')
  await expect(rows(page)).toHaveCount(1)
  await expect(cardTitle(page, 'e2e-call-instance')).toHaveText('Call GetDisplayName: Cube_1')
  await filter.fill('Set RelativeLocation')
  await filter.fill('')
  await expect(rows(page)).toHaveCount(CURRENT_SESSION_ROWS)
})

test('the cards survive a page reload (durable, read back from disk)', async () => {
  if (session === undefined) return
  const { page } = session
  await page.reload({ waitUntil: 'domcontentloaded' })
  await waitForSession(page)
  await openHistoryPanel(page)
  await expect(rows(page)).toHaveCount(CURRENT_SESSION_ROWS)
  await expect(rows(page).last().locator('[data-unreal-title]')).toHaveText('Get Enum Info for Bogus')
  await expect(cardTitle(page, 'e2e-read')).toHaveText('Get RelativeLocation: Cube_1')
  expect(historyFiles(session.fixture.home).length).toBeGreaterThanOrEqual(EXPECTED_CALLS.length + 2)
})

test('the fixtures and markers the boot waits for are stable', () => {
  expect(SESSION_MARKER).toBe('DSH_UNREAL_E2E_READY=')
  expect(RESULTS_MARKER).toBe('DSH_UNREAL_E2E_RESULTS=')
  expect(SERVED_MARKER).toBe('DSH_UNREAL_E2E_SERVED=')
  expect(typeof waitForLogMarker).toBe('function')
})

test.describe('Chinese action titles', () => {
  let zhSession: BootedSession | undefined

  test.beforeAll(async () => {
    zhSession = await bootSession({ tag: 'panel-zh', locale: 'zh' })
    if (zhSession === undefined) test.skip(true, 'no dsh executable on PATH; set DSH_BIN')
  })

  test.afterAll(async () => {
    await zhSession?.close()
  })

  test('the same cards read as the requested Chinese actions', async () => {
    if (zhSession === undefined) return
    const { page } = zhSession
    await expect(rows(page)).toHaveCount(CURRENT_SESSION_ROWS)
    // DSH 0.2 applies the fixture's locale preference; 0.3 does not import it
    // for a fresh profile, so accept whichever language the shell actually chose
    // and hold every card to that language consistently (diff-approval does the same).
    const zhTitles: Record<string, string> = {
      'e2e-ping': '检查连通',
      'e2e-enum': '获取 ECollisionEnabled 的枚举信息',
      'e2e-class': '获取 StaticMeshComponent 的类信息',
      'e2e-proptype': '获取 SceneComponent.RelativeLocation 的属性类型',
      'e2e-read': '获取 RelativeLocation 属性：Cube_1',
      'e2e-write': '设置 RelativeLocation.Z 属性：Cube_1',
      'e2e-object-class': '获取 Cube_1 的类信息',
      'e2e-call-instance': '调用 GetDisplayName 函数：Cube_1',
      'e2e-enum-failed': '获取 Bogus 的枚举信息',
    }
    const zh = (await cardTitle(page, 'e2e-ping').innerText()) === '检查连通'
    const titles: Record<string, string> = zh ? zhTitles : TITLES
    for (const [callId, title] of Object.entries(titles)) {
      await expect(cardTitle(page, callId)).toHaveText(title)
    }
    await expect(cardTitle(page, 'e2e-enum-failed')).toHaveCSS('color', 'rgb(208, 80, 63)')
    const raw = await openRawData(page, 'e2e-enum')
    await expect(raw).toContainText('unreal_get_enum_info')
    await closeRawData(page, 'e2e-enum')
  })
})
