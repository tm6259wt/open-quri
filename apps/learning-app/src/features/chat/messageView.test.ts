import { describe, it, expect } from 'vitest'
import { serverMessageToStore } from './lib/server-mappers'
import { isSameFocus, toChatMessageItemFromStore, toChatMessageItemFromServer } from './messageView'
import type { ChatMessage as StoreChatMessage, MessageFocus } from './stores/chatStore'

const baseStoreMessage: StoreChatMessage = {
  id: 'm1',
  role: 'assistant',
  content: '回答',
  timestamp: 1000,
}

describe('toChatMessageItemFromStore', () => {
  it('feedback が未設定のストアメッセージを null に正規化する', () => {
    expect(toChatMessageItemFromStore(baseStoreMessage)).toEqual({
      id: 'm1',
      role: 'assistant',
      content: '回答',
      feedback: null,
    })
  })

  it('feedback が設定されていればそのまま渡す', () => {
    expect(toChatMessageItemFromStore({ ...baseStoreMessage, feedback: 'good' }).feedback).toBe(
      'good'
    )
  })

  it('sequence メタデータを表示用モデルへ渡す', () => {
    expect(
      toChatMessageItemFromStore({
        ...baseStoreMessage,
        sequenceId: 'seq-2',
        parentSequenceId: 'seq-1',
        siblingIndex: 1,
        siblingCount: 2,
        siblingSequenceIds: ['seq-1a', 'seq-2'],
      })
    ).toMatchObject({
      sequenceId: 'seq-2',
      parentSequenceId: 'seq-1',
      siblingIndex: 1,
      siblingCount: 2,
      siblingSequenceIds: ['seq-1a', 'seq-2'],
    })
  })

  it('引用元は表示に使うフィールドだけに落とす（sourceType / mediaType は渡さず、ドキュメントは指定ありのときだけ引き継ぐ）', () => {
    const base = {
      sourceType: 'material' as const,
      mediaType: 'application/pdf',
      title: '資料',
      excerpt: '抜粋',
      materialId: 'mat-1',
      documentType: 'file' as const,
      externalUrl: null,
      pageNumber: 3,
    }
    const item = toChatMessageItemFromStore({
      ...baseStoreMessage,
      citations: [base, { ...base, documentId: 'doc-en', documentLocale: 'en' }],
    })

    const { sourceType, mediaType, ...shown } = base
    void sourceType
    void mediaType
    expect(item.citations).toEqual([
      // ドキュメントを返さない旧サーバーの引用は documentId を持たない（通常閲覧にフォールバックする）
      shown,
      { ...shown, documentId: 'doc-en', documentLocale: 'en' },
    ])
  })

  it('引用元が空配列なら citations キー自体を作らない', () => {
    const item = toChatMessageItemFromStore({ ...baseStoreMessage, citations: [] })
    expect('citations' in item).toBe(false)
  })

  it('トレースステップがあれば渡し、空なら traceSteps キー自体を作らない', () => {
    const withSteps = toChatMessageItemFromStore({
      ...baseStoreMessage,
      traceSteps: [{ type: 'thought', content: '考え中' }],
    })
    expect(withSteps.traceSteps).toEqual([{ type: 'thought', content: '考え中' }])

    expect(
      'traceSteps' in toChatMessageItemFromStore({ ...baseStoreMessage, traceSteps: [] })
    ).toBe(false)
  })
})

describe('toChatMessageItemFromServer', () => {
  it('snake_case のサーバーメッセージを表示用に変換する', () => {
    const item = toChatMessageItemFromServer({
      id: 'm2',
      role: 'assistant',
      content: 'サーバー回答',
      sent_at: '2026-08-07T00:00:00Z',
      feedback: 'bad',
      citations: [
        {
          source_type: 'material',
          media_type: 'application/pdf',
          title: '資料',
          excerpt: '抜粋',
          material_id: 'mat-2',
          document_type: 'link',
          external_url: 'https://example.com',
          page_number: 1,
        },
      ],
      trace_steps: [{ type: 'thought', content: '考え中' }],
    })

    expect(item).toEqual({
      id: 'm2',
      role: 'assistant',
      content: 'サーバー回答',
      feedback: 'bad',
      citations: [
        {
          title: '資料',
          excerpt: '抜粋',
          materialId: 'mat-2',
          documentType: 'link',
          externalUrl: 'https://example.com',
          pageNumber: 1,
        },
      ],
      traceSteps: [{ type: 'thought', content: '考え中' }],
    })
  })

  it('引用元のドキュメントを表示用モデルへ引き継ぎ、固定先を特定できない引用は null のまま渡す', () => {
    const base = {
      source_type: 'material',
      media_type: 'application/pdf',
      title: '資料',
      excerpt: '抜粋',
      material_id: 'mat-2',
      document_type: 'file',
    } as const
    const item = toChatMessageItemFromServer({
      id: 'm2',
      role: 'assistant',
      content: '回答',
      sent_at: '2026-08-07T00:00:00Z',
      feedback: null,
      citations: [
        {
          ...base,
          document_id: 'doc-en',
          document_locale: 'en',
          page_number: 2,
        },
        { ...base, document_id: null, document_locale: null },
      ],
      trace_steps: [],
    })

    expect(item.citations).toMatchObject([
      { documentId: 'doc-en', documentLocale: 'en', pageNumber: 2 },
      { documentId: null, documentLocale: null },
    ])
  })

  it('引用元・トレースステップが空ならキー自体を作らない', () => {
    const item = toChatMessageItemFromServer({
      id: 'm3',
      role: 'user',
      content: '質問',
      sent_at: '2026-08-07T00:00:00Z',
      feedback: null,
      citations: [],
      trace_steps: [],
    })

    expect(item).toEqual({ id: 'm3', role: 'user', content: '質問', feedback: null })
  })

  it('snake_case の sequence メタデータを表示用モデルへ変換する', () => {
    expect(
      toChatMessageItemFromServer({
        id: 'm4',
        role: 'user',
        content: '編集後の質問',
        sent_at: '2026-08-07T00:00:00Z',
        feedback: null,
        citations: [],
        trace_steps: [],
        sequence_id: 'seq-2',
        parent_sequence_id: 'seq-1',
        sibling_index: 1,
        sibling_count: 2,
        sibling_ids: ['seq-1a', 'seq-2'],
      })
    ).toMatchObject({
      sequenceId: 'seq-2',
      parentSequenceId: 'seq-1',
      siblingIndex: 1,
      siblingCount: 2,
      siblingSequenceIds: ['seq-1a', 'seq-2'],
    })
  })
})

it('会話を開いた直後もストアに復元した後も説明に問いが付く', () => {
  const message = {
    id: 'a',
    role: 'assistant' as const,
    content: '説明',
    feedback: null,
    citations: [],
    references: [],
    sent_at: '2026-08-07T00:00:00Z',
    passage_question: { text: '何が残る？' },
  }
  expect(toChatMessageItemFromServer(message).passageQuestion).toBe('何が残る？')
  expect(toChatMessageItemFromStore(serverMessageToStore(message)).passageQuestion).toBe(
    '何が残る？'
  )
})

describe('isSameFocus', () => {
  const place = { material_id: 'lru', page_number: 2 }
  const box = { left: 0.1, top: 0.6, width: 0.4, height: 0.2 }
  const region: MessageFocus = { type: 'material_region', ...place, box }

  it('ページ全体は同じ教材の同じページ全体だけと一致する', () => {
    const page: MessageFocus = { type: 'material_page', ...place }
    expect(isSameFocus(page, { ...page })).toBe(true)
    expect(isSameFocus(page, region)).toBe(false)
    expect(isSameFocus(page, { ...page, page_number: 3 })).toBe(false)
    expect(isSameFocus(page, { ...page, material_id: 'other' })).toBe(false)
  })

  it.each<[string, MessageFocus | undefined, boolean]>([
    ['同じ範囲', { ...region, box: { ...box } }, true],
    ['左端だけ違う範囲', { ...region, box: { ...box, left: 0.2 } }, false],
    ['高さだけ違う範囲', { ...region, box: { ...box, height: 0.3 } }, false],
    ['別のページの同じ範囲', { ...region, page_number: 3 }, false],
    ['同じページの文', { type: 'material_passage', ...place, text: 'C' }, false],
    ['選択なし', undefined, false],
  ])('囲んだ所と%sを見分ける', (_, other, same) => {
    expect(isSameFocus(region, other)).toBe(same)
    expect(isSameFocus(other, region)).toBe(same)
  })
})
