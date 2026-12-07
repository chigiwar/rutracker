import type { CategoryNode } from '../shared/types.ts'

const SEPARATOR = ' - '

/** Forum names are `Category - Subcategory - Forum`; anything after that belongs to the last part. */
function splitName(name: string): string[] {
  const [category, subcategory, ...forum] = name.split(SEPARATOR)
  if (subcategory === undefined) return [category]
  return forum.length ? [category, subcategory, forum.join(SEPARATOR)] : [category, subcategory]
}

/** A node's forums, `filledIds` (forums with releases) and count include those of its children. Its key is its full name. */
export function buildTree(forums: { id: number; name: string; count: number }[]): CategoryNode[] {
  const roots: CategoryNode[] = []
  const byKey = new Map<string, CategoryNode>()
  for (const forum of forums) {
    let siblings = roots
    let key = ''
    for (const name of splitName(forum.name)) {
      key = siblings === roots ? name : key + SEPARATOR + name
      let node = byKey.get(key)
      if (!node) {
        node = { key, name, forumIds: [], filledIds: [], count: 0, children: [] }
        byKey.set(key, node)
        siblings.push(node)
      }
      node.forumIds.push(forum.id)
      if (forum.count > 0) node.filledIds.push(forum.id)
      node.count += forum.count
      siblings = node.children
    }
  }
  const byName = (a: CategoryNode, b: CategoryNode) => a.name.localeCompare(b.name, 'ru')
  roots.sort(byName)
  for (const node of byKey.values()) node.children.sort(byName)
  return roots
}
