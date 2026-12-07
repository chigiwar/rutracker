import { describe, expect, it } from 'vitest'
import { createI18n, messages, systemLanguage } from '../src/renderer/i18n.ts'

const placeholders = (message: unknown) =>
  [...new Set(JSON.stringify(message).match(/\{\w+\}/g) ?? [])].sort()

describe('messages', () => {
  it('has the same keys in both languages', () => {
    expect(Object.keys(messages.ru).sort()).toEqual(Object.keys(messages.en).sort())
  })

  it('has text and the same placeholders in both languages', () => {
    for (const key of Object.keys(messages.en) as (keyof typeof messages.en)[]) {
      expect(placeholders(messages.ru[key]), key).toEqual(placeholders(messages.en[key]))
      for (const lang of ['ru', 'en'] as const) {
        const message = messages[lang][key]
        for (const text of typeof message === 'string' ? [message] : Object.values(message)) expect(text, key).not.toBe('')
      }
    }
  })

  it('has every plural form the language needs', () => {
    for (const lang of ['ru', 'en'] as const) {
      const forms = new Intl.PluralRules(lang).resolvedOptions().pluralCategories.sort()
      for (const [key, message] of Object.entries(messages[lang])) {
        if (typeof message !== 'string') expect(Object.keys(message).sort(), key).toEqual(forms)
      }
    }
  })
})

describe('createI18n', () => {
  const ru = createI18n('ru')
  const en = createI18n('en')
  const plain = (s: string) => s.replace(/\s/g, ' ')

  it('picks plural forms', () => {
    expect([1, 2, 5, 11, 21, 104].map((n) => ru.t('releases', { count: n }))).toEqual([
      '1 раздача', '2 раздачи', '5 раздач', '11 раздач', '21 раздача', '104 раздачи'
    ])
    expect([1, 2].map((n) => en.t('releases', { count: n }))).toEqual(['1 release', '2 releases'])
  })

  it('formats numbers and sizes for the chosen language', () => {
    expect(plain(ru.t('releases', { count: 2872683 }))).toBe('2 872 683 раздачи')
    expect(en.t('releases', { count: 2872683 })).toBe('2,872,683 releases')
    expect(plain(ru.size(5.1 * 1024 ** 3))).toBe('5,1 ГБ')
    expect(plain(en.size(5.1 * 1024 ** 3))).toBe('5.1 GB')
    expect(plain(ru.size(164 * 1024 ** 2))).toBe('164 МБ')
    expect(plain(en.size(0))).toBe('0 B')
    expect(plain(en.size(1024 ** 2 - 1))).toBe('1 MB')
  })

  it('formats dates for the chosen language', () => {
    expect(ru.date(Date.UTC(2026, 10, 28, 12) / 1000)).toBe('28.11.2026')
    expect(en.date(Date.UTC(2026, 10, 28, 12) / 1000)).toBe('Nov 28, 2026')
    expect(plain(ru.day('2026-11-28'))).toBe('28 ноября 2026')
    expect(en.day('2026-11-28')).toBe('November 28, 2026')
  })

  it.each([9e12, -9e12, 1e300, Infinity, NaN])('does not throw on the number %d from a dump', (n) => {
    for (const i18n of [ru, en]) {
      expect(i18n.date(n)).toBe('—')
      expect(i18n.longDate(n)).toBe('—')
      expect(typeof i18n.size(n)).toBe('string')
      expect(i18n.t('releases', { count: n })).toBeTruthy()
    }
    expect(en.day('9999-99-99')).toBe('9999-99-99')
  })

  it('puts text in as it is', () => {
    expect(en.t('removeCategory', { name: '$& {count}' })).toContain('$& {count}')
  })
})

it('takes the first supported system language', () => {
  expect(systemLanguage(['el-CY', 'ru-RU', 'en'])).toBe('ru')
  expect(systemLanguage(['en-GB', 'ru'])).toBe('en')
  expect(systemLanguage(['de'])).toBe('en')
})
