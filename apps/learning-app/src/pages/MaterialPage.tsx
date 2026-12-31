import { Suspense, useState, useEffect, useEffectEvent } from 'react'
import { ErrorBoundary } from 'react-error-boundary'
import { useParams } from 'react-router-dom'
import ErrorCard from '@/components/ErrorCard'
import ErrorFallback from '@/components/ErrorFallback'
import {
  CircleButton,
  SelectionActions,
  PassageAskButton,
  FocusChip,
  PageInViewChip,
} from '@/components/material/material-focus'
import { MaterialScreen } from '@/components/screen/material/material-screen'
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
import type { useMaterialFocus } from './material/useMaterialFocus'

type MaterialWorkspaceProps = {
  materialId: string
  analyticsContext: {
    screen_name: 'material_detail'
    material_id: string
    course_slug: string
  }
  viewer: MaterialViewerContent
  selection: ReturnType<typeof useMaterialFocus>
  chat: MaterialChatControls
}

function MaterialWorkspace({
  materialId,
  analyticsContext,
  viewer,
  chat,
  selection,
}: Readonly<MaterialWorkspaceProps>) {
  const t = useTranslation()
  const { focus, marked, drawing, pageInView } = selection
  const returnTo = viewer.currentPage && viewer.currentPage !== marked?.pageNumber ? marked : null
  const { chatOpen, toggleChat } = useLayoutStore()
  const isDesktop = useIsDesktop()
  const pendingRegion = !drawing && focus?.type === 'material_region' && !selection.asked
  const clear = useEffectEvent(selection.clear)
  useEffect(() => {
    if (!pendingRegion || (!isDesktop && chatOpen)) return
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return
      event.preventDefault()
      clear()
    }
    document.addEventListener('keydown', escape)
    return () => document.removeEventListener('keydown', escape)
  }, [pendingRegion, isDesktop, chatOpen])
  const [notesOpened, setNotesOpened] = useState(false)
  const { annotationViewer, getCurrentPage, goToPage } = viewer
  const goToFocusPage: typeof goToPage = (page, target) => {
    if (!goToPage(page, target)) return false
    viewer.onFocusPageChange(page)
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

  const openChat = (page: number) => {
    viewer.onFocusPageChange(page)
    if (!chatOpen) handleToggleSidePanel()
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
          selectedFocus={focus}
          inputPrefix={
            focus ? (
              <FocusChip
                focus={focus}
                picture={selection.pictureOf(focus)}
                onRemove={selection.clear}
              />
            ) : (
              pageInView !== null && (
                <PageInViewChip
                  page={pageInView}
                  sharing={selection.sharing}
                  onToggle={selection.toggleSharing}
                  onChoose={() => {
                    window.getSelection()?.removeAllRanges()
                    selection.selectPage(pageInView, (done) => viewer.pagePicture(pageInView, done))
                  }}
                />
              )
            )
          }
          placeholder={focus && !selection.asked ? t('material_passage_placeholder') : undefined}
          emptyMessage={focus && !selection.asked ? t(`${focus.type}_question`) : undefined}
          focusNavigation={
            viewer.focusPages === null
              ? undefined
              : {
                  materialId,
                  count: viewer.focusPages,
                  pictureOf: selection.pictureOf,
                  jump: (origin, page) => {
                    const place =
                      page === origin.page_number ? selection.placeOf(origin) : undefined
                    if (!goToFocusPage(page, place)) return
                    selection.visit(origin)
                    if (!isDesktop && chatOpen) handleToggleSidePanel()
                  },
                }
          }
          onClose={onClose}
          closePendingMessage={closePendingMessage}
          headerActions={viewer.headerActions}
          headerStandaloneActions={
            viewer.focusPages !== null ? (
              <CircleButton
                drawing={!!drawing}
                onToggle={() => {
                  window.getSelection()?.removeAllRanges()
                  selection.toggleDrawing()
                }}
              />
            ) : (
              viewer.headerStandaloneActions
            )
          }
          chatPanelOpen={chatOpen}
          onToggleChatPanel={handleToggleSidePanel}
          onAnnotationsTabOpen={annotationViewer ? () => setNotesOpened(true) : undefined}
          annotationsPanel={
            notes.panel && <AnnotationsPanel {...notes.panel} onPageJump={handlePageJump} />
          }
        >
          <div className="relative h-full">
            {viewer.content(
              viewer.focusPages === null
                ? {}
                : {
                    mark: drawing ? undefined : marked,
                    onPickObject: drawing ? undefined : selection.selectRegion,
                    drawing: drawing && {
                      ...drawing,
                      onDraw: (region, takePicture) => {
                        drawing.onDraw(region, takePicture)
                        openChat(region.pageNumber)
                      },
                    },
                    renderPassageAction: ({ pageNumber, text, occurrence }) => (
                      <PassageAskButton
                        text={text}
                        onAsk={() => {
                          window.getSelection()?.removeAllRanges()
                          selection.select(
                            {
                              type: 'material_passage',
                              material_id: materialId,
                              page_number: pageNumber,
                              text,
                            },
                            occurrence
                          )
                          openChat(pageNumber)
                        }}
                      />
                    ),
                  }
            )}
            {drawing && (
              <div
                role="status"
                className="pointer-events-none absolute inset-x-0 top-16 z-10 mx-auto w-fit rounded-full bg-popover px-3 py-1.5 text-sm text-popover-foreground shadow-md"
              >
                {t('material_region_hint')}
              </div>
            )}
            {!drawing && (
              <SelectionActions
                region={
                  pendingRegion && !chatOpen
                    ? { onAsk: handleToggleSidePanel, onRemove: selection.clear }
                    : undefined
                }
                back={
                  returnTo
                    ? {
                        page: returnTo.pageNumber,
                        onReturn: () => goToFocusPage(returnTo.pageNumber, returnTo),
                      }
                    : undefined
                }
              />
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
          pageInView={viewer.focusPages === null ? null : viewer.currentPage}
          materialId={materialId}
          courseSlug={courseSlug}
          lectureSlug={material.lecture_slug}
          materialTitle={selected.title}
        >
          {(chat, selection) => (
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
              selection={selection}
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
