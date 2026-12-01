import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { OWNED_TOOLS } from '../src/tools.ts'
import {
  isWriteTool,
  READ_ONLY_TOOLS,
  writeApprovalDecision,
  writeApprovalForPolicy,
} from '../src/write-gate.ts'

describe('write gate classification', () => {
  it('asks before save/compile/edit/generic call tools', () => {
    for (const toolName of [
      'unreal_save_blueprint',
      'unreal_save_dirty_assets',
      'unreal_compile_blueprint',
      'unreal_set_property_value',
      'unreal_call_function',
      'unreal_call_functions',
      'unreal_add_material_expression',
      'unreal_start_pie',
      'unreal_widget_click',
    ]) {
      assert.equal(isWriteTool(toolName), true, toolName)
      const decision = writeApprovalDecision(toolName)
      assert.equal(decision?.kind, 'ask')
      assert.ok(decision?.reason.includes(toolName))
      assert.equal(decision?.displayReason?.zh.includes(toolName), true)
    }
  })

  it('delegates read-only, local-state and foreign tools', () => {
    for (const toolName of [
      'unreal_get_property_value',
      'unreal_screenshot',
      'unreal_get_dirty_assets',
      'unreal_set_tool_groups',
      'unreal_reset_widget_tree_diff_cache',
      'some_other_plugin_tool',
    ]) {
      assert.equal(isWriteTool(toolName), false, toolName)
      assert.equal(writeApprovalDecision(toolName), undefined, toolName)
    }
  })

  it('defers to DSH full access and asks only under the ask policy', () => {
    assert.equal(writeApprovalForPolicy('unreal_save_blueprint', 'never'), undefined)
    assert.equal(writeApprovalForPolicy('unreal_save_blueprint', undefined)?.kind, 'ask')
    assert.equal(writeApprovalForPolicy('unreal_save_blueprint', 'ask')?.kind, 'ask')
    assert.equal(writeApprovalForPolicy('unreal_get_property_value', 'ask'), undefined)
  })

  it('classifies every owned tool as either read-only or gated', () => {
    for (const toolName of OWNED_TOOLS) {
      assert.equal(
        isWriteTool(toolName),
        !READ_ONLY_TOOLS.has(toolName),
        `${toolName} must be classified exactly once`,
      )
    }
  })
})
