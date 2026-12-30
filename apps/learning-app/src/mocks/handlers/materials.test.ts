import { describe, it, expect, beforeAll, afterEach, afterAll } from 'vitest'
import { setupServer } from 'msw/node'
import { materialsHandlers } from './materials'
import { setCurrentLocale, resetUserSettingsState } from './users'

const server = setupServer(...materialsHandlers)

describe('Materials API Handler', () => {
  beforeAll(() => server.listen())
  afterEach(() => {
    server.resetHandlers()
    resetUserSettingsState()
  })
  afterAll(() => server.close())

  it('受講中コース一覧を講義付きで返す', async () => {
    const response = await fetch('/v1/users/me/courses')
    const data = await response.json()

    expect(response.status).toBe(200)
    expect(Array.isArray(data)).toBe(true)
    expect(data[0]).toHaveProperty('slug', 'llm-2026s')
    expect(data[0]).toHaveProperty('title', 'LLM講座 2026 Spring')
    expect(data[0]).toHaveProperty('title_locale', 'ja')
    expect(data[0]).toHaveProperty('lectures')
    expect(Array.isArray(data[0].lectures)).toBe(true)
    expect(data[0].lectures.length).toBe(5)
  })

  it('コース詳細をCourseDetail形式で返す', async () => {
    const response = await fetch('/v1/courses/llm-2026s')
    const data = await response.json()

    expect(response.status).toBe(200)
    expect(data).toHaveProperty('slug', 'llm-2026s')
    expect(data).toHaveProperty('title', 'LLM講座 2026 Spring')
    expect(data).toHaveProperty('title_locale', 'ja')
    expect(data).toHaveProperty('start_date', '2026-04-01')
    expect(data).toHaveProperty('quiz_disabled', false)
  })

  it('提供終了デモ用コースは過去の closes_at を返し、コース・講義の教材は空で返す', async () => {
    const list = await (await fetch('/v1/users/me/courses')).json()
    const detail = await (await fetch('/v1/courses/nlp-2025f')).json()
    const materials = await (await fetch('/v1/courses/nlp-2025f/materials?visible=true')).json()
    const lectureMaterials = await (
      await fetch('/v1/courses/nlp-2025f/lectures/lecture-01/materials?visible=true')
    ).json()

    const closes = list.find((c: { slug: string }) => c.slug === 'nlp-2025f').closes_at
    expect(new Date(closes).getTime()).toBeLessThan(Date.now())
    expect(detail.closes_at).toBe(closes)
    expect(materials).toEqual([])
    expect(lectureMaterials).toEqual([])
  })

  it('継続中コースの closes_at は null を返す', async () => {
    const list = await (await fetch('/v1/users/me/courses')).json()
    const detail = await (await fetch('/v1/courses/llm-2026s')).json()

    expect(list.find((c: { slug: string }) => c.slug === 'llm-2026s').closes_at).toBeNull()
    expect(detail.closes_at).toBeNull()
  })

  it('理解度チェック無効デモ用コースは quiz_disabled: true を返す', async () => {
    const response = await fetch('/v1/courses/ai-seminar-2026s')
    const data = await response.json()

    expect(response.status).toBe(200)
    expect(data).toHaveProperty('quiz_disabled', true)
  })

  it('存在しないコースに404を返す', async () => {
    const response = await fetch('/v1/courses/invalid-course')
    const data = await response.json()

    expect(response.status).toBe(404)
    expect(data).toHaveProperty('detail', 'Course not found')
  })

  it('講義一覧をLectureListItem形式で返す', async () => {
    const response = await fetch('/v1/courses/llm-2026s/lectures')
    const data = await response.json()

    expect(response.status).toBe(200)
    expect(Array.isArray(data)).toBe(true)
    expect(data.length).toBe(5)
    expect(data[0]).toHaveProperty('slug', 'lecture-01')
    expect(data[0]).toHaveProperty('title', '第1回 大規模言語モデルの基礎')
    expect(data[0]).toHaveProperty('title_locale', 'ja')
    expect(data[0]).toHaveProperty('scheduled_at')
  })

  it('講義詳細をLectureDetail形式で返す', async () => {
    const response = await fetch('/v1/courses/llm-2026s/lectures/lecture-01')
    const data = await response.json()

    expect(response.status).toBe(200)
    expect(data).toHaveProperty('slug', 'lecture-01')
    expect(data).toHaveProperty('title', '第1回 大規模言語モデルの基礎')
    expect(data).toHaveProperty('title_locale', 'ja')
    expect(data).toHaveProperty('scheduled_at')
    expect(data).toHaveProperty('topics')
    expect(Array.isArray(data.topics)).toBe(true)
    expect(data).toHaveProperty('is_quiz_available', true)
  })

  it('教材一覧はPDF表紙URLを返し、詳細用content_urlを含めない', async () => {
    const response = await fetch('/v1/courses/llm-2026s/materials')
    const data = (await response.json()) as Array<Record<string, unknown>>

    expect(data[0]?.thumbnail_url).toMatch(/^data:image\/svg\+xml/)
    expect(data[0]).not.toHaveProperty('content_url')
    expect(data.find((material) => material.file_type === 'ipynb')?.thumbnail_url).toBeNull()
  })

  it('存在しない講義に404を返す', async () => {
    const response = await fetch('/v1/courses/llm-2026s/lectures/non-existent')
    const data = await response.json()

    expect(response.status).toBe(404)
    expect(data).toHaveProperty('detail', 'Lecture not found')
  })

  it.each([
    {
      lectureSlug: 'lecture-01',
      expectedFiles: [
        ['mat-1', '/sample_landscape.pdf'],
        ['mat-pdf-2', '/sample_portrait.pdf'],
        ['mat-pdf-3', expect.stringMatching(/lru\.pdf/)],
        ['mat-pdf-4', '/sample_portrait.pdf'],
      ],
    },
    {
      lectureSlug: 'lecture-02',
      expectedFiles: [
        ['mat-1', '/sample_landscape.pdf'],
        ['mat-3', '/sample_notebook.ipynb'],
      ],
    },
  ])(
    '$lectureSlug の可視ファイル教材は詳細でサンプルURLを返す',
    async ({ lectureSlug, expectedFiles }) => {
      const response = await fetch(
        `/v1/courses/llm-2026s/lectures/${lectureSlug}/materials?visible=true`
      )
      const data = (await response.json()) as Array<{
        id: string
        document_type: string
        downloadable: boolean
      }>
      const files = data.filter((material) => material.document_type === 'file')

      expect(response.status).toBe(200)
      expect(files.map((material) => material.id)).toEqual(
        expectedFiles.map(([suffix]) => `llm-2026s-${lectureSlug}-${suffix}`)
      )
      expect(files.every((material) => material.downloadable)).toBe(true)
      expect(files.every((material) => !('content_url' in material))).toBe(true)

      const urls = await Promise.all(
        files.map(async (material) => {
          const detailResponse = await fetch(`/v1/materials/${material.id}`)
          expect(detailResponse.status).toBe(200)
          return ((await detailResponse.json()) as { content_url: string }).content_url
        })
      )
      expect(urls).toEqual(expectedFiles.map(([, url]) => url))
    }
  )

  describe('locale 連動 (currentLocale)', () => {
    it('locale=en で英訳ありコースの title が英語になる', async () => {
      setCurrentLocale('en')
      const response = await fetch('/v1/courses/llm-2026s')
      const data = await response.json()

      expect(data.title).toBe('LLM Course 2026 Spring')
    })

    it('locale=en で英訳なしコースは主言語 (ja) タイトルにフォールバックする', async () => {
      setCurrentLocale('en')
      const response = await fetch('/v1/courses/dl-2026s')
      const data = await response.json()

      expect(data.title).toBe('深層学習 応用講座 2026 Spring')
    })

    it('locale=ja で en 主言語コースは en タイトルにフォールバックする', async () => {
      resetUserSettingsState() // ja
      const response = await fetch('/v1/courses/ml-intro')
      const data = await response.json()

      expect(data.title).toBe('Intro to Machine Learning 2026')
      expect(data.title_locale).toBe('en')
    })

    it('Arabic UI では英語 fallback を en、Arabic content を ar として返す', async () => {
      setCurrentLocale('ar')
      const fallback = await (await fetch('/v1/courses/ml-intro')).json()
      const course = await (await fetch('/v1/courses/llm-2026s')).json()
      const lecture = await (await fetch('/v1/courses/llm-2026s/lectures/lecture-01')).json()

      expect(fallback.title).toBe('Intro to Machine Learning 2026')
      expect(fallback.title_locale).toBe('en')
      expect(course.title).toBe('Quri: مقدمة في النماذج اللغوية')
      expect(course.title_locale).toBe('ar')
      expect(lecture.title).toBe('2026: أساسيات النماذج اللغوية')
      expect(lecture.title_locale).toBe('ar')
    })

    it('locale=en で講義一覧の title が英語 / 英訳なし講義は ja フォールバックで返る', async () => {
      setCurrentLocale('en')
      const response = await fetch('/v1/courses/llm-2026s/lectures')
      const data = (await response.json()) as Array<{ slug: string; title: string }>

      const lec01 = data.find((l) => l.slug === 'lecture-01')
      const lec05 = data.find((l) => l.slug === 'lecture-05')
      expect(lec01?.title).toBe('Lecture 1: Fundamentals of Large Language Models')
      // lecture-05 は英訳なし → ja タイトルのままフォールバック
      expect(lec05?.title).toBe('第5回 RAG と応用')
    })

    it('受講中コース一覧 (ネスト講義含む) も locale 連動する', async () => {
      setCurrentLocale('en')
      const response = await fetch('/v1/users/me/courses')
      const data = (await response.json()) as Array<{
        slug: string
        title: string
        lectures: Array<{ slug: string; title: string }>
      }>

      const llm = data.find((c) => c.slug === 'llm-2026s')
      expect(llm?.title).toBe('LLM Course 2026 Spring')
      expect(llm?.lectures.find((l) => l.slug === 'lecture-02')?.title).toBe(
        'Lecture 2: Transformer Architecture'
      )
    })

    it('MaterialListItem の course_title / lecture_title は locale 連動する', async () => {
      setCurrentLocale('en')
      const response = await fetch('/v1/courses/llm-2026s/lectures/lecture-01/materials')
      const data = (await response.json()) as Array<{
        title: string
        course_title: string
        lecture_title: string
      }>

      expect(data[0].course_title).toBe('LLM Course 2026 Spring')
      expect(data[0].lecture_title).toBe('Lecture 1: Fundamentals of Large Language Models')
    })

    it('教材の一覧と詳細は改訂日時の表示設定を既定の false で返す', async () => {
      const paths = [
        '/v1/courses/llm-2026s/materials',
        '/v1/courses/llm-2026s/lectures/lecture-01/materials',
      ]
      for (const path of paths) {
        const response = await fetch(path)
        const data = (await response.json()) as Array<{ revision_date_display_enabled?: boolean }>

        expect(data.length).toBeGreaterThan(0)
        for (const item of data) {
          expect(item.revision_date_display_enabled).toBe(false)
        }
      }

      const detail = (await (await fetch('/v1/materials/llm-2026s-lecture-01-mat-1')).json()) as {
        revision_date_display_enabled?: boolean
      }
      expect(detail.revision_date_display_enabled).toBe(false)
    })
  })

  describe('教材のドキュメント', () => {
    const MATERIAL_ID = 'llm-2026s-lecture-01-mat-1'
    type Material = {
      title: string
      revised_at: string
      document: { id: string; locale: string; title: string; revised_at: string }
    }

    it('設定言語の版があれば、一覧は 1 教材 1 件でその版のタイトル・改訂日時を返す', async () => {
      setCurrentLocale('en')
      const response = await fetch('/v1/courses/llm-2026s/lectures/lecture-01/materials')
      const data = (await response.json()) as Material[]

      expect(data.filter((m) => m.document.id.startsWith(MATERIAL_ID))).toHaveLength(1)
      const slides = data[0]!
      expect(slides.title).toBe('Lecture slides')
      expect(slides.document).toMatchObject({ id: `${MATERIAL_ID}-en`, locale: 'en' })
      // 旧フィールドは選ばれた版と同値
      expect(slides.revised_at).toBe(slides.document.revised_at)
    })

    it('設定言語の版がなければ、英語 → コース主言語の順に解決する', async () => {
      // 英語版を持たない教材（ja のみ）: en 設定は ja（コース主言語）へ
      setCurrentLocale('en')
      const response = await fetch('/v1/courses/llm-2026s/lectures/lecture-01/materials')
      const data = (await response.json()) as Material[]
      const japaneseOnly = data.find((m) => m.title === '事前読解テキスト')!

      expect(japaneseOnly.document.locale).toBe('ja')
    })

    it('教材詳細も選ばれたドキュメントを返し、設定言語の変更に追従する', async () => {
      const japanese = (await (await fetch(`/v1/materials/${MATERIAL_ID}`)).json()) as Material
      setCurrentLocale('en')
      const english = (await (await fetch(`/v1/materials/${MATERIAL_ID}`)).json()) as Material

      expect(japanese.document.locale).toBe('ja')
      expect(english.document.locale).toBe('en')
      expect(english.document.revised_at).not.toBe(japanese.document.revised_at)
    })

    it('特定のドキュメントは設定言語に関わらずその版だけを返す', async () => {
      setCurrentLocale('ja')
      const response = await fetch(`/v1/documents/${MATERIAL_ID}-en`)
      const data = await response.json()

      expect(response.status).toBe(200)
      expect(data).toMatchObject({
        id: `${MATERIAL_ID}-en`,
        material_id: MATERIAL_ID,
        locale: 'en',
        title: 'Lecture slides',
      })
    })

    it('存在しないドキュメントは別の版へ置き換えず 404 document_not_found を返す', async () => {
      const response = await fetch(`/v1/documents/${MATERIAL_ID}-deleted`)
      const data = await response.json()

      expect(response.status).toBe(404)
      expect(data).toMatchObject({ error_code: 'document_not_found' })
    })
  })
})
