/**
 * One class-info record as a C++-ish class definition.
 *
 * The card answers the question the class lookup exists for — "what does this
 * class offer?" — in the shape a C++ reader expects: one declaration block with
 * the properties as fields and the BlueprintCallable functions as methods. Types
 * are rewritten from the canonical wire strings into `FVector` / `TArray<…>` /
 * `ECollisionEnabled` form; the reflected class path stays as a comment.
 *
 * The fields and methods sit in `// #region` blocks, the same folding convention
 * the generated Blueprint graph uses, so the card opens as a compact outline and
 * the reader expands the part they came for.
 *
 * The module is plain TypeScript (no JSX) so the rendering rule is unit-tested
 * without a DOM.
 *
 * @module dsh-unreal/client/class-definition
 */

import type { OperationView } from './wire.ts'

/** A declaration the definition block draws. */
interface Declaration {
  readonly text: string
}

/** Scalars whose C++ spelling differs from the wire's canonical name. */
const SCALAR_CPP: Readonly<Record<string, string>> = {
  bool: 'bool',
  byte: 'uint8',
  int32: 'int32',
  int64: 'int64',
  float: 'float',
  double: 'double',
  name: 'FName',
  string: 'FString',
  text: 'FText',
  object: 'UObject*',
}

/** Whether a value is a plain JSON object. */
function isRecordValue(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** A non-empty trimmed string, or `undefined`. */
function textOf(value: unknown): string | undefined {
  if (typeof value === 'string' && value.trim() !== '') return value
  return undefined
}

/** Split `kind(inner)` into its parts; `undefined` for a scalar Type. */
function innerTypeOf(type: string): { readonly kind: string; readonly inner: string } | undefined {
  const open = type.indexOf('(')
  if (open <= 0 || !type.endsWith(')')) return undefined
  return { kind: type.slice(0, open), inner: type.slice(open + 1, -1) }
}

/** The class/struct/enum name at the tail of a canonical Type argument. */
function leafName(path: string): string {
  const trimmed = path.trim()
  const cut = Math.max(trimmed.lastIndexOf('.'), trimmed.lastIndexOf('/'), trimmed.lastIndexOf(':'))
  const leaf = trimmed.slice(cut + 1)
  return leaf.startsWith('Default__') ? leaf.slice('Default__'.length) : leaf
}

/** Index of the first top-level comma in a Type argument list, or -1. */
function topLevelComma(inner: string): number {
  let depth = 0
  for (let index = 0; index < inner.length; index += 1) {
    const character = inner[index]
    if (character === '(') depth += 1
    else if (character === ')') depth -= 1
    else if (character === ',' && depth === 0) return index
  }
  return -1
}

/**
 * One canonical Type in C++ spelling.
 *
 * @param type - canonical wire Type, e.g. `struct(/Script/CoreUObject.Vector)`.
 * @returns the C++-ish type, e.g. `FVector`.
 */
export function cppType(type: string): string {
  const trimmed = type.trim()
  const scalar = SCALAR_CPP[trimmed]
  if (scalar !== undefined) return scalar
  const parsed = innerTypeOf(trimmed)
  if (parsed === undefined) return trimmed
  switch (parsed.kind) {
    case 'class':
      return leafName(parsed.inner)
    case 'object':
      return `${leafName(parsed.inner)}*`
    case 'struct': {
      const leaf = leafName(parsed.inner)
      return leaf.startsWith('F') ? leaf : `F${leaf}`
    }
    case 'enum': {
      const leaf = leafName(parsed.inner)
      return leaf.startsWith('E') ? leaf : `E${leaf}`
    }
    case 'array':
      return `TArray<${cppType(parsed.inner)}>`
    case 'set':
      return `TSet<${cppType(parsed.inner)}>`
    case 'map': {
      const split = topLevelComma(parsed.inner)
      if (split < 0) return `TMap<${cppType(parsed.inner)}, void>`
      return `TMap<${cppType(parsed.inner.slice(0, split))}, ${cppType(parsed.inner.slice(split + 1))}>`
    }
    default:
      return trimmed
  }
}

/** One function declaration line, e.g. `static void SetText(FText InText);`. */
function functionDeclaration(fn: Record<string, unknown>): string | undefined {
  const name = textOf(fn['name'])
  if (name === undefined) return undefined
  const rawParameters = Array.isArray(fn['parameters']) ? fn['parameters'] : []
  const parameters = rawParameters.flatMap((raw): string[] => {
    if (!isRecordValue(raw)) return []
    const parameterName = textOf(raw['name'])
    const parameterType = textOf(raw['type'])
    if (parameterName === undefined || parameterType === undefined) return []
    const direction = textOf(raw['direction']) ?? 'input'
    const reference = direction === 'input' ? '' : '&'
    return [`${cppType(parameterType)}${reference} ${parameterName}`]
  })
  const returnType = textOf(fn['returnType'])
  const staticPrefix = fn['static'] === true ? 'static ' : ''
  return `    ${staticPrefix}${returnType === undefined ? 'void' : cppType(returnType)} ${name}(${parameters.join(', ')});`
}

/** One property declaration line, e.g. `    FText Text;`. */
function propertyDeclaration(property: Record<string, unknown>): string | undefined {
  const name = textOf(property['name'])
  if (name === undefined) return undefined
  const type = textOf(property['type'])
  if (type === undefined) return undefined
  return `    ${cppType(type)} ${name};`
}

/**
 * Render one class-info record as a C++-ish class definition.
 *
 * @param operation - the recorded class lookup.
 * @returns the definition text; `undefined` when the record carries no readable
 *   class shape (the card then keeps its generic Details view).
 */
export function classDefinition(operation: OperationView): string | undefined {
  const result = isRecordValue(operation.result) ? operation.result : undefined
  if (result === undefined) return undefined
  const rawProperties = Array.isArray(result['properties']) ? result['properties'] : []
  const rawFunctions = Array.isArray(result['functions']) ? result['functions'] : []
  const properties: Declaration[] = rawProperties.flatMap((raw) => {
    if (!isRecordValue(raw)) return []
    const text = propertyDeclaration(raw)
    return text === undefined ? [] : [{ text }]
  })
  const functions: Declaration[] = rawFunctions.flatMap((raw) => {
    if (!isRecordValue(raw)) return []
    const text = functionDeclaration(raw)
    return text === undefined ? [] : [{ text }]
  })
  if (properties.length === 0 && functions.length === 0) return undefined
  const path = textOf(result['path']) ?? operation.targetType ?? ''
  const className = path === '' ? 'UClass' : leafName(path)
  const classPrefix = className.startsWith('U') || className.startsWith('A') ? '' : 'U'
  const lines: string[] = []
  if (path !== '') lines.push(`// ${path}`)
  lines.push(`class ${classPrefix}${className}`)
  lines.push('{')
  lines.push('public:')
  if (properties.length > 0) {
    lines.push('    // #region properties')
    for (const property of properties) lines.push(property.text)
    lines.push('    // #endregion')
  }
  if (functions.length > 0) {
    lines.push('    // #region BlueprintCallable functions')
    for (const fn of functions) lines.push(fn.text)
    lines.push('    // #endregion')
  }
  lines.push('};')
  return lines.join('\n')
}
