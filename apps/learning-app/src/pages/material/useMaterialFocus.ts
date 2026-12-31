import type { PageMark, MaterialFullViewerProps } from '@quri/material-viewer'
import { useState } from 'react'
import {
  isSameFocus,
  type ChatMessageItem,
  type MaterialPassage,
  type MessageFocus,
} from '@/features/chat'

type Region = Extract<MessageFocus, { type: 'material_region' }>
type Selection =
  | { focus: MaterialPassage; occurrence?: number }
  | { focus: Region; occurrence?: never }

// 引用からの移動では印だけを替える。囲むのをやめたときは、それまでの札と印に戻る。
type FocusState = {
  materialId: string
  mode: 'reading' | 'drawing'
  selection?: Selection
  visited?: MessageFocus
  pictures: Map<string, string>
}

function regionKey({ material_id, page_number, box }: Region) {
  return [material_id, page_number, box.left, box.top, box.width, box.height].join('/')
}

function initialState(materialId: string): FocusState {
  return { materialId, mode: 'reading', pictures: new Map() }
}

export function useMaterialFocus(materialId: string, messages: ChatMessageItem[]) {
  const [state, setState] = useState(() => initialState(materialId))
  if (state.materialId !== materialId) setState(initialState(materialId))
  const { selection, pictures } = state
  const focus = selection?.focus
  const marked = state.visited ?? focus
  const asked = messages.some((message) => isSameFocus(message.focus, focus))
  const clear = () => setState({ materialId, mode: 'reading', pictures })
  const placeOf = (target: MessageFocus): PageMark | undefined => {
    if (target.type === 'material_page') return undefined
    const pageNumber = target.page_number
    if (target.type === 'material_region') return { kind: 'region', pageNumber, box: target.box }
    return {
      kind: 'passage',
      pageNumber,
      text: target.text,
      ...(isSameFocus(target, focus) && { occurrence: selection?.occurrence }),
    }
  }
  const drawing: MaterialFullViewerProps['drawing'] =
    state.mode === 'drawing'
      ? {
          onCancel: () => setState({ ...state, mode: 'reading' }),
          onDraw: ({ pageNumber, box, picture }) => {
            const region: Region = {
              type: 'material_region',
              material_id: materialId,
              page_number: pageNumber,
              box,
            }
            setState({
              materialId,
              mode: 'reading',
              selection: { focus: region },
              pictures: new Map(pictures).set(regionKey(region), picture),
            })
          },
        }
      : undefined
  return {
    focus,
    asked,
    clear,
    drawing,
    toggleDrawing: () => setState({ ...state, mode: drawing ? 'reading' : 'drawing' }),
    pictureOf: (target: MessageFocus) =>
      target.type === 'material_region' ? pictures.get(regionKey(target)) : undefined,
    marked: marked && placeOf(marked),
    placeOf,
    select: (focus: MaterialPassage, occurrence?: number) =>
      setState({ materialId, mode: 'reading', pictures, selection: { focus, occurrence } }),
    visit: (origin: MessageFocus) => setState({ ...state, mode: 'reading', visited: origin }),
    changeChat: () => {
      if (asked || !selection) clear()
      else setState({ materialId, mode: 'reading', pictures, selection })
    },
  }
}
