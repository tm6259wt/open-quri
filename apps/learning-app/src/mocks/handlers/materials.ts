import { http, HttpResponse, delay, passthrough } from 'msw'
import type { components } from '@quri/contracts/types'

import {
  getCurrentLocale,
  resolveLocalized,
  resolveLocalizedSelection,
  type Localized,
} from './users'
import { isCourseClosed } from '@/lib/course-closure'
// 検証用とモック用で教材の版がずれないよう、同じ原本を使う。
import lruPdf from '../../../../../.claude/skills/web-app-verification/fixtures/lru.pdf?url'

// コース・講義タイトルは実 backend と同じく表示言語で解決し、単一の `title` と、そのタイトルを選んだ翻訳行の `title_locale` を返す
const mockCourseList: Array<{
  slug: string
  titles: Localized
  start_date: string | null
  instructor_question_enabled: boolean
  instructor_question_window_days?: number | null
  // 省略時は理解度チェックを利用する（レスポンスでは false を返す）
  quiz_disabled?: boolean
  // 省略時は終了予定なし（レスポンスでは null を返す）
  closes_at?: string | null
}> = [
  {
    // lecture-05 だけ英訳が無く、講義単位でフォールバックする
    slug: 'llm-2026s',
    titles: {
      ja: 'LLM講座 2026 Spring',
      en: 'LLM Course 2026 Spring',
      ar: 'Quri: مقدمة في النماذج اللغوية',
    },
    start_date: '2026-04-01',
    instructor_question_enabled: false,
  },
  {
    // 英訳が無く、en 設定でも ja を返す
    slug: 'dl-2026s',
    titles: { ja: '深層学習 応用講座 2026 Spring' },
    start_date: '2026-04-15',
    instructor_question_enabled: false,
  },
  {
    // en 主言語で日本語訳が無く、ja 設定でも en を返す
    slug: 'ml-intro',
    titles: { en: 'Intro to Machine Learning 2026' },
    start_date: null,
    instructor_question_enabled: false,
  },
  {
    // 講師質問フロー（Story 6）のデモ用
    slug: 'machine-learning-101',
    titles: { ja: '機械学習入門', en: 'Introduction to Machine Learning' },
    start_date: '2026-06-01',
    instructor_question_enabled: true,
    instructor_question_window_days: 7,
  },
  {
    // 理解度チェックを運用しないコースのデモ用
    slug: 'ai-seminar-2026s',
    titles: { ja: 'AI応用セミナー 2026 Spring', en: 'Applied AI Seminar 2026 Spring' },
    start_date: '2026-05-01',
    instructor_question_enabled: false,
    quiz_disabled: true,
  },
  {
    // 提供終了のデモ用。実 backend と同様に教材一覧は空で返す
    slug: 'nlp-2025f',
    titles: { ja: '自然言語処理 2025 Fall', en: 'Natural Language Processing 2025 Fall' },
    start_date: '2025-10-01',
    instructor_question_enabled: false,
    closes_at: '2026-03-31T23:59:59+09:00',
  },
]

/** 起動時刻からの相対日時を ISO 文字列で返す（負値で過去） */
const daysFromNow = (days: number) => new Date(Date.now() + days * 86400000).toISOString()

const mockLectures: Record<
  string,
  Array<{
    slug: string
    titles: Localized
    scheduled_at: string | null
    instructor_question_excluded?: boolean
    instructor_question_opens_at?: string | null
    instructor_question_closes_at?: string | null
  }>
> = {
  'llm-2026s': [
    {
      slug: 'lecture-01',
      titles: {
        ja: '第1回 大規模言語モデルの基礎',
        en: 'Lecture 1: Fundamentals of Large Language Models',
        ar: '2026: أساسيات النماذج اللغوية',
      },
      scheduled_at: '2026-04-08T10:00:00+09:00',
    },
    {
      slug: 'lecture-02',
      titles: {
        ja: '第2回 Transformer アーキテクチャ',
        en: 'Lecture 2: Transformer Architecture',
        ar: 'https://example.com — هندسة بنية المحول',
      },
      scheduled_at: '2026-04-15T10:00:00+09:00',
    },
    {
      slug: 'lecture-03',
      titles: { ja: '第3回 ファインチューニングと RLHF', en: 'Lecture 3: Fine-tuning and RLHF' },
      scheduled_at: '2026-04-22T10:00:00+09:00',
    },
    {
      slug: 'lecture-04',
      titles: { ja: '第4回 プロンプトエンジニアリング', en: 'Lecture 4: Prompt Engineering' },
      scheduled_at: '2026-05-06T10:00:00+09:00',
    },
    // 英訳なし講義: en 設定でも ja タイトルのままフォールバック表示される。
    { slug: 'lecture-05', titles: { ja: '第5回 RAG と応用' }, scheduled_at: null },
  ],
  'dl-2026s': [
    {
      slug: 'lecture-01',
      titles: { ja: '第1回 CNN の復習' },
      scheduled_at: '2026-04-15T13:00:00+09:00',
    },
    {
      slug: 'lecture-02',
      titles: { ja: '第2回 GAN と生成モデル' },
      scheduled_at: '2026-04-22T13:00:00+09:00',
    },
  ],
  'ml-intro': [
    {
      slug: 'lecture-01',
      titles: { en: 'Lecture 1: What is Machine Learning?' },
      scheduled_at: null,
    },
  ],
  // scheduled_at があっても、コース単位の quiz_disabled が優先されて quiz UI が出ないことを確認する
  'ai-seminar-2026s': [
    {
      slug: 'lecture-01',
      titles: { ja: '第1回 生成AIの活用事例', en: 'Lecture 1: Generative AI in Practice' },
      scheduled_at: '2026-05-08T15:00:00+09:00',
    },
  ],
  'nlp-2025f': [
    {
      slug: 'lecture-01',
      titles: { ja: '第1回 形態素解析', en: 'Lecture 1: Morphological Analysis' },
      scheduled_at: '2025-10-08T10:00:00+09:00',
    },
  ],
  // slug ごとに受付状態を変える。日付経過で状態が変わらないよう、起動時刻からの相対値にする
  'machine-learning-101': [
    {
      slug: 'lecture-01',
      titles: { ja: '第1回 機械学習の基礎', en: 'Lecture 1: Foundations of Machine Learning' },
      // 3 日前 → window 7 日 → closes は 4 日後 → 常に受付中
      scheduled_at: daysFromNow(-3),
      instructor_question_excluded: false,
      instructor_question_opens_at: null,
      instructor_question_closes_at: null,
    },
    {
      slug: 'lecture-guest',
      titles: { ja: '第2回 ゲスト講義（特別回）', en: 'Lecture 2: Guest Lecture (Special)' },
      scheduled_at: daysFromNow(-10),
      // ゲスト回など除外フラグが立っている講義。enabled であっても送信不可。
      instructor_question_excluded: true,
      instructor_question_opens_at: null,
      instructor_question_closes_at: null,
    },
    {
      slug: 'lecture-closed',
      titles: { ja: '第3回 受付終了（過去回）', en: 'Lecture 3: Questions Closed' },
      scheduled_at: '2020-01-01T10:00:00+09:00',
      instructor_question_excluded: false,
      instructor_question_opens_at: null,
      // 明示的に過去日時を設定 → 受付終了（outside_window）
      instructor_question_closes_at: '2020-01-01T00:00:00+09:00',
    },
    {
      slug: 'lecture-future',
      titles: { ja: '第4回 受付前（予定回）', en: 'Lecture 4: Not Yet Open' },
      scheduled_at: daysFromNow(7),
      instructor_question_excluded: false,
      // 講義開始日と同日に設定 → 未来なので開始前（outside_window）
      instructor_question_opens_at: daysFromNow(7),
      instructor_question_closes_at: null,
    },
  ],
}

type MockMaterialDefinition = {
  suffix: string
  title: string
  document_type: components['schemas']['DocumentType']
  file_type?: components['schemas']['FileType']
  external_url?: string | null
  google_drive_file_id?: string | null
  indexing_status?: components['schemas']['IndexingStatus']
}

// 講義ごとの教材定義（タイトルとメタ情報をリアルに）
const lectureMaterials: Record<string, MockMaterialDefinition[]> = {
  'lecture-01': [
    { suffix: 'mat-1', title: '講義スライド', document_type: 'file', file_type: 'pdf' },
    // 一括ダウンロードを確認するため、ダウンロードできる PDF を複数置く
    { suffix: 'mat-pdf-2', title: '事前読解テキスト', document_type: 'file', file_type: 'pdf' },
    { suffix: 'mat-pdf-3', title: 'LRU で何を捨てるか', document_type: 'file', file_type: 'pdf' },
    { suffix: 'mat-pdf-4', title: '演習問題集', document_type: 'file', file_type: 'pdf' },
    {
      suffix: 'mat-2',
      title: 'LLMの歴史 参考記事',
      document_type: 'link',
      external_url: 'https://example.com/llm-history',
    },
    {
      // 非 HTTP(S) URI の LinkDocument は API が external_url: null で返し、クリック不可カードになる
      suffix: 'mat-3',
      title: 'Notion メモ（非対応スキーマ）',
      document_type: 'link',
      external_url: null,
    },
    {
      suffix: 'mat-hidden',
      title: '講義書き起こし（RAG用）',
      document_type: 'file',
      file_type: 'txt',
    },
  ],
  'lecture-02': [
    { suffix: 'mat-1', title: '講義スライド', document_type: 'file', file_type: 'pdf' },
    {
      suffix: 'mat-2',
      title: 'Attention Is All You Need',
      document_type: 'link',
      external_url: 'https://arxiv.org/abs/1706.03762',
    },
    {
      suffix: 'mat-3',
      title: '演習ノートブック',
      document_type: 'file',
      file_type: 'ipynb',
      google_drive_file_id: '1ud1Qqea58a_dstGbiPvdOSFh90n2x0IU',
    },
  ],
  'lecture-03': [
    { suffix: 'mat-1', title: '講義スライド', document_type: 'file', file_type: 'pdf' },
    {
      suffix: 'mat-2',
      title: 'RLHF 解説記事',
      document_type: 'link',
      external_url: 'https://example.com/rlhf',
    },
  ],
  'lecture-04': [
    { suffix: 'mat-1', title: '講義スライド', document_type: 'file', file_type: 'pdf' },
    {
      suffix: 'mat-2',
      title: '演習の集計表',
      document_type: 'file',
      file_type: 'xlsx',
      indexing_status: 'skipped',
    },
    {
      suffix: 'mat-3',
      title: 'レポートのひな形',
      document_type: 'file',
      file_type: 'docx',
      indexing_status: 'skipped',
    },
  ],
  'lecture-05': [
    { suffix: 'mat-1', title: '講義スライド', document_type: 'file', file_type: 'pdf' },
    {
      suffix: 'mat-2',
      title: 'RAG 実装ガイド',
      document_type: 'link',
      external_url: 'https://example.com/rag-guide',
    },
  ],
}

// デフォルト教材（定義がない講義用）
const defaultMaterials = [
  { suffix: 'mat-1', title: 'スライド', document_type: 'file' as const, file_type: 'pdf' as const },
  {
    suffix: 'mat-2',
    title: '参考資料',
    document_type: 'link' as const,
    external_url: 'https://example.com/ref',
  },
]

// 権利保護のため同梱しない。ルート README「動作確認用のサンプル教材」に従い public/ に置く（未配置なら 404）
const SAMPLE_PDF_PORTRAIT = '/sample_portrait.pdf'
const SAMPLE_PDF_LANDSCAPE = '/sample_landscape.pdf'
const SAMPLE_NOTEBOOK = '/sample_notebook.ipynb'
// Excel・Word は画面で開かずダウンロードだけに使うため、中身は形式どおりでなくてよい
const SAMPLE_OFFICE_FILE = 'data:application/octet-stream,sample'
const SAMPLE_PDF_COVER =
  'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" width="400" height="250" viewBox="0 0 400 250"%3E%3Crect width="400" height="250" fill="%23f5f5f4"/%3E%3Crect x="72" y="30" width="256" height="190" rx="4" fill="%23ffffff" stroke="%23d6d3d1"/%3E%3Ctext x="96" y="82" font-family="sans-serif" font-size="22" fill="%231c1917"%3E講義資料%3C/text%3E%3Cpath d="M96 126h208M96 154h168M96 182h192" stroke="%23a8a29e" stroke-width="8"/%3E%3C/svg%3E'

const LANDSCAPE_TITLES = ['講義スライド', '環境構築ガイド', 'スライド']

function getSampleFileUrl(title: string, fileType: MockMaterialDefinition['file_type']): string {
  if (fileType === 'ipynb') return SAMPLE_NOTEBOOK
  if (fileType === 'xlsx' || fileType === 'docx') return SAMPLE_OFFICE_FILE
  return LANDSCAPE_TITLES.some((t) => title.includes(t))
    ? SAMPLE_PDF_LANDSCAPE
    : SAMPLE_PDF_PORTRAIT
}

// ここに載せた教材だけ英語版を持ち、改訂日時も分けて、選ばれた版の値を表示することを確認する
const englishTitles: Record<string, string> = {
  'llm-2026s-lecture-01-mat-1': 'Lecture slides',
  'llm-2026s-course-mat-1': 'Course syllabus',
}
const JAPANESE_REVISED_AT = '2026-03-01T10:00:00+09:00'
const ENGLISH_REVISED_AT = '2026-04-01T10:00:00+09:00'
const COURSE_PRIMARY_LOCALE = 'ja'

type MockDocument = { id: string; locale: string; title: string; revised_at: string }

function documentsOf(materialId: string, japaneseTitle: string): MockDocument[] {
  const documents: MockDocument[] = [
    {
      id: `${materialId}-ja`,
      locale: 'ja',
      title: japaneseTitle,
      revised_at: JAPANESE_REVISED_AT,
    },
  ]
  const english = englishTitles[materialId]
  if (english) {
    documents.push({
      id: `${materialId}-en`,
      locale: 'en',
      title: english,
      revised_at: ENGLISH_REVISED_AT,
    })
  }
  return documents
}

/** 実 backend と同じく、設定言語 → 英語 → コース主言語 → 残りの言語コード昇順で選ぶ */
function resolveDocument(documents: MockDocument[]): MockDocument {
  for (const locale of [getCurrentLocale(), 'en', COURSE_PRIMARY_LOCALE]) {
    const document = documents.find((d) => d.locale === locale)
    if (document) return document
  }
  return [...documents].sort((a, b) => a.locale.localeCompare(b.locale))[0]!
}

/** 教材の通常閲覧・一覧の応答へ、選ばれたドキュメントの値（title / revised_at / document）を載せる */
function withSelectedDocument<T extends { id: string; title: string; indexing_status: string }>(
  material: T
) {
  const document = resolveDocument(documentsOf(material.id, material.title))
  return {
    ...material,
    // 旧フィールドは選ばれたドキュメントと同値（契約の互換方針）
    title: document.title,
    revised_at: document.revised_at,
    document: {
      id: document.id,
      locale: document.locale,
      title: document.title,
      indexing_status: material.indexing_status,
      revised_at: document.revised_at,
    },
  }
}

// 講義の教材とコース直属の教材で同じになる項目
function materialFieldsFromDefinition(def: MockMaterialDefinition) {
  return {
    title: def.title,
    document_type: def.document_type,
    file_type: def.file_type ?? null,
    google_drive_file_id: def.google_drive_file_id ?? null,
    passage_help_enabled: def.suffix === 'mat-pdf-3',
    content_url:
      def.suffix === 'mat-pdf-3'
        ? lruPdf
        : def.document_type === 'file'
          ? getSampleFileUrl(def.title, def.file_type)
          : null,
    thumbnail_url: def.file_type === 'pdf' ? SAMPLE_PDF_COVER : null,
    external_url: def.document_type === 'link' ? (def.external_url ?? null) : null,
    indexing_status: def.indexing_status ?? ('indexed' as const),
    revised_at: '2026-03-01T10:00:00+09:00',
  }
}

function getMaterialsForLecture(courseSlug: string, lectureSlug: string, lectureTitle: string) {
  const course = mockCourseList.find((c) => c.slug === courseSlug)
  const courseTitle = course ? resolveLocalized(course.titles) : null
  const defs = lectureMaterials[lectureSlug] ?? defaultMaterials
  return defs.map((def, index) => ({
    id: `${courseSlug}-${lectureSlug}-${def.suffix}`,
    ...materialFieldsFromDefinition(def),
    course_slug: courseSlug,
    course_title: courseTitle,
    lecture_slug: lectureSlug,
    lecture_title: lectureTitle,
    visible: def.suffix !== 'mat-hidden',
    downloadable: def.suffix !== 'mat-hidden',
    revision_date_display_enabled: false,
    display_order: index,
  }))
}

// コース直属の教材（講義に紐づかない、シラバス等）
const courseMaterials: Record<string, MockMaterialDefinition[]> = {
  'llm-2026s': [
    { suffix: 'course-mat-1', title: 'コースシラバス', document_type: 'file', file_type: 'pdf' },
    {
      suffix: 'course-mat-2',
      title: '参考文献リスト',
      document_type: 'link',
      external_url: 'https://example.com/references',
      indexing_status: 'skipped',
    },
    {
      suffix: 'course-mat-3',
      title: '環境構築ガイド',
      document_type: 'file',
      file_type: 'pdf',
    },
    {
      suffix: 'course-mat-4',
      title: '共通演習ノートブック',
      document_type: 'file',
      file_type: 'ipynb',
      google_drive_file_id: '1ud1Qqea58a_dstGbiPvdOSFh90n2x0IU',
    },
  ],
  'dl-2026s': [
    { suffix: 'course-mat-1', title: 'コースシラバス', document_type: 'file', file_type: 'pdf' },
  ],
}

function getCourseMaterials(courseSlug: string) {
  const course = mockCourseList.find((c) => c.slug === courseSlug)
  const courseTitle = course ? resolveLocalized(course.titles) : null
  const defs = courseMaterials[courseSlug] ?? []
  return defs.map((def, index) => ({
    id: `${courseSlug}-${def.suffix}`,
    ...materialFieldsFromDefinition(def),
    course_slug: courseSlug,
    course_title: courseTitle,
    lecture_slug: null,
    lecture_title: null,
    visible: true,
    downloadable: true,
    revision_date_display_enabled: false,
    display_order: index,
  }))
}

// 全教材をフラットに生成（material detail 用）
function getAllMaterials() {
  const materials: Array<ReturnType<typeof getMaterialsForLecture>[number]> = []
  for (const [courseSlug, lectures] of Object.entries(mockLectures)) {
    materials.push(...(getCourseMaterials(courseSlug) as unknown as typeof materials))
    for (const lecture of lectures) {
      materials.push(
        ...getMaterialsForLecture(courseSlug, lecture.slug, resolveLocalized(lecture.titles))
      )
    }
  }
  return materials
}

function toMaterialListItem<
  T extends { id: string; title: string; indexing_status: string; content_url: string | null },
>(material: T) {
  const { content_url, ...listItem } = withSelectedDocument(material)
  void content_url
  return listItem
}

export type MaterialDocumentInfo = { isPdf: boolean; documentIds: string[] }

/** メモのモックが、教材が存在するか、ドキュメントがその教材のものか、PDF かを調べるために使う */
export function findMaterialDocumentInfo(materialId: string): MaterialDocumentInfo | null {
  const material = getAllMaterials().find((m) => m.id === materialId)
  if (!material) return null
  return {
    isPdf: material.file_type === 'pdf',
    documentIds: documentsOf(material.id, material.title).map((d) => d.id),
  }
}

export const materialsHandlers = [
  // 静的ファイル（PDF・ノートブック）はViteにパススルー
  http.get('/*.pdf', () => passthrough()),
  http.get('/*.ipynb', () => passthrough()),

  // 受講中コース一覧（講義付き）
  http.get('/v1/users/me/courses', async () => {
    await delay(200)
    const courses = mockCourseList.map((c) => {
      const course = resolveLocalizedSelection(c.titles)
      return {
        slug: c.slug,
        title: course.text,
        ...(course.locale ? { title_locale: course.locale } : {}),
        start_date: c.start_date,
        closes_at: c.closes_at ?? null,
        lectures: (mockLectures[c.slug] ?? []).map((l) => {
          const lecture = resolveLocalizedSelection(l.titles)
          return {
            slug: l.slug,
            title: lecture.text,
            ...(lecture.locale ? { title_locale: lecture.locale } : {}),
            scheduled_at: l.scheduled_at,
          }
        }),
      }
    })
    return HttpResponse.json(courses)
  }),

  // コース直属の教材一覧（講義に紐づかない資料: シラバス等）
  http.get('/v1/courses/:courseSlug/materials', async ({ params, request }) => {
    const { courseSlug } = params as { courseSlug: string }
    await delay(200)
    const url = new URL(request.url)
    const visibleParam = url.searchParams.get('visible')
    let materials = getCourseMaterials(courseSlug)
    if (visibleParam === 'true') {
      materials = materials.filter((m) => m.visible === true)
    } else if (visibleParam === 'false') {
      materials = materials.filter((m) => m.visible === false)
    }
    return HttpResponse.json(materials.map(toMaterialListItem))
  }),

  // Material detail
  http.get('/v1/materials/:materialId', async ({ params }) => {
    const { materialId } = params as { materialId: string }
    await delay(200)

    const material = getAllMaterials().find((m) => m.id === materialId)
    if (!material) {
      return HttpResponse.json({ detail: 'Material not found' }, { status: 404 })
    }
    return HttpResponse.json(withSelectedDocument(material))
  }),

  // 言語を解決せず指定された版だけを返し、存在しない ID は別の版に置き換えず 404 にする
  http.get('/v1/documents/:documentId', async ({ params }) => {
    const { documentId } = params as { documentId: string }
    await delay(200)

    // document の ID は単独で一意。親の教材は応答の material_id から辿る
    const found = getAllMaterials()
      .map((m) => ({
        material: m,
        document: documentsOf(m.id, m.title).find((d) => d.id === documentId),
      }))
      .find((entry) => entry.document)
    if (!found?.document) {
      // 削除済み・アクセス範囲外・教材ごと削除済みを区別しない
      return HttpResponse.json(
        { detail: 'Material document not found', error_code: 'document_not_found' },
        { status: 404 }
      )
    }
    const { material, document } = found
    return HttpResponse.json({
      id: document.id,
      material_id: material.id,
      locale: document.locale,
      title: document.title,
      document_type: material.document_type,
      indexing_status: material.indexing_status,
      revised_at: document.revised_at,
      downloadable: material.downloadable,
      file_type: material.file_type,
      google_drive_file_id: material.google_drive_file_id,
      content_url: material.content_url,
      content_url_expires_in: null,
    })
  }),

  // Lecture materials list (must come before lecture detail to avoid :lectureSlug matching "slug/materials")
  http.get(
    '/v1/courses/:courseSlug/lectures/:lectureSlug/materials',
    async ({ params, request }) => {
      const { courseSlug, lectureSlug } = params as { courseSlug: string; lectureSlug: string }
      await delay(200)

      const lectures = mockLectures[courseSlug]
      const lecture = lectures?.find((l) => l.slug === lectureSlug)
      if (!lecture) {
        return HttpResponse.json({ detail: 'Lecture not found' }, { status: 404 })
      }
      const url = new URL(request.url)
      const visibleParam = url.searchParams.get('visible')
      const closesAt = mockCourseList.find((c) => c.slug === courseSlug)?.closes_at
      let materials = isCourseClosed(closesAt, new Date())
        ? []
        : getMaterialsForLecture(courseSlug, lectureSlug, resolveLocalized(lecture.titles))
      if (visibleParam === 'true') {
        materials = materials.filter((m) => m.visible === true)
      } else if (visibleParam === 'false') {
        materials = materials.filter((m) => m.visible === false)
      }
      return HttpResponse.json(materials.map(toMaterialListItem))
    }
  ),

  // Lecture detail
  http.get('/v1/courses/:courseSlug/lectures/:lectureSlug', async ({ params }) => {
    const { courseSlug, lectureSlug } = params as { courseSlug: string; lectureSlug: string }
    await delay(200)

    const lectures = mockLectures[courseSlug]
    const lecture = lectures?.find((l) => l.slug === lectureSlug)
    if (!lecture) {
      return HttpResponse.json({ detail: 'Lecture not found' }, { status: 404 })
    }
    const title = resolveLocalizedSelection(lecture.titles)
    return HttpResponse.json({
      slug: lecture.slug,
      title: title.text,
      ...(title.locale ? { title_locale: title.locale } : {}),
      scheduled_at: lecture.scheduled_at,
      topics: [],
      is_quiz_available: lecture.scheduled_at != null,
      instructor_question_excluded: lecture.instructor_question_excluded ?? false,
      instructor_question_opens_at: lecture.instructor_question_opens_at ?? null,
      instructor_question_closes_at: lecture.instructor_question_closes_at ?? null,
    })
  }),

  // Lectures list
  http.get('/v1/courses/:courseSlug/lectures', async ({ params }) => {
    const { courseSlug } = params as { courseSlug: string }
    await delay(200)

    const lectures = mockLectures[courseSlug] ?? []
    return HttpResponse.json(
      lectures.map((l) => {
        const title = resolveLocalizedSelection(l.titles)
        return {
          slug: l.slug,
          title: title.text,
          ...(title.locale ? { title_locale: title.locale } : {}),
          scheduled_at: l.scheduled_at,
        }
      })
    )
  }),

  // Course detail (OpenAPI-compliant CourseDetail)
  http.get('/v1/courses/:courseSlug', async ({ params }) => {
    const { courseSlug } = params as { courseSlug: string }
    await delay(200)

    const course = mockCourseList.find((c) => c.slug === courseSlug)
    if (course) {
      const title = resolveLocalizedSelection(course.titles)
      return HttpResponse.json({
        slug: course.slug,
        title: title.text,
        ...(title.locale ? { title_locale: title.locale } : {}),
        start_date: course.start_date,
        closes_at: course.closes_at ?? null,
        instructor_question_enabled: course.instructor_question_enabled,
        quiz_disabled: course.quiz_disabled ?? false,
        instructor_question_window_days: course.instructor_question_window_days ?? null,
      })
    }

    return HttpResponse.json({ detail: 'Course not found' }, { status: 404 })
  }),
]
