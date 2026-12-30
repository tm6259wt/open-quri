import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
import { safeLocalStorage } from '@/lib/safeLocalStorage'

interface QuestionSetting {
  enabled: boolean
  setEnabled: (enabled: boolean) => void
}

export const useQuestionSettingStore = create<QuestionSetting>()(
  persist(
    (set) => ({
      enabled: true,
      setEnabled: (enabled) => set({ enabled }),
    }),
    {
      name: 'quri-passage-question',
      storage: createJSONStorage(() => safeLocalStorage),
      merge: (persisted, current) => ({
        ...current,
        enabled: (persisted as { enabled?: unknown } | undefined)?.enabled !== false,
      }),
    }
  )
)
