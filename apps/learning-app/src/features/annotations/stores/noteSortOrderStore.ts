import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
import { safeLocalStorage } from '@/lib/safeLocalStorage'
import type { NoteSortOrder } from '../types'

interface NoteSortOrderState {
  sortOrder: NoteSortOrder
  setSortOrder: (sortOrder: NoteSortOrder) => void
}

/** メモの並び順は端末に保存し、どの教材でも同じ並び順を使う（Story の決定。アカウントには保存しない） */
export const useNoteSortOrderStore = create<NoteSortOrderState>()(
  persist(
    (set) => ({
      sortOrder: 'newest',
      setSortOrder: (sortOrder) => set({ sortOrder }),
    }),
    {
      name: 'quri-note-sort-order',
      storage: createJSONStorage(() => safeLocalStorage),
      merge: (persisted, current) => {
        const saved = (persisted as { sortOrder?: unknown } | null | undefined)?.sortOrder
        return { ...current, sortOrder: saved === 'page' ? 'page' : current.sortOrder }
      },
    }
  )
)
