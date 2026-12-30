import { afterEach, expect, it, vi } from 'vitest'

afterEach(() => {
  vi.unstubAllGlobals()
  localStorage.removeItem('quri-passage-question')
  vi.resetModules()
})

async function reload() {
  vi.resetModules()
  const { useQuestionSettingStore } = await import('./questionSettingStore')
  return useQuestionSettingStore.getState()
}

it('問いをオフにすると再読み込み後もオフになる', async () => {
  const setting = await reload()
  expect(setting.enabled).toBe(true)
  setting.setEnabled(false)
  expect((await reload()).enabled).toBe(false)
})

it.each(['{', JSON.stringify({ state: { enabled: 'false' }, version: 0 })])(
  '保存値が壊れているときはオンになる (%s)',
  async (value) => {
    localStorage.setItem('quri-passage-question', value)
    expect((await reload()).enabled).toBe(true)
  }
)

it('端末に保存できなくてもオンで始まり、その場でオフにできる', async () => {
  vi.stubGlobal('localStorage', undefined)
  const setting = await reload()
  expect(setting.enabled).toBe(true)
  setting.setEnabled(false)
  const { useQuestionSettingStore } = await import('./questionSettingStore')
  expect(useQuestionSettingStore.getState().enabled).toBe(false)
})
