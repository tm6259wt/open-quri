import { Suspense, useState } from 'react'
import { ErrorBoundary } from 'react-error-boundary'
import { useParams } from 'react-router-dom'
import ErrorCard from '@/components/ErrorCard'
import ErrorFallback from '@/components/ErrorFallback'
import { PassageAskButton, PassageChip } from '@/components/material/passage-ask-button'
import { MaterialScreen } from '@/components/screen/material/material-screen'
import { Button } from '@/components/ui/button'
import { AnnotationsPanel, useMaterialNotes } from '@/features/annotations'
import { useTranslation } from '@/i18n/messages'
import { trackEvent } from '@/lib/analytics'
import { useApi } from '@/lib/api-context'
import { selectedMaterialDocument } from '@/lib/material-document'
import { useFireOnce } from '@/lib/useFireOnce'
import { useIsDesktop } from '@/lib/useMediaQuery'
import { useLayoutStore } from '@/stores/layoutStore'
import { MaterialChat, type MaterialChatControls } from './material/MaterialChat'
import { MaterialLeaveConfirmation } from './material/MaterialLeaveConfirmation'
import { MaterialViewer, type MaterialViewerContent } from './material/MaterialViewer'
import type { usePassage } from './material/usePassage'

type MaterialWorkspaceProps = {
  materialId: string
  analyticsContext: {
    screen_name: 'material_detail'
    material_id: string
    course_slug: string
  }
  viewer: MaterialViewerContent
  passage: ReturnType<typeof usePassage>
  chat: MaterialChatControls
}

function MaterialWorkspace({
  materialId,
  analyticsContext,
  viewer,
  chat,
  passage,
}: Readonly<MaterialWorkspaceProps>) {
  const t = useTranslation()
  const { focus, marked } = passage
  const returnTo = viewer.currentPage && viewer.currentPage !== marked?.pageNumber ? marked : null
  const { chatOpen, toggleChat } = useLayoutStore()
  const isDesktop = useIsDesktop()
  const [notesOpened, setNotesOpened] = useState(false)
  const { annotationViewer, getCurrentPage, goToPage } = viewer
  const goToPassagePage: typeof goToPage = (page, passage) => {
    if (!goToPage(page, passage)) return false
    viewer.onPassagePageChange(page)
    return true
  }
  const notes = useMaterialNotes({
    materialId,
    viewer: notesOpened ? annotationViewer : null,
    getCurrentPage,
    onNoteCreated: (note) => {
      if (!annotationViewer) return
      trackEvent('note_create', {
        ...analyticsContext,
        material_type: annotationViewer.kind,
        has_page: note.page != null,
      })
    },
  })

  // パネルを閉じると欄が消え、blur が発生しない。そのため、欄を離れたときの処理をここで行う
  const handleToggleSidePanel = () => {
    if (chatOpen) notes.leaveAll()
    toggleChat()
  }

  const handlePageJump = (pageNumber: number) => {
    if (!goToPage(pageNumber)) return
    trackEvent('note_page_jump', {
      ...analyticsContext,
      page_number: pageNumber,
    })
    // 1024px 未満ではパネルが教材に重なるため、パネルを閉じて移動先のページを表示する
    if (!isDesktop) handleToggleSidePanel()
  }

  return (
    <MaterialLeaveConfirmation prepareToLeave={notes.prepareToLeave} allowLeave={notes.allowLeave}>
      {(onClose, closePendingMessage) => (
        <MaterialScreen
          {...chat}
          selectedPassage={focus}
          inputPrefix={
            focus && (
              <PassageChip page={focus.page_number} text={focus.text} onRemove={passage.clear} />
            )
          }
          placeholder={focus && !passage.asked ? t('material_passage_placeholder') : undefined}
          emptyMessage={focus && !passage.asked ? t('material_passage_question') : undefined}
          passageNavigation={
            viewer.passagePages === null
              ? undefined
              : {
                  materialId,
                  count: viewer.passagePages,
                  jump: (origin, page) => {
                    const text = origin.type === 'material_passage' ? origin : undefined
                    const place =
                      text && page === text.page_number ? passage.placeOf(text) : undefined
                    if (!goToPassagePage(page, place)) return
                    if (text) passage.visit(text)
                    if (!isDesktop && chatOpen) handleToggleSidePanel()
                  },
                }
          }
          onClose={onClose}
          closePendingMessage={closePendingMessage}
          headerActions={viewer.headerActions}
          headerStandaloneActions={viewer.headerStandaloneActions}
          chatPanelOpen={chatOpen}
          onToggleChatPanel={handleToggleSidePanel}
          onAnnotationsTabOpen={annotationViewer ? () => setNotesOpened(true) : undefined}
          annotationsPanel={
            notes.panel && <AnnotationsPanel {...notes.panel} onPageJump={handlePageJump} />
          }
        >
          <div className="relative h-full">
            {viewer.content(
              viewer.passagePages === null
                ? {}
                : {
                    markedPassage: marked,
                    renderPassageAction: ({ pageNumber, text, occurrence }) => (
                      <PassageAskButton
                        text={text}
                        onAsk={() => {
                          window.getSelection()?.removeAllRanges()
                          viewer.onPassagePageChange(pageNumber)
                          passage.select(
                            {
                              type: 'material_passage',
                              material_id: materialId,
                              page_number: pageNumber,
                              text,
                            },
                            occurrence
                          )
                          if (!chatOpen) handleToggleSidePanel()
                        }}
                      />
                    ),
                  }
            )}
            {returnTo && (
              <div className="absolute inset-x-0 bottom-4 z-10 mx-auto w-fit rounded-full shadow-md">
                <Button
                  className="tap-target-y"
                  onClick={() => goToPassagePage(returnTo.pageNumber, returnTo)}
                >
                  {t('material_passage_return', {
                    page: t('material_note_page', { page: returnTo.pageNumber }),
                  })}
                </Button>
              </div>
            )}
          </div>
        </MaterialScreen>
      )}
    </MaterialLeaveConfirmation>
  )
}

function MaterialContent({ courseSlug, materialId }: { courseSlug: string; materialId: string }) {
  const t = useTranslation()
  const $api = useApi()
  const { data: material } = $api.useSuspenseQuery(
    'get',
    '/v1/materials/{material_id}',
    { params: { path: { material_id: materialId } } },
    { staleTime: 3 * 60 * 1000 }
  )
  const selected = selectedMaterialDocument(material)
  // 同じ MaterialPage が別の教材で再利用されても教材ごとに 1 回送るため、resetKey に material.id を渡す
  const resolvedCourseSlug = material?.course_slug ?? courseSlug
  const canTrackView =
    !!material && material.visible !== false && !!material.content_url && !!resolvedCourseSlug
  useFireOnce(
    canTrackView,
    () => {
      if (!material || !resolvedCourseSlug) return
      trackEvent('material_view', {
        screen_name: 'material_detail',
        material_id: material.id,
        material_title: selected.title,
        course_slug: resolvedCourseSlug,
        ...(material.lecture_slug ? { lecture_slug: material.lecture_slug } : {}),
        document_type: 'file',
      })
    },
    material?.id
  )

  // API は非公開教材にも 200 を返すため、画面で 404 相当を出す。
  if (material.visible === false) {
    return <ErrorCard message={t('material_not_found_message')} />
  }

  return (
    <MaterialViewer
      material={material}
      selected={selected}
      materialId={materialId}
      resolvedCourseSlug={resolvedCourseSlug}
    >
      {(viewer) => (
        <MaterialChat
          passageHelpEnabled={material.passage_help_enabled === true}
          materialId={materialId}
          courseSlug={courseSlug}
          lectureSlug={material.lecture_slug}
          materialTitle={selected.title}
        >
          {(chat, passage) => (
            <MaterialWorkspace
              key={materialId}
              materialId={materialId}
              analyticsContext={{
                screen_name: 'material_detail',
                material_id: material.id,
                course_slug: resolvedCourseSlug,
              }}
              viewer={viewer}
              chat={chat}
              passage={passage}
            />
          )}
        </MaterialChat>
      )}
    </MaterialViewer>
  )
}

export default function MaterialPage() {
  const t = useTranslation()
  const { courseSlug, materialId } = useParams<{
    courseSlug: string
    materialId: string
  }>()

  if (!courseSlug || !materialId) return null

  return (
    <ErrorBoundary FallbackComponent={ErrorFallback}>
      <Suspense
        fallback={
          <div className="flex h-dvh items-center justify-center text-sm text-muted-foreground">
            {t('common_loading')}
          </div>
        }
      >
        <MaterialContent courseSlug={courseSlug} materialId={materialId} />
      </Suspense>
    </ErrorBoundary>
  )
}
