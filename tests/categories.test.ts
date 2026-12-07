import { describe, expect, it } from 'vitest'
import { buildTree } from '../src/core/categories'

describe('buildTree', () => {
  it('splits on the first two separators only', () => {
    const [sport] = buildTree([{ id: 1, name: 'Спорт - 🏒 Хоккей - СССР - Канада', count: 5 }])
    expect(sport).toEqual({
      key: 'Спорт', name: 'Спорт', forumIds: [1], filledIds: [1], count: 5,
      children: [{
        key: 'Спорт - 🏒 Хоккей', name: '🏒 Хоккей', forumIds: [1], filledIds: [1], count: 5,
        children: [{ key: 'Спорт - 🏒 Хоккей - СССР - Канада', name: 'СССР - Канада', forumIds: [1], filledIds: [1], count: 5, children: [] }]
      }]
    })
  })
  it.each([[[0, 1, 2]], [[2, 1, 0]]])('a forum that is also a parent keeps its own releases (order %j)', (order) => {
    const forums = [
      { id: 10, name: 'Игры - Windows', count: 3 },
      { id: 11, name: 'Игры - Windows - Квесты', count: 4 },
      { id: 12, name: 'Игры - Linux', count: 1 }
    ]
    const [games] = buildTree(order.map((i) => forums[i]))
    expect(games.count).toBe(8)
    expect([...games.forumIds].sort()).toEqual([10, 11, 12])
    const windows = games.children.find((n) => n.name === 'Windows')!
    expect(windows.count).toBe(7)
    expect([...windows.forumIds].sort()).toEqual([10, 11])
    expect(windows.children).toMatchObject([{ name: 'Квесты', forumIds: [11], count: 4 }])
  })
  it('keeps a name without separators and merges forums with the same name', () => {
    expect(buildTree([{ id: 1, name: 'Разное', count: 1 }, { id: 2, name: 'Разное', count: 2 }])).toEqual([
      { key: 'Разное', name: 'Разное', forumIds: [1, 2], filledIds: [1, 2], count: 3, children: [] }
    ])
  })
  it('gives equal names under different parents different keys', () => {
    const tree = buildTree([{ id: 1, name: 'А - Архив', count: 1 }, { id: 2, name: 'Б - Архив', count: 1 }])
    expect(tree.map((n) => n.children[0].key)).toEqual(['А - Архив', 'Б - Архив'])
  })
  it('sorts every level in Russian order', () => {
    const names = ['Жук', 'Ёлка', 'Ель', 'арбуз', 'Яма', 'Банан']
    const expected = ['арбуз', 'Банан', 'Ёлка', 'Ель', 'Жук', 'Яма']
    expect(buildTree(names.map((name, id) => ({ id, name, count: 1 }))).map((n) => n.name)).toEqual(expected)
    const [top] = buildTree(names.map((name, id) => ({ id, name: `Верх - ${name}`, count: 1 })))
    expect(top.children.map((n) => n.name)).toEqual(expected)
  })
})
