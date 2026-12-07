import { describe, expect, it } from 'vitest'
import { buildTree } from '../src/core/categories.ts'
import { carrySelection, checkState, filterTree, selectedNodes, toggleNode } from '../src/renderer/tree.ts'
import type { CategoryNode } from '../src/shared/types.ts'

const forums = [
  { id: 1, name: 'Кино - Наше - Драма', count: 1 },
  { id: 2, name: 'Кино - Наше - Ёлки', count: 1 },
  { id: 3, name: 'Кино - HD Video', count: 1 },
  { id: 4, name: 'Музыка - Шансон', count: 1 }
]
const tree = buildTree(forums)
const find = (key: string, nodes: CategoryNode[] = tree): CategoryNode =>
  nodes.flatMap(function all(n): CategoryNode[] { return [n, ...n.children.flatMap(all)] }).find((n) => n.key === key)!
const shape = (nodes: CategoryNode[]): unknown => Object.fromEntries(nodes.map((n) => [n.name, shape(n.children)]))

describe('selection', () => {
  it('selects the children with their parent and clears them again', () => {
    const selected = toggleNode(find('Кино'), new Set([4]))
    expect([...selected].sort()).toEqual([1, 2, 3, 4])
    expect(checkState(find('Кино - Наше - Драма'), selected)).toBe('true')
    expect([...toggleNode(find('Кино'), selected)]).toEqual([4])
  })

  it('shows a partly selected parent as mixed, and selects the rest on click', () => {
    const selected = toggleNode(find('Кино - Наше - Драма'), new Set())
    expect(['Кино', 'Кино - Наше', 'Кино - HD Video', 'Музыка'].map((k) => checkState(find(k), selected))).toEqual(['mixed', 'mixed', 'false', 'false'])
    expect(checkState(find('Кино'), toggleNode(find('Кино'), selected))).toBe('true')
  })

  it('names a fully selected parent instead of its children', () => {
    expect(selectedNodes(tree, new Set([1, 2, 4])).map((n) => n.key)).toEqual(['Кино - Наше', 'Музыка'])
    expect(selectedNodes(tree, new Set([1, 3])).map((n) => n.name)).toEqual(['Драма', 'HD Video'])
  })

  it('names a forum that has subforums when only the forum itself is selected', () => {
    const nested = buildTree([{ id: 1, name: 'A - B', count: 1 }, { id: 2, name: 'A - B - C', count: 1 }])
    expect(selectedNodes(nested, new Set([1])).flatMap((n) => n.forumIds)).toEqual([1])
  })

  it('keeps a whole category selected when an import adds forums to it', () => {
    const grown = buildTree([...forums, { id: 5, name: 'Кино - Сериалы', count: 1 }])
    expect([...carrySelection(tree, grown, new Set([1, 2, 3]))].sort()).toEqual([1, 2, 3, 5])
    expect([...carrySelection(tree, grown, new Set([1]))]).toEqual([1])
  })
})

describe('filterTree', () => {
  it('keeps the ancestors of matches and opens them', () => {
    const { nodes, open } = filterTree(tree, 'драм')
    expect(shape(nodes)).toEqual({ Кино: { Наше: { Драма: {} } } })
    expect([...open]).toEqual(['Кино', 'Кино - Наше'])
  })

  it('keeps everything inside a match, closed', () => {
    const { nodes, open } = filterTree(tree, 'КИНО')
    expect(shape(nodes)).toEqual({ Кино: { 'HD Video': {}, Наше: { Драма: {}, Ёлки: {} } } })
    expect(open.size).toBe(0)
  })

  it('treats е and ё alike, takes words in any order and leaves selection to the whole node', () => {
    expect(shape(filterTree(tree, 'елки').nodes)).toEqual({ Кино: { Наше: { Ёлки: {} } } })
    expect(shape(filterTree(tree, 'video hd').nodes)).toEqual({ Кино: { 'HD Video': {} } })
    expect(filterTree(tree, 'елки').nodes[0].forumIds).toEqual(find('Кино').forumIds)
  })

  it('returns nothing without a match and everything without text', () => {
    expect(filterTree(tree, 'xyz').nodes).toEqual([])
    expect(filterTree(tree, '  ').nodes).toBe(tree)
  })
})
