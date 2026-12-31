import { render } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { PageOverlay } from './PageOverlay'

it('札を外すと選んだ文の強調も消える', () => {
  const root = document.createElement('div')
  root.innerHTML =
    '<div data-page-number="1"><div class="textLayer"><span>選んだ文</span></div></div>'
  const highlights = new Map()
  vi.stubGlobal('CSS', { highlights })
  vi.stubGlobal('Highlight', class {})
  try {
    const props = {
      root: { current: root },
      markPlaceRef: { current: null },
      renderPassageAction: () => null,
    }
    const { rerender } = render(
      <PageOverlay {...props} mark={{ kind: 'passage', pageNumber: 1, text: '選んだ文' }} />
    )
    expect(highlights.size).toBe(1)
    rerender(<PageOverlay {...props} mark={null} />)
    expect(highlights.size).toBe(0)
  } finally {
    vi.unstubAllGlobals()
  }
})
