import type { CategoryNode } from '../shared/types.ts'

/** Ids of the chosen forums. Empty means no filter. */
export type Selection = ReadonlySet<number>
export type CheckState = 'true' | 'false' | 'mixed'

/** Forums without releases are not in the tree, so they count only where there are no others. */
export function checkState(node: CategoryNode, selected: Selection): CheckState {
  const has = (id: number) => selected.has(id)
  if (!node.forumIds.some(has)) return 'false'
  return (node.filledIds.length > 0 ? node.filledIds : node.forumIds).every(has) ? 'true' : 'mixed'
}

/** Whether the selection has every forum with releases, which is the same as no filter. */
export const coversAll = (nodes: CategoryNode[], selected: Selection) => nodes.every((n) => n.filledIds.every((id) => selected.has(id)))

/** The tree to show. Chips need the full one: a selected forum can lose its releases when deleted ones are hidden. */
export const withReleases = (nodes: CategoryNode[]): CategoryNode[] =>
  nodes.filter((n) => n.count > 0).map((n) => ({ ...n, children: withReleases(n.children) }))

/** Clears a fully selected node, otherwise selects all of it. */
export function toggleNode(node: CategoryNode, selected: Selection): Selection {
  const next = new Set(selected)
  const clear = checkState(node, selected) === 'true'
  for (const id of node.forumIds) {
    if (clear) next.delete(id)
    else next.add(id)
  }
  return next
}

/** The fewest nodes that cover the selection. */
export function selectedNodes(nodes: CategoryNode[], selected: Selection): CategoryNode[] {
  if (selected.size === 0) return []
  return nodes.flatMap((node) => {
    const state = checkState(node, selected)
    if (state === 'false') return []
    if (state === 'true') return [node]
    // A forum can have subforums and releases of its own.
    const inChildren = new Set(node.children.flatMap((c) => c.forumIds))
    const own = node.forumIds.filter((id) => selected.has(id) && !inChildren.has(id))
    const self = own.length ? [{ ...node, forumIds: own, filledIds: node.filledIds.filter((id) => own.includes(id)), children: [] }] : []
    return [...self, ...selectedNodes(node.children, selected)]
  })
}

/** An import can add forums to a category that is selected as a whole. */
export function carrySelection(before: CategoryNode[], after: CategoryNode[], selected: Selection): Selection {
  if (selected.size === 0) return selected
  const whole = new Set(selectedNodes(before, selected).filter((n) => n.children.length > 0).map((n) => n.key))
  const next = new Set(selected)
  const visit = (node: CategoryNode) => {
    if (whole.has(node.key)) for (const id of node.forumIds) next.add(id)
    else node.children.forEach(visit)
  }
  after.forEach(visit)
  return next
}

const fold = (s: string) => s.toLocaleLowerCase('ru').replaceAll('ё', 'е')

/** Nodes with all words in their name, with their ancestors and everything inside them. `open` leads to the matches. */
export function filterTree(nodes: CategoryNode[], text: string): { nodes: CategoryNode[]; open: Set<string> } {
  const words = fold(text).split(/\s+/).filter(Boolean)
  const open = new Set<string>()
  if (words.length === 0) return { nodes, open }
  const filter = (list: CategoryNode[]): CategoryNode[] =>
    list.flatMap((node) => {
      const name = fold(node.name)
      if (words.every((w) => name.includes(w))) return [node]
      open.add(node.key)
      const children = filter(node.children)
      if (children.length > 0) return [{ ...node, children }]
      open.delete(node.key)
      return []
    })
  return { nodes: filter(nodes), open }
}
