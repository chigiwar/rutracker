import type { CategoryNode } from '../shared/types.ts'

/** Ids of the chosen forums. Empty means no filter. */
export type Selection = ReadonlySet<number>
export type CheckState = 'true' | 'false' | 'mixed'

export function checkState(node: CategoryNode, selected: Selection): CheckState {
  const count = node.forumIds.reduce((n, id) => n + (selected.has(id) ? 1 : 0), 0)
  return count === 0 ? 'false' : count === node.forumIds.length ? 'true' : 'mixed'
}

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
    const self = own.length ? [{ ...node, forumIds: own, children: [] }] : []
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
