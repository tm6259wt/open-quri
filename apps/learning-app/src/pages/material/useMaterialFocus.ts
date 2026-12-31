import type { PageMark, MaterialFullViewerProps } from '@quri/material-viewer'
import { useState } from 'react'
import { create } from 'zustand'
import { isSameFocus, type MaterialPassage, type MessageFocus } from '@/features/chat'

// 教材を開き直しても選んだ設定を保ち、再読み込みでは既定に戻す。
const useSharePage = create(() => true)

type Place = Exclude<MessageFocus, MaterialPassage>
type TakePicture = Parameters<NonNullable<MaterialFullViewerProps['drawing']>['onDraw']>[1]
type Selection = { asked: boolean } & (
  | { focus: MaterialPassage; occurrence?: number }
  | { focus: Place; occurrence?: never }
)

// 引用からの移動では印だけを替える。囲むのをやめたときは、それまでの札と印に戻る。
type FocusState = {
  materialId: string
  mode: 'reading' | 'drawing'
  selection?: Selection
  visited?: MessageFocus
  pictures: Map<string, string>
}

function placeKey(place: Place) {
  const page = [place.material_id, place.page_number]
  if (place.type === 'material_page') return page.join('/')
  const { left, top, width, height } = place.box
  return [...page, left, top, width, height].join('/')
}

function initialState(materialId: string): FocusState {
  return { materialId, mode: 'reading', pictures: new Map() }
}

export function useMaterialFocus(materialId: string, pageInView: number | null) {
  const sharing = useSharePage()
  const [state, setState] = useState(() => initialState(materialId))
  if (state.materialId !== materialId) setState(initialState(materialId))
  const { selection, pictures } = state
  const focus = selection?.focus
  const marked = state.visited ?? focus
  const asked = selection?.asked ?? false
  const clear = () => setState({ materialId, mode: 'reading', pictures })
  const placeOf = (target: MessageFocus): PageMark => {
    const pageNumber = target.page_number
    if (target.type === 'material_page') return { kind: 'page', pageNumber }
    if (target.type === 'material_region') return { kind: 'region', pageNumber, box: target.box }
    return {
      kind: 'passage',
      pageNumber,
      text: target.text,
      ...(isSameFocus(target, focus) && { occurrence: selection?.occurrence }),
    }
  }
  const selectPlace = (focus: Place, takePicture: TakePicture) => {
    setState({ materialId, mode: 'reading', pictures, selection: { focus, asked: false } })
    // ページを描いている途中なら、絵だけが後から届く。所ごとに覚えるので、選び直していても混ざらない。
    takePicture((picture) =>
      setState((now) => ({ ...now, pictures: new Map(now.pictures).set(placeKey(focus), picture) }))
    )
  }
  const selectRegion: NonNullable<MaterialFullViewerProps['onPickObject']> = (
    { pageNumber, box },
    takePicture
  ) =>
    selectPlace(
      { type: 'material_region', material_id: materialId, page_number: pageNumber, box },
      takePicture
    )
  const drawing: MaterialFullViewerProps['drawing'] =
    state.mode === 'drawing'
      ? {
          onCancel: () => setState({ ...state, mode: 'reading' }),
          onDraw: selectRegion,
        }
      : undefined
  return {
    focus,
    pageInView: focus ? null : pageInView,
    sharing,
    toggleSharing: () => useSharePage.setState(!sharing),
    asked,
    markAsked: () => {
      if (selection && !asked) setState({ ...state, selection: { ...selection, asked: true } })
    },
    clear,
    selectRegion,
    drawing,
    toggleDrawing: () => setState({ ...state, mode: drawing ? 'reading' : 'drawing' }),
    pictureOf: (target: MessageFocus) =>
      target.type === 'material_passage' ? undefined : pictures.get(placeKey(target)),
    marked: marked && placeOf(marked),
    placeOf,
    selectPage: (pageNumber: number, takePicture: TakePicture) =>
      selectPlace(
        { type: 'material_page', material_id: materialId, page_number: pageNumber },
        takePicture
      ),
    select: (focus: MaterialPassage, occurrence?: number) =>
      setState({
        materialId,
        mode: 'reading',
        pictures,
        selection: { focus, occurrence, asked: false },
      }),
    visit: (origin: MessageFocus) => setState({ ...state, mode: 'reading', visited: origin }),
    changeChat: () => {
      if (asked || !selection) clear()
      else setState({ materialId, mode: 'reading', pictures, selection })
    },
  }
}
