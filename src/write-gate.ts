/**
 * Write-action approval gate.
 *
 * The plugin contributes a `tools/pre-execute` waterfall listener. For every
 * mutating `unreal_*` tool it returns `{ kind: 'ask' }`, and the DSH tool
 * pipeline performs the actual approval request, browser popup, audit pair,
 * cancellation, and fail-closed handling. The plugin therefore never renders
 * its own permission UI: the stock DSH approval surface is the gate.
 *
 * Under the `ask` approval policy the browser takes over the composer with the
 * usual Allow / Reject card. Under `never` (the `danger-full-access` preset)
 * the same decision resolves `rejected` without a prompt, so a write tool call
 * is denied deterministically.
 *
 * @module dsh-unreal/write-gate
 */

import type { Context } from '@deepseek-ai/cordis'
import type { PreToolDecision } from '@deepseek-ai/dsh-tools'

import { OWNED_TOOLS } from './tools.ts'

/**
 * Tools that cannot change editor, asset, UMG, material, or PIE state.
 *
 * New tools are gated by default: adding a name here is an explicit assertion
 * that the tool is read-only. Screenshot/load/unload tools write files or touch
 * caches but never mutate the editor project, so they stay outside the gate.
 */
export const READ_ONLY_TOOLS: ReadonlySet<string> = new Set([
  'unreal_ping',
  'unreal_get_editor_info',
  'unreal_get_enum_info',
  'unreal_get_struct_info',
  'unreal_get_class_info',
  'unreal_get_function_info',
  'unreal_get_object_class',
  'unreal_get_property_type',
  'unreal_get_property_value',
  'unreal_is_pie_running',
  'unreal_screenshot',
  'unreal_get_recent_log',
  'unreal_set_tool_groups',
  'unreal_get_widget_roots',
  'unreal_get_widget_blueprint_path',
  'unreal_get_widget_class_path',
  'unreal_get_widget_tree_diff',
  'unreal_reset_widget_tree_diff_cache',
  'unreal_get_widget_geometry',
  'unreal_is_mouse_input_pending',
  'unreal_get_list_view_info',
  'unreal_get_list_entry_info',
  'unreal_scroll_to_list_entry',
  'unreal_capture_widget_screenshot',
  'unreal_is_widget_variable',
  'unreal_get_user_widget_root',
  'unreal_get_widget_text_active_states',
  'unreal_get_dirty_assets',
  'unreal_get_blueprint_lua_path',
  'unreal_get_blueprint_info',
  'unreal_get_current_level_info',
  'unreal_is_current_level_dirty',
  'unreal_get_level_script_blueprint',
  'unreal_get_blueprint_graphs',
  'unreal_get_graph_nodes',
  'unreal_convert_blueprint_to_typescript',
  'unreal_get_blueprint_graph_structure',
  'unreal_get_node_pins',
  'unreal_list_assets',
  'unreal_list_folders',
  'unreal_get_asset_info',
  'unreal_does_asset_exist',
  'unreal_load_asset',
  'unreal_unload_asset',
  'unreal_get_umg_widget_tree',
  'unreal_get_umg_widget_parent',
  'unreal_get_umg_widget_children',
  'unreal_get_umg_widget_slot',
  'unreal_get_widget_animations',
  'unreal_get_widget_animation_tracks',
])

/**
 * Whether one tool call needs a write approval.
 *
 * Only tools this plugin owns are considered; a foreign tool named in the
 * listener is delegated with `next()`. Ownership plus the read-only exception
 * list means a newly added `unreal_*` tool is protected until it is classified.
 *
 * @param toolName - the tool name from the pending execution.
 * @returns true when the call can change editor state and should ask.
 */
export function isWriteTool(toolName: string): boolean {
  return OWNED_TOOLS.has(toolName) && !READ_ONLY_TOOLS.has(toolName)
}

/**
 * Build the approval decision for one pending call.
 *
 * @param toolName - the tool name from the pending execution.
 * @returns the `ask` decision for a write tool, or undefined for a read tool.
 */
export function writeApprovalDecision(toolName: string): PreToolDecision | undefined {
  if (!isWriteTool(toolName)) return undefined
  return {
    kind: 'ask',
    reason: `dsh-unreal: ${toolName} changes Unreal Editor state.`,
    displayReason: {
      en: `dsh-unreal wants to run ${toolName}. Allow this one write?`,
      zh: `dsh-unreal 请求执行写操作 ${toolName}。允许本次写入吗？`,
    },
  }
}

/**
 * Install the write gate on the plugin context.
 *
 * The listener delegates every read-only or foreign call with `next()`, so the
 * DSH approval seam remains the only consumer of this decision. Register it
 * only when the user's plugin config enables write approval.
 *
 * @param ctx - plugin context; the listener is disposed with the plugin fiber.
 */
export function registerWriteApproval(ctx: Context): void {
  ctx.on('tools/pre-execute', async (exec, next) => {
    const decision = writeApprovalDecision(exec.name)
    return decision ?? next()
  })
}
