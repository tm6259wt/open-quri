import { describe, it, expect } from 'vitest'
import locales from '@quri/contracts/locales'

import { buildDictionaries, dictionaries, hasUiDictionary, UI_LOCALES } from './dictionaries'

const jaDict = dictionaries.get('ja') ?? {}
const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort()

// 辞書の追加は locales/<code>.json を置き、マスタの has_ui_dictionary を true にするだけで済む
describe('辞書ファイルと言語マスタの整合', () => {
  it('辞書ファイルの言語はすべて言語マスタに存在する', () => {
    const masterCodes = locales.map((e) => e.code)
    for (const code of dictionaries.keys()) {
      expect(masterCodes, `${code}.json の言語がマスタ locales.json にありません`).toContain(code)
    }
  })

  it.each(locales)('$code は has_ui_dictionary と辞書ファイルの有無が一致する', (entry) => {
    expect(
      hasUiDictionary(entry.code),
      entry.has_ui_dictionary
        ? `${entry.code}: has_ui_dictionary=true だが src/i18n/locales/${entry.code}.json が無い。辞書を追加するかマスタを false にする`
        : `${entry.code}: src/i18n/locales/${entry.code}.json があるが has_ui_dictionary=false。マスタを true にする`
    ).toBe(entry.has_ui_dictionary)
  })

  it('UI_LOCALES は言語マスタ順で辞書のある言語だけを持つ', () => {
    expect(UI_LOCALES).toEqual(locales.filter((e) => e.has_ui_dictionary).map((e) => e.code))
  })
})

describe('辞書の中身', () => {
  it('en は ja とまったく同じキー集合を持つ', () => {
    const en = dictionaries.get('en') ?? {}
    expect(Object.keys(en).sort()).toEqual(Object.keys(jaDict).sort())
  })

  it('ar は ja とまったく同じキー集合を持つ', () => {
    const ar = dictionaries.get('ar') ?? {}
    expect(Object.keys(ar).sort()).toEqual(Object.keys(jaDict).sort())
  })

  it.each([...dictionaries.keys()])('%s は ja に無いキーを持たない', (code) => {
    const extra = Object.keys(dictionaries.get(code) ?? {}).filter((k) => !(k in jaDict))
    expect(extra).toEqual([])
  })

  it.each([...dictionaries.keys()])('%s の {name} プレースホルダは ja と一致する', (code) => {
    const mismatched = Object.entries(dictionaries.get(code) ?? {}).filter(
      ([key, value]) =>
        JSON.stringify(placeholders(value)) !== JSON.stringify(placeholders(jaDict[key] ?? ''))
    )
    expect(mismatched.map(([key]) => key)).toEqual([])
  })

  it.each([...dictionaries.keys()])('%s の値はすべて空でない文字列である', (code) => {
    const empty = Object.entries(dictionaries.get(code) ?? {}).filter(([, v]) => v.trim() === '')
    expect(empty.map(([key]) => key)).toEqual([])
  })
})

describe('buildDictionaries (偽の辞書で挙動を検証)', () => {
  const fake = buildDictionaries({
    './locales/ja.json': { home_greeting: '日本語の挨拶', changelog_title: '日本語のみ' },
    './locales/en.json': { home_greeting: 'English greeting', changelog_title: 'only en' },
    './locales/fr.json': { home_greeting: 'Salutation française' },
    './locales/ar.json': { home_greeting: 'مرحبًا' },
  })

  it('辞書がある言語はそのまま、無い言語は en に倒す', () => {
    expect(fake.toUiLocale('fr')).toBe('fr')
    expect(fake.toUiLocale('de')).toBe('en')
  })

  it('ar の辞書を登録した場合、UI locale と翻訳解決に同じ登録簿を使う', () => {
    expect(fake.toUiLocale('ar')).toBe('ar')
    expect(fake.resolveMessage('ar', 'home_greeting')).toBe('مرحبًا')
    expect(fake.toUiLocale('zz')).toBe('en')
  })

  it('一部のキーだけの辞書は、持っているキーはその言語、無いキーは en で解決する', () => {
    expect(fake.resolveMessage('fr', 'home_greeting')).toBe('Salutation française')
    expect(fake.resolveMessage('fr', 'changelog_title')).toBe('only en')
  })

  it('UI_LOCALES 相当はマスタ順に並び、辞書のある言語だけを含む', () => {
    expect(fake.uiLocales).toEqual(['ja', 'en', 'fr', 'ar'])
  })

  it('文字列以外を含む辞書は拒否する', () => {
    expect(() => buildDictionaries({ './locales/ja.json': { a: 1 } })).toThrow()
  })
})

it.each(UI_LOCALES)('%s で教材の問いの表示と操作を翻訳している', (locale) => {
  for (const key of ['writing', 'title', 'skip', 'skipped', 'reopen', 'placeholder'] as const) {
    expect(dictionaries.get(locale)?.[`material_example_${key}`]).toBeTruthy()
  }
})
