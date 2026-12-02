/**
 * Element and CSS inspection plus live debugging edits, driven over CDP.
 *
 * Resolves either a CSS selector or a `browser_snapshot` inventory index
 * (`[data-dsh-el="<index>"]`), including cross-origin OOPIF iframes resolved via
 * {@link resolveFrameNode}.
 *
 * @module
 */

import type { CdpClient } from './debugger-session.ts'
import { resolveFrameNode } from './debugger-frame.ts'

/** Computed-style properties returned when the caller names none. */
export const DEFAULT_COMPUTED_PROPERTIES = [
  'display',
  'position',
  'width',
  'height',
  'margin',
  'padding',
  'color',
  'background-color',
  'font-family',
  'font-size',
  'font-weight',
  'line-height',
  'border',
  'flex-direction',
  'gap',
  'overflow',
  'opacity',
  'z-index',
  'transform',
] as const

const FORBIDDEN_ATTRIBUTES = new Set(['srcdoc'])
const SCRIPT_ATTRIBUTES = /^on[a-z]|^(src|href|xlink:href)$/i

export interface ElementLocator {
  selector?: string
  index?: number
  frame?: number
}

export interface AttributeView {
  name: string
  value: string
}

export interface MatchedRuleView {
  selector: string
  origin: string
  declarations: string[]
  media?: string
}

export interface ElementView {
  identity: string
  domPath: string
  inventoryIndex?: number
  box?: { x: number; y: number; width: number; height: number }
  boxModel?: { content: string; padding: string; border: string; margin: string }
  computed: Record<string, string>
  inlineStyle: string[]
  matchedRules: MatchedRuleView[]
  attributes: AttributeView[]
  childNodeCount: number
}

export interface DebuggerFrames {
  order(): readonly string[]
  frameId(chromeFrameId: number): string | undefined
  defaultContext(frameId: string): number | undefined
  observe(method: string, params: unknown): void
}

interface ExecutionContextPayload {
  context?: { id?: number; origin?: string; name?: string; auxData?: { frameId?: string; isDefault?: boolean } }
}

interface FrameNavigatedPayload {
  frame?: { id?: string; parentId?: string; url?: string }
}

/** Track the frame tree and each frame's default execution context from CDP events. */
export class FrameRegistry implements DebuggerFrames {
  private frames: string[] = []
  private contexts = new Map<string, number>()
  private bindings = new Map<number, string>()

  bindFrame(chromeFrameId: number, cdpFrameId: string): void {
    this.bindings.set(chromeFrameId, cdpFrameId)
  }

  frameId(chromeFrameId: number): string | undefined {
    return this.bindings.get(chromeFrameId)
  }

  order(): readonly string[] {
    return this.frames
  }

  defaultContext(frameId: string): number | undefined {
    return this.contexts.get(frameId)
  }

  setTree(ids: readonly string[]): void {
    this.frames = [...ids]
  }

  observe(method: string, params: unknown): void {
    switch (method) {
      case 'Runtime.executionContextCreated': {
        const context = (params as ExecutionContextPayload).context
        const frameId = context?.auxData?.frameId
        if (frameId === undefined || context?.id === undefined) return
        if (context.auxData?.isDefault !== true) return
        this.contexts.set(frameId, context.id)
        break
      }
      case 'Runtime.executionContextDestroyed': {
        const id = (params as { executionContextId?: number }).executionContextId
        if (id === undefined) return
        for (const [frameId, contextId] of this.contexts) {
          if (contextId === id) this.contexts.delete(frameId)
        }
        break
      }
      case 'Runtime.executionContextsCleared':
        this.contexts.clear()
        this.bindings.clear()
        break
      case 'Page.frameNavigated': {
        const frame = (params as FrameNavigatedPayload).frame
        if (frame?.id === undefined) return
        if (frame.parentId === undefined) {
          this.frames = [frame.id]
          this.contexts.clear()
          this.bindings.clear()
          break
        }
        if (!this.frames.includes(frame.id)) this.frames.push(frame.id)
        break
      }
      case 'Page.frameDetached': {
        const frameId = (params as { frameId?: string }).frameId
        if (frameId === undefined) return
        this.frames = this.frames.filter((id) => id !== frameId)
        this.contexts.delete(frameId)
        for (const [chromeId, cdpId] of this.bindings) if (cdpId === frameId) this.bindings.delete(chromeId)
        break
      }
      default:
        break
    }
  }
}

/** Resolve one locator to a CDP node id. */
export async function resolveNodeId(
  client: CdpClient,
  locator: ElementLocator,
  frames?: DebuggerFrames,
  uniqueContextId?: string,
): Promise<number> {
  if (uniqueContextId !== undefined) {
    const selector = locator.selector ?? (typeof locator.index === 'number' && Number.isInteger(locator.index) && locator.index > 0
      ? `[data-dsh-el="${locator.index}"]` : undefined)
    if (selector === undefined) throw new Error('Provide exactly one of selector or index to identify the element.')
    return resolveFrameNode(client, selector, uniqueContextId)
  }
  if (typeof locator.selector === 'string' && locator.selector.trim() !== '') {
    const root = (await client.send('DOM.getDocument', { depth: 0 })) as { root?: { nodeId?: number } }
    const documentNodeId = root.root?.nodeId
    if (documentNodeId === undefined) throw new Error('The page document is unavailable.')
    const found = (await client.send('DOM.querySelector', { nodeId: documentNodeId, selector: locator.selector })) as { nodeId?: number }
    if (found.nodeId === undefined || found.nodeId === 0) {
      throw new Error(`No element matches the selector ${locator.selector}.`)
    }
    return found.nodeId
  }
  if (typeof locator.index === 'number' && Number.isInteger(locator.index) && locator.index > 0) {
    return resolveInventoryIndex(client, locator.index, locator.frame ?? 0, frames)
  }
  throw new Error('Provide exactly one of selector or index to identify the element.')
}

async function resolveInventoryIndex(
  client: CdpClient,
  index: number,
  frame: number,
  frames: DebuggerFrames | undefined,
): Promise<number> {
  const contextId = await frameContextId(client, frame, frames)
  const evaluated = (await client.send('Runtime.evaluate', {
    expression: `document.querySelector('[data-dsh-el="${index}"]')`,
    ...contextId === undefined ? {} : { contextId },
    returnByValue: false,
    objectGroup: 'dsh-devtools',
    includeCommandLineAPI: false,
  })) as { result?: { objectId?: string; subtype?: string } }
  const objectId = evaluated.result?.objectId
  if (objectId === undefined || evaluated.result?.subtype === 'null') {
    throw new Error(`Inventory index ${index} no longer matches an element${frame === 0 ? '' : ` in frame ${frame}`}. Call browser_snapshot again for fresh indices.`)
  }
  try {
    const node = (await client.send('DOM.requestNode', { objectId })) as { nodeId?: number }
    if (node.nodeId === undefined) throw new Error(`Inventory index ${index} could not be resolved to a DOM node.`)
    return node.nodeId
  } finally {
    void client.send('Runtime.releaseObject', { objectId }).catch(() => undefined)
  }
}

export async function frameContextId(
  _client: CdpClient,
  frame: number,
  frames: DebuggerFrames | undefined,
): Promise<number | undefined> {
  if (frame === 0) return undefined
  const frameId = frames?.frameId(frame)
  if (frameId === undefined) {
    throw new Error(`Frame ${frame} does not exist in the current page.`)
  }
  const context = frames?.defaultContext(frameId)
  if (context !== undefined) return context
  throw new Error(`Frame ${frame} has no usable page JavaScript context.`)
}

export function frameIdAt(frames: DebuggerFrames | undefined, frame: number): string | undefined {
  return frames?.frameId(frame)
}

export async function syncFrames(client: CdpClient, frames: FrameRegistry): Promise<void> {
  const tree = (await client.send('Page.getFrameTree', {})) as { frameTree?: FrameTreeNode }
  frames.setTree(flattenFrameTree(tree.frameTree).map((frame) => frame.id ?? '').filter((id) => id !== ''))
}

interface FrameTreeNode {
  frame?: { id?: string; url?: string }
  childFrames?: FrameTreeNode[]
}

function flattenFrameTree(node: FrameTreeNode | undefined): { id?: string; url?: string }[] {
  if (node?.frame === undefined) return []
  const frames = [node.frame]
  for (const child of node.childFrames ?? []) frames.push(...flattenFrameTree(child))
  return frames
}

export async function inspectElement(
  client: CdpClient,
  nodeId: number,
  properties?: readonly string[],
): Promise<ElementView> {
  const described = (await client.send('DOM.describeNode', { nodeId, depth: 0, pierce: false })) as { node?: DescribedNode }
  const node = described.node ?? {}
  const attributes = attributePairs(node.attributes)
  const computedResponse = (await client.send('CSS.getComputedStyleForNode', { nodeId })) as {
    computedStyle?: { name: string; value: string }[]
  }
  const computedStyles = computedResponse.computedStyle ?? []
  const requested = properties === undefined || properties.length === 0
    ? [...DEFAULT_COMPUTED_PROPERTIES]
    : properties
  const computed: Record<string, string> = {}
  for (const name of requested) {
    if (name in computed) continue
    const found = computedStyles.find((entry) => entry.name.toLowerCase() === name.toLowerCase())
    computed[name] = found === undefined ? '(not set)' : found.value
  }
  const matched = await matchedRules(client, nodeId)
  const boxModel = await boxModelOf(client, nodeId)
  const inventory = attributes.find((attribute) => attribute.name === 'data-dsh-el')
  const inventoryIndex = inventory === undefined ? undefined : Number(inventory.value)
  return {
    identity: shortIdentity(node, attributes),
    domPath: await describePath(client, nodeId, described),
    ...(inventoryIndex === undefined || !Number.isInteger(inventoryIndex) ? {} : { inventoryIndex }),
    ...(boxModel === undefined ? {} : { box: boxModel.box, boxModel: boxModel.boxes }),
    computed,
    inlineStyle: matched.inline,
    matchedRules: matched.rules,
    attributes,
    childNodeCount: node.childNodeCount ?? 0,
  }
}

interface DescribedNode {
  nodeName?: string
  localName?: string
  attributes?: string[]
  childNodeCount?: number
  parentId?: number
}

async function describeNode(client: CdpClient, nodeId: number): Promise<DescribedNode> {
  const described = (await client.send('DOM.describeNode', { nodeId, depth: 0, pierce: false })) as { node?: DescribedNode }
  return described.node ?? {}
}

export async function matchedRules(
  client: CdpClient,
  nodeId: number,
): Promise<{ inline: string[]; rules: MatchedRuleView[] }> {
  const response = (await client.send('CSS.getMatchedStylesForNode', { nodeId })) as {
    inlineStyle?: StylePayload
    matchedCSSRules?: MatchedRulePayload[]
    inherited?: { matchedCSSRules?: MatchedRulePayload[] }[]
  }
  const rules: MatchedRuleView[] = (response.matchedCSSRules ?? []).map((entry) => toRuleView(entry, 'author'))
  for (const inherited of response.inherited ?? []) {
    for (const entry of inherited.matchedCSSRules ?? []) rules.push(toRuleView(entry, 'inherited'))
  }
  return { inline: declarationsOf(response.inlineStyle), rules }
}

interface StylePayload {
  cssProperties?: { name: string; value: string; important?: boolean; disabled?: boolean }[]
  cssText?: string
  styleSheetId?: string
  range?: RangePayload
}

interface MatchedRulePayload {
  rule?: {
    selectorList?: { text?: string }
    origin?: string
    media?: { text?: string }[]
    styleSheetId?: string
    style?: StylePayload
  }
  matchingSelectors?: number[]
}

function toRuleView(entry: MatchedRulePayload, origin: string): MatchedRuleView {
  const rule = entry.rule ?? {}
  const matching = entry.matchingSelectors ?? []
  const selector = matching.length === 0
    ? rule.selectorList?.text ?? '(unknown selector)'
    : matching
        .map((position) => rule.selectorList?.text?.split(',')[position]?.trim() ?? '')
        .filter((part) => part !== '')
        .join(', ')
  const media = (rule.media ?? []).map((query) => query.text ?? '').filter((text) => text !== '').join(' and ')
  return {
    selector: selector === '' ? rule.selectorList?.text ?? '(unknown selector)' : selector,
    origin: rule.origin ?? origin,
    declarations: declarationsOf(rule.style),
    ...(media === '' ? {} : { media }),
  }
}

const LONGHANDS_OF: Record<string, readonly string[]> = {
  margin: ['margin-top', 'margin-right', 'margin-bottom', 'margin-left'],
  padding: ['padding-top', 'padding-right', 'padding-bottom', 'padding-left'],
  gap: ['row-gap', 'column-gap'],
  overflow: ['overflow-x', 'overflow-y'],
  background: ['background-color', 'background-image', 'background-position', 'background-size', 'background-repeat', 'background-attachment'],
  border: ['border-width', 'border-style', 'border-color'],
  inset: ['top', 'right', 'bottom', 'left'],
}

export function canonicalizeDeclarations(
  declarations: readonly string[],
  edited: ReadonlySet<string> = new Set(),
): string[] {
  const present = new Set<string>()
  for (const declaration of declarations) {
    const separator = declaration.indexOf(':')
    if (separator < 0) continue
    present.add(declaration.slice(0, separator).trim().toLowerCase())
  }
  const covered = new Set<string>()
  for (const [shorthand, longhands] of Object.entries(LONGHANDS_OF)) {
    if (!present.has(shorthand)) continue
    for (const longhand of longhands) {
      if (!edited.has(longhand)) covered.add(longhand)
    }
  }
  return declarations.filter((declaration) => {
    const separator = declaration.indexOf(':')
    if (separator < 0) return true
    return !covered.has(declaration.slice(0, separator).trim().toLowerCase())
  })
}

export function declarationsOf(style: StylePayload | undefined): string[] {
  const seen = new Set<string>()
  const declarations: string[] = []
  for (const property of style?.cssProperties ?? []) {
    if (property.disabled === true) continue
    if (property.name.startsWith('--')) continue
    const name = property.name.trim().toLowerCase()
    if (name === '' || seen.has(name)) continue
    seen.add(name)
    declarations.push(`${property.name}: ${property.value}${property.important === true ? ' !important' : ''}`)
  }
  return canonicalizeDeclarations(declarations)
}

async function boxModelOf(
  client: CdpClient,
  nodeId: number,
): Promise<{ box: { x: number; y: number; width: number; height: number }; boxes: { content: string; padding: string; border: string; margin: string } } | undefined> {
  let model: { content?: number[]; padding?: number[]; border?: number[]; margin?: number[] } | undefined
  try {
    const response = (await client.send('DOM.getBoxModel', { nodeId })) as { model?: typeof model }
    model = response.model
  } catch {
    return undefined
  }
  const content = model?.content
  if (content === undefined || content.length < 8) return undefined
  const left = Math.min(content[0]!, content[6]!)
  const top = Math.min(content[1]!, content[3]!)
  const right = Math.max(content[2]!, content[4]!)
  const bottom = Math.max(content[5]!, content[7]!)
  return {
    box: { x: round(left), y: round(top), width: round(right - left), height: round(bottom - top) },
    boxes: {
      content: `${round(right - left)}x${round(bottom - top)}`,
      padding: quadToEdges(model?.padding),
      border: quadToEdges(model?.border),
      margin: quadToEdges(model?.margin),
    },
  }
}

function quadToEdges(quad: number[] | undefined): string {
  if (quad === undefined || quad.length < 8) return '0px 0px 0px 0px'
  const [x1, y1, x2, , , y3, x4, y4] = quad as [number, number, number, number, number, number, number, number]
  return `${round(Math.abs(y1 - y3))}px ${round(Math.abs(x2 - x1))}px ${round(Math.abs(y4 - y1))}px ${round(Math.abs(x1 - x4))}px`
}

function round(value: number): number {
  return Math.round(value * 10) / 10
}

export function shortIdentity(node: { nodeName?: string; localName?: string }, attributes: AttributeView[]): string {
  const tag = (node.localName ?? node.nodeName ?? 'node').toLowerCase()
  const id = attributes.find((attribute) => attribute.name === 'id')?.value
  if (id !== undefined && id !== '') return `${tag}#${id}`
  const firstClass = attributes.find((attribute) => attribute.name === 'class')?.value?.split(/\s+/).find((entry) => entry !== '')
  return firstClass === undefined ? tag : `${tag}.${firstClass}`
}

export function attributePairs(attributes: string[] | undefined): AttributeView[] {
  const pairs: AttributeView[] = []
  const list = attributes ?? []
  for (let index = 0; index + 1 < list.length; index += 2) {
    pairs.push({ name: list[index]!, value: list[index + 1]! })
  }
  return pairs
}

async function describePath(
  client: CdpClient,
  nodeId: number,
  target?: { node?: DescribedNode },
): Promise<string> {
  const origin = target?.node ?? await describeNode(client, nodeId)
  const segments: string[] = [shortIdentity(origin, attributePairs(origin.attributes))]
  let current = origin
  for (let depth = 0; depth < 16; depth += 1) {
    const parentId = current.parentId
    if (parentId === undefined || parentId <= 0) break
    let parent: DescribedNode
    try {
      parent = await describeNode(client, parentId)
    } catch {
      break
    }
    if (parent.nodeName === undefined) break
    segments.unshift(shortIdentity(parent, attributePairs(parent.attributes)))
    current = parent
  }
  return segments.join(' > ')
}

export async function setInlineStyle(
  client: CdpClient,
  nodeId: number,
  properties: readonly { name: string; value: string; important?: boolean }[],
): Promise<string[]> {
  const matched = (await client.send('CSS.getMatchedStylesForNode', { nodeId })) as { inlineStyle?: StylePayload }
  const inline = matched.inlineStyle
  const merged = mergeDeclarations(inline, properties)
  const text = merged.map((declaration) => `${declaration};`).join(' ')
  const styleSheetId = inline?.styleSheetId
  const range = inline?.range
  if (styleSheetId !== undefined && range !== undefined) {
    await client.send('CSS.setStyleTexts', {
      edits: [{ styleSheetId, range, text }],
      nodeForPropertySyntaxValidation: nodeId,
    })
    return merged
  }
  await client.send('DOM.setAttributeValue', { nodeId, name: 'style', value: inlineText(merged) })
  return merged
}

function inlineText(declarations: readonly string[]): string {
  return declarations.length === 0 ? '' : declarations.map((declaration) => `${declaration};`).join(' ')
}

export async function setMatchedRuleStyle(
  client: CdpClient,
  nodeId: number,
  properties: readonly { name: string; value: string; important?: boolean }[],
): Promise<{ selector: string; declarations: string[] }> {
  const response = (await client.send('CSS.getMatchedStylesForNode', { nodeId })) as {
    matchedCSSRules?: MatchedRulePayload[]
  }
  const rule = (response.matchedCSSRules ?? []).map((entry) => entry.rule).find((candidate) => candidate?.styleSheetId !== undefined)
  const styleSheetId = rule?.styleSheetId
  if (rule === undefined || styleSheetId === undefined) {
    throw new Error('This element has no matching author stylesheet rule to edit; use mode "inline" instead.')
  }
  const merged = mergeDeclarations(rule.style, properties)
  const range = rule.style?.range
  if (range === undefined) throw new Error('The matching stylesheet rule has no editable declaration range.')
  const edited = await client.send('CSS.setStyleTexts', {
    edits: [{ styleSheetId, range, text: inlineText(merged) }],
    nodeForPropertySyntaxValidation: nodeId,
  }) as { styles?: StylePayload[] }
  const applied = edited.styles?.[0]
  if (applied === undefined) throw new Error('Chrome did not return the edited stylesheet rule.')
  return { selector: rule.selectorList?.text ?? '(unknown selector)', declarations: declarationsOf(applied) }
}

interface RangePayload {
  startLine: number
  startColumn: number
  endLine: number
  endColumn: number
}

export function mergeDeclarations(
  style: StylePayload | undefined,
  properties: readonly { name: string; value: string; important?: boolean }[],
): string[] {
  const edits = new Map<string, { name: string; value: string; important?: boolean }>()
  for (const property of properties) edits.set(property.name.trim().toLowerCase(), property)
  const covered = new Set([...edits.keys()].flatMap((name) => LONGHANDS_OF[name] ?? []))
  const declarations: string[] = []
  const seen = new Set<string>()
  for (const property of style?.cssProperties ?? []) {
    const key = property.name.trim().toLowerCase()
    if (property.disabled === true || seen.has(key)) continue
    seen.add(key)
    if (edits.has(key) || covered.has(key)) continue
    declarations.push(`${property.name}: ${property.value}${property.important === true ? ' !important' : ''}`)
  }
  for (const edit of edits.values()) {
    if (edit.value === '') continue
    declarations.push(`${edit.name}: ${edit.value}${edit.important === true ? ' !important' : ''}`)
  }
  return canonicalizeDeclarations(declarations, new Set(edits.keys()))
}

export function attributeRisk(name: string): 'forbidden' | 'script' | 'normal' {
  const normalized = name.trim().toLowerCase()
  if (normalized === '' || /[\s<>]/.test(normalized)) return 'forbidden'
  if (FORBIDDEN_ATTRIBUTES.has(normalized)) return 'forbidden'
  if (SCRIPT_ATTRIBUTES.test(normalized)) return 'script'
  return 'normal'
}

export async function setAttribute(
  client: CdpClient,
  nodeId: number,
  name: string,
  value: string | undefined,
  remove: boolean,
): Promise<void> {
  if (remove) {
    await client.send('DOM.removeAttribute', { nodeId, name })
    return
  }
  if (value === undefined) return
  await client.send('DOM.setAttributeValue', { nodeId, name, value })
}

export async function attributeValue(client: CdpClient, nodeId: number, name: string): Promise<string | undefined> {
  const found = (await client.send('DOM.getAttributes', { nodeId })) as { attributes?: string[] }
  return attributePairs(found.attributes).find((attribute) => attribute.name.toLowerCase() === name.toLowerCase())?.value
}
