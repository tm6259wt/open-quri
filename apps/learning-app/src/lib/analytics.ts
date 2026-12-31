declare global {
  interface Window {
    dataLayer?: unknown[]
    gtag?: Gtag
  }
}

type Gtag = (...args: unknown[]) => void

export const GA_SCRIPT_ID = 'ga-script-loader'

export interface AnalyticsConfig {
  measurementId: string | undefined
  enabled: boolean
}

export function loadAnalyticsConfig(): AnalyticsConfig {
  return {
    measurementId: import.meta.env.VITE_GA_MEASUREMENT_ID,
    enabled: import.meta.env.PROD,
  }
}

export function initAnalytics(config: AnalyticsConfig = loadAnalyticsConfig()): void {
  if (!config.enabled || !config.measurementId) return
  if (document.getElementById(GA_SCRIPT_ID)) return

  const script = document.createElement('script')
  script.id = GA_SCRIPT_ID
  script.async = true
  script.src = `https://www.googletagmanager.com/gtag/js?id=${config.measurementId}`
  document.head.appendChild(script)

  window.dataLayer = window.dataLayer ?? []
  const gtag: Gtag = function () {
    // eslint-disable-next-line prefer-rest-params -- gtag.js は dataLayer の entry が Arguments のときだけ command として処理する
    window.dataLayer?.push(arguments)
  }
  window.gtag = gtag

  gtag('js', new Date())
  // 初回 page_view が user_id の判明前に匿名で送られないよう、自動送信を止めて sendInitialPageView() で送る
  gtag('config', config.measurementId, { send_page_view: false })
}

/** 2 回目以降の遷移は Enhanced Measurement が送るため初回だけ呼ぶ。user_id を付けるには先に `setAnalyticsUserId()` を呼ぶ。 */
export function sendInitialPageView(): void {
  if (!import.meta.env.PROD) return
  if (!import.meta.env.VITE_GA_MEASUREMENT_ID) return
  if (typeof window.gtag !== 'function') return

  window.gtag('event', 'page_view', {
    page_location: window.location.href,
    page_path: window.location.pathname + window.location.search,
  })
}

/** `auth0_sub` などの個人を特定できる値は渡さず、`users.external_id` だけを渡す。 */
export function setAnalyticsUserId(userId: string): void {
  if (!import.meta.env.PROD) return
  if (!import.meta.env.VITE_GA_MEASUREMENT_ID) return
  if (typeof window.gtag !== 'function') return

  window.gtag('set', { user_id: userId })
}

/** ログアウト時に GA4 の `user_id` をクリアする。ガード条件は {@link setAnalyticsUserId} と同じ。 */
export function clearAnalyticsUserId(): void {
  if (!import.meta.env.PROD) return
  if (!import.meta.env.VITE_GA_MEASUREMENT_ID) return
  if (typeof window.gtag !== 'function') return

  window.gtag('set', { user_id: null })
}

/** 論理画面名（URL 構造に依存しない） */
export type ScreenName =
  | 'login'
  | 'home'
  | 'course_detail'
  | 'lecture_detail'
  | 'material_detail'
  | 'chat_thread'
  | 'quiz_start'
  | 'quiz_answering'
  | 'quiz_result'

/** 教材種別（OpenAPI 契約のドメイン語彙に従う） */
type DocumentType = 'file' | 'link'

/** チャット送信のスコープ種別 */
type ScopeType = 'none' | 'course' | 'lecture' | 'material'

/** chat_message_send で許容される screen_name (spec 上 5 値固定) */
type ChatScreenName = Extract<
  ScreenName,
  'home' | 'chat_thread' | 'course_detail' | 'lecture_detail' | 'material_detail'
>

/** イベントパラメータ定義 */
interface MaterialViewParams {
  screen_name: ScreenName
  material_id: string
  material_title: string
  course_slug: string
  lecture_slug?: string
  document_type: DocumentType
}

interface MaterialLinkOpenParams {
  screen_name: ScreenName
  material_id: string
  material_title: string
  course_slug: string
  lecture_slug?: string
  document_type: 'link'
}

interface MaterialDownloadParams {
  screen_name: ScreenName
  material_id: string
  material_title: string
  course_slug?: string
  lecture_slug?: string
}

interface ChatMessageSendParamsNew {
  screen_name: ChatScreenName
  thread_kind: 'new'
  thread_correlation_id: string
  scope_type: ScopeType
  course_slug?: string
  lecture_slug?: string
  attached_material_count: number
  /** 質問の対象の種類だけを記録し、文や位置、画像は送らない。 */
  has_passage?: boolean
  has_region?: boolean
  has_page?: boolean
  has_page_in_view?: boolean
  message_length: number
}

interface ChatMessageSendParamsExisting {
  screen_name: ChatScreenName
  thread_kind: 'existing'
  thread_id: string
  scope_type: ScopeType
  course_slug?: string
  lecture_slug?: string
  attached_material_count: number
  /** 質問の対象の種類だけを記録し、文や位置、画像は送らない。 */
  has_passage?: boolean
  has_region?: boolean
  has_page?: boolean
  has_page_in_view?: boolean
  message_length: number
}

type ChatMessageSendParams = ChatMessageSendParamsNew | ChatMessageSendParamsExisting

interface ChatMessageEditSubmitParams {
  screen_name: 'chat_thread'
  thread_id: string
  message_id: string
  sequence_id: string
  message_length: number
  attached_material_count: number
}

interface QuizStartParams {
  screen_name: 'quiz_start'
  quiz_session_correlation_id: string
  course_slug: string
  lecture_slug: string
}

interface QuizAnswerParams {
  screen_name: 'quiz_answering'
  quiz_session_correlation_id: string
  course_slug: string
  lecture_slug: string
  question_id: string
  question_index: number
  question_elapsed_ms: number
  answer_status: 'answered' | 'skipped'
  selected_choice?: 'yes' | 'no'
}

interface QuizSubmitParams {
  screen_name: 'quiz_answering'
  quiz_session_correlation_id: string
  course_slug: string
  lecture_slug: string
  question_count: number
  answered_count: number
}

interface NoteCreateParams {
  screen_name: 'material_detail'
  material_id: string
  course_slug: string
  material_type: 'pdf' | 'notebook'
  has_page: boolean
}

interface NotePageJumpParams {
  screen_name: 'material_detail'
  material_id: string
  course_slug: string
  page_number: number
}

/** 送信可能なイベント名とパラメータの対応 */
type EventMap = {
  material_view: MaterialViewParams
  material_link_open: MaterialLinkOpenParams
  material_download: MaterialDownloadParams
  passage_question_shown: { material_id: string; course_slug: string }
  passage_question_skipped: { material_id: string; course_slug: string }
  chat_message_send: ChatMessageSendParams
  chat_message_edit_submit: ChatMessageEditSubmitParams
  quiz_start: QuizStartParams
  quiz_answer: QuizAnswerParams
  quiz_submit: QuizSubmitParams
  note_create: NoteCreateParams
  note_page_jump: NotePageJumpParams
}

type EventName = keyof EventMap

/** 各画面は `window.gtag` を直接呼ばずこれを使う。チャット本文・教材本文・外部 URL・問題文・氏名などは params に含めない。 */
export function trackEvent<K extends EventName>(eventName: K, params: EventMap[K]): void {
  if (!import.meta.env.PROD) return
  if (!import.meta.env.VITE_GA_MEASUREMENT_ID) return
  if (typeof window.gtag !== 'function') return

  const commonParams = {
    app_name: 'learning-app',
    event_version: 1,
    page_location: window.location.href,
    page_path: window.location.pathname + window.location.search,
  }

  window.gtag('event', eventName, { ...commonParams, ...params })
}
