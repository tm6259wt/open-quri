import { describe, it, expect, beforeAll, afterEach, afterAll, vi } from 'vitest'
import { setupServer } from 'msw/node'
import type { components } from '@quri/contracts/types'
import { annotationsHandlers, resetAnnotationsState } from './annotations'
import { materialsHandlers } from './materials'

type Annotation = components['schemas']['Annotation']

const PDF_MATERIAL = 'llm-2026s-lecture-01-mat-1'
const OTHER_PDF_MATERIAL = 'llm-2026s-lecture-01-mat-pdf-2'
const NOTEBOOK_MATERIAL = 'llm-2026s-lecture-02-mat-3'
const MISSING_MATERIAL = 'no-such-material'
const PDF_DOCUMENT = `${PDF_MATERIAL}-ja`
const OTHER_PDF_DOCUMENT = `${OTHER_PDF_MATERIAL}-ja`
const NOTEBOOK_DOCUMENT = `${NOTEBOOK_MATERIAL}-ja`

const ID_1 = '7c9e6679-7425-40de-944b-e07fc1f90ae7'
const ID_2 = '7c9e6679-7425-40de-944b-e07fc1f90ae8'
const ID_3 = '7c9e6679-7425-40de-944b-e07fc1f90ae9'

const server = setupServer(...annotationsHandlers, ...materialsHandlers)

function send(method: string, path: string, body?: unknown) {
  return fetch(path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

function create(materialId: string, body: Record<string, unknown>) {
  return send('POST', `/v1/materials/${materialId}/notes`, body)
}

function note(id: string, body = 'メモ', extra: Record<string, unknown> = {}) {
  return { id, body, ...extra }
}

function pageOf(documentId: string, pageNumber: unknown, extra: Record<string, unknown> = {}) {
  return { page: { document_id: documentId, page_number: pageNumber, ...extra } }
}

async function list(materialId: string): Promise<Annotation[]> {
  return (await fetch(`/v1/materials/${materialId}/annotations`)).json()
}

describe('Annotations API Handler', () => {
  beforeAll(() => server.listen())
  afterEach(() => {
    server.resetHandlers()
    resetAnnotationsState()
    vi.useRealTimers()
  })
  afterAll(() => server.close())

  describe('作成', () => {
    it('ページ参照なしで作成すると 201 で page が null になる', async () => {
      const response = await create(NOTEBOOK_MATERIAL, note(ID_1, '本文'))
      const data = (await response.json()) as Annotation

      expect(response.status).toBe(201)
      expect(data).toMatchObject({ id: ID_1, kind: 'note', body: '本文', page: null })
      expect(new Date(data.created_at).toISOString()).toBe(data.created_at)
    })

    it('ページ参照付きで作成すると page に document_id と page_number が入る', async () => {
      const response = await create(PDF_MATERIAL, note(ID_1, '本文', pageOf(PDF_DOCUMENT, 3)))
      const data = (await response.json()) as Annotation

      expect(response.status).toBe(201)
      expect(data.page).toEqual({ document_id: PDF_DOCUMENT, page_number: 3 })
    })

    it('存在しない教材は 404', async () => {
      const response = await create(MISSING_MATERIAL, note(ID_1))

      expect(response.status).toBe(404)
      expect(await response.json()).toHaveProperty('detail')
    })

    it('同じ教材の同じ id の再送は 200 で既存の本文を返し、件数は増えない', async () => {
      await create(PDF_MATERIAL, note(ID_1, '最初の本文'))
      const response = await create(PDF_MATERIAL, note(ID_1, '別の本文'))
      const data = (await response.json()) as Annotation

      expect(response.status).toBe(200)
      expect(data.body).toBe('最初の本文')
      expect(await list(PDF_MATERIAL)).toHaveLength(1)
    })

    it('別の教材で使われている id は 409 annotation_id_conflict', async () => {
      await create(PDF_MATERIAL, note(ID_1))
      const response = await create(NOTEBOOK_MATERIAL, note(ID_1))
      const data = await response.json()

      expect(response.status).toBe(409)
      expect(data).toMatchObject({ error_code: 'annotation_id_conflict' })
      expect(typeof data.detail).toBe('string')
      expect(await list(NOTEBOOK_MATERIAL)).toEqual([])
    })
  })

  describe('作成の検証 (422)', () => {
    it.each([
      ['id が UUID でない', note('not-a-uuid')],
      ['kind を含む', { id: ID_1, kind: 'note', body: 'x' }],
      ['body が欠けている', { id: ID_1 }],
      ['body が文字列でない', { id: ID_1, body: 1 }],
      ['未知の項目を含む', note(ID_1, 'x', { color: 'red' })],
      ['page.document_id が教材のドキュメントとして存在しない', note(ID_1, 'x', pageOf('bad', 1))],
      ['page_number が 0', note(ID_1, 'x', pageOf(PDF_DOCUMENT, 0))],
      ['page_number が 100001', note(ID_1, 'x', pageOf(PDF_DOCUMENT, 100001))],
      ['page_number が整数でない', note(ID_1, 'x', pageOf(PDF_DOCUMENT, 1.5))],
      ['page に未知の項目がある', note(ID_1, 'x', pageOf(PDF_DOCUMENT, 1, { extra: 1 }))],
      ['page が null', note(ID_1, 'x', { page: null })],
    ])('%s', async (_name, body) => {
      const response = await create(PDF_MATERIAL, body)

      expect(response.status).toBe(422)
      expect(await list(PDF_MATERIAL)).toEqual([])
    })

    it('JSON でない本文は 422', async () => {
      const response = await fetch(`/v1/materials/${PDF_MATERIAL}/notes`, {
        method: 'POST',
        body: 'not json',
      })

      expect(response.status).toBe(422)
    })

    it.each([
      ['空文字', ''],
      ['半角空白', '   '],
      ['全角空白', '\u3000\u3000'],
      ['改行とタブ', '\n\t\r\n'],
      ['U+00A0 と U+FEFF', '\u00a0\ufeff'],
      ['U+2028 と U+2029', '\u2028\u2029'],
      ['U+2000 から U+200A', '\u2000\u2005\u200a'],
      ['U+0000 が途中', 'a\u0000b'],
      ['U+0000 が先頭', '\u0000a'],
      ['U+0000 が末尾', 'a\u0000'],
      ['U+0000 だけ', '\u0000'],
    ])('空白だけの本文と U+0000 を含む本文（%s）は 422', async (_name, body) => {
      const response = await create(PDF_MATERIAL, note(ID_1, body))

      expect(response.status).toBe(422)
    })

    it.each([
      ['U+0085', '\u0085'],
      ['U+200B', '\u200b'],
    ])('trim が取り除かない文字（%s）だけの本文は通る', async (_name, body) => {
      const response = await create(PDF_MATERIAL, note(ID_1, body))

      expect(response.status).toBe(201)
    })

    it('前後に空白を含む本文は削らずに保存する', async () => {
      const response = await create(PDF_MATERIAL, note(ID_1, '  本文\n'))

      expect(((await response.json()) as Annotation).body).toBe('  本文\n')
    })

    it('10000 コードポイント（UTF-16 で 2 単位の絵文字）は通り、10001 は 422', async () => {
      const ok = '😀'.repeat(10000)

      expect(ok).toHaveLength(20000)
      expect((await create(PDF_MATERIAL, note(ID_1, ok))).status).toBe(201)
      expect((await create(PDF_MATERIAL, note(ID_2, ok + 'a'))).status).toBe(422)
    })

    it('page_number が 100000 なら通る', async () => {
      const response = await create(PDF_MATERIAL, note(ID_1, 'x', pageOf(PDF_DOCUMENT, 100000)))

      expect(response.status).toBe(201)
    })

    it('別の教材のドキュメントを page に付けると 422', async () => {
      const response = await create(PDF_MATERIAL, note(ID_1, 'x', pageOf(OTHER_PDF_DOCUMENT, 1)))

      expect(response.status).toBe(422)
    })

    it('PDF でないドキュメントを page に付けると 422', async () => {
      const response = await create(
        NOTEBOOK_MATERIAL,
        note(ID_1, 'x', pageOf(NOTEBOOK_DOCUMENT, 1))
      )

      expect(response.status).toBe(422)
    })
  })

  describe('一覧', () => {
    it('初期状態は空配列', async () => {
      const response = await fetch(`/v1/materials/${PDF_MATERIAL}/annotations`)

      expect(response.status).toBe(200)
      expect(await response.json()).toEqual([])
    })

    it('作成日時の新しい順に並び、同時刻は id の順になる', async () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date('2026-11-18T10:00:00.000Z'))
      await create(PDF_MATERIAL, note(ID_1))
      vi.setSystemTime(new Date('2026-11-18T10:05:00.000Z'))
      await create(PDF_MATERIAL, note(ID_3))
      await create(PDF_MATERIAL, note(ID_2))

      const data = await list(PDF_MATERIAL)

      expect(data.map((a) => a.id)).toEqual([ID_2, ID_3, ID_1])
    })

    it('教材ごとに分かれて返る', async () => {
      await create(PDF_MATERIAL, note(ID_1))
      await create(NOTEBOOK_MATERIAL, note(ID_2))

      expect((await list(PDF_MATERIAL)).map((a) => a.id)).toEqual([ID_1])
      expect((await list(NOTEBOOK_MATERIAL)).map((a) => a.id)).toEqual([ID_2])
    })

    it('存在しない教材は 404', async () => {
      const response = await fetch(`/v1/materials/${MISSING_MATERIAL}/annotations`)

      expect(response.status).toBe(404)
    })
  })

  describe('更新', () => {
    it('204 で本文だけ置き換え、created_at・page・kind は変えない', async () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date('2026-11-18T10:00:00.000Z'))
      const created = (await (
        await create(PDF_MATERIAL, note(ID_1, '旧', pageOf(PDF_DOCUMENT, 2)))
      ).json()) as Annotation
      vi.setSystemTime(new Date('2026-11-18T10:10:00.000Z'))

      const response = await send('PATCH', `/v1/notes/${ID_1}`, { body: '新' })
      const [updated] = await list(PDF_MATERIAL)

      expect(response.status).toBe(204)
      expect(updated.body).toBe('新')
      expect(updated.created_at).toBe(created.created_at)
      expect(updated.page).toEqual({ document_id: PDF_DOCUMENT, page_number: 2 })
      expect(updated.kind).toBe('note')
    })

    it('存在しない付箋は 404', async () => {
      const response = await send('PATCH', `/v1/notes/${ID_1}`, { body: '新' })

      expect(response.status).toBe(404)
    })

    it('note_id が UUID でなければ 422', async () => {
      const response = await send('PATCH', '/v1/notes/not-a-uuid', { body: '新' })

      expect(response.status).toBe(422)
    })

    it.each([
      ['page を含む', { body: '新', ...pageOf(PDF_DOCUMENT, 1) }],
      ['kind を含む', { body: '新', kind: 'note' }],
      ['body が欠けている', {}],
      ['body が空白だけ', { body: '\u3000\n' }],
      ['body が U+0000 を含む', { body: 'a\u0000b' }],
      ['body が 10001 コードポイント', { body: 'a'.repeat(10001) }],
    ])('%s と 422 で、本文は変わらない', async (_name, body) => {
      await create(PDF_MATERIAL, note(ID_1, '旧'))

      const response = await send('PATCH', `/v1/notes/${ID_1}`, body)
      const [current] = await list(PDF_MATERIAL)

      expect(response.status).toBe(422)
      expect(current.body).toBe('旧')
    })
  })

  describe('削除', () => {
    it('204 のあと一覧から消え、再削除は 404', async () => {
      await create(PDF_MATERIAL, note(ID_1))

      const deleted = await send('DELETE', `/v1/notes/${ID_1}`)

      expect(deleted.status).toBe(204)
      expect((await send('DELETE', `/v1/notes/${ID_1}`)).status).toBe(404)
      expect(await list(PDF_MATERIAL)).toEqual([])
    })

    it('存在しない付箋は 404', async () => {
      expect((await send('DELETE', `/v1/notes/${ID_1}`)).status).toBe(404)
    })

    it('note_id が UUID でなければ 422', async () => {
      expect((await send('DELETE', '/v1/notes/not-a-uuid')).status).toBe(422)
    })
  })

  it('resetAnnotationsState で状態が空に戻る', async () => {
    await create(PDF_MATERIAL, note(ID_1))

    resetAnnotationsState()

    expect(await list(PDF_MATERIAL)).toEqual([])
  })
})
