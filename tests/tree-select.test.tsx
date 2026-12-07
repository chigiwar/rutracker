import { describe, expect, it } from 'vitest'
import { buildTree } from '../src/core/categories.ts'
import { carrySelection, checkState, coversAll, filterTree, selectedNodes, toggleNode, withReleases } from '../src/renderer/tree.ts'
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

  it.each([3, 0])('removes the chip of a parent forum that has %i releases of its own', (count) => {
    const nested = buildTree([{ id: 10, name: 'Игры - Windows', count }, { id: 11, name: 'Игры - Windows - Квесты', count: 4 }])
    const selected = new Set([10])
    const chips = selectedNodes(nested, selected)
    expect(chips.map((n) => n.name)).toContain('Windows')
    expect([...chips.reduce((s, chip) => toggleNode(chip, s), selected as ReadonlySet<number>)]).toEqual([])
  })

  it('keeps a whole category selected when an import adds forums to it', () => {
    const grown = buildTree([...forums, { id: 5, name: 'Кино - Сериалы', count: 1 }])
    expect([...carrySelection(tree, grown, new Set([1, 2, 3]))].sort()).toEqual([1, 2, 3, 5])
    expect([...carrySelection(tree, grown, new Set([1]))]).toEqual([1])
  })
})

describe('forums without releases', () => {
  // As with deleted releases hidden: Ёлки and everything in Архив have only deleted ones.
  const hidden = [...forums, { id: 5, name: 'Архив - Старое', count: 1 }].map((f) => ({ ...f, count: f.id === 2 || f.id === 5 ? 0 : 1 }))
  const full = buildTree(hidden)
  const shown = withReleases(full)
  const chips = (...ids: number[]) => selectedNodes(full, new Set(ids)).map((n) => n.name)

  it('are not in the tree, nor are parents left empty', () => {
    expect(shape(shown)).toEqual({ Кино: { 'HD Video': {}, Наше: { Драма: {} } }, Музыка: { Шансон: {} } })
  })

  it('do not keep a category from being selected as a whole', () => {
    expect(checkState(find('Кино', shown), new Set([1, 3]))).toBe('true')
    expect(chips(1, 3)).toEqual(['Кино'])
    expect([...toggleNode(find('Кино', shown), new Set())].sort()).toEqual([1, 2, 3])
    expect([...toggleNode(find('Кино', shown), new Set([1, 2, 3]))]).toEqual([])
  })

  it('keep their chips when selected, so they can be removed', () => {
    expect(chips(2)).toEqual(['Ёлки'])
    expect(chips(2, 4, 5)).toEqual(['Архив', 'Ёлки', 'Музыка'])
    for (const node of selectedNodes(full, new Set([2]))) expect([...toggleNode(node, new Set([2]))]).toEqual([])
  })

  it('do not count when everything is selected', () => {
    expect(coversAll(full, new Set([1, 3, 4]))).toBe(true)
    expect(coversAll(full, new Set([2, 3, 4, 5]))).toBe(false) // as many as there are roots and more, but not all
    expect(coversAll(full, new Set([2]))).toBe(false)
  })

  it('join a wholly selected category when they get releases', () => {
    expect([...carrySelection(full, tree, new Set([1, 3]))].sort()).toEqual([1, 2, 3])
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
