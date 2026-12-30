import type { ComponentProps } from 'react'
import { render, screen, act, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { LocaleProvider } from '@/app/LocaleProvider'
import { useLocaleStore } from '@/stores/localeStore'
import { ChatConversation } from '@/features/chat'
import { stubMatchMedia } from '@/test/matchMedia'
import { MaterialChatPanel, MaterialScreen } from './material-screen'

it('メモタブのないチャットでもアラビア語の設定メニューを右から左に表示する', async () => {
  const locale = useLocaleStore.getState().locale
  useLocaleStore.setState({ locale: 'ar' })
  try {
    const user = userEvent.setup()
    const onChange = vi.fn()
    render(
      <LocaleProvider>
        <MaterialChatPanel questionSetting={{ enabled: true, onChange }} />
      </LocaleProvider>
    )
    await user.click(screen.getByRole('button', { name: 'إعدادات الدردشة' }))
    expect(screen.getByRole('menu')).toHaveAttribute('dir', 'rtl')
    await user.click(
      screen.getByRole('menuitemcheckbox', { name: 'اطرح سؤالًا بعد الشرح', checked: true })
    )
    expect(onChange).toHaveBeenCalledWith(false)
  } finally {
    act(() => useLocaleStore.setState({ locale }))
  }
})

describe('MaterialChatPanel close button', () => {
  it('閉じるボタンはパネルを畳むアイコン（PanelRightClose）で描画され、戻る/進むに見える裸のシェブロンは使わない', () => {
    render(
      <MaterialChatPanel messages={[]} inputValue="" onInputChange={() => {}} onClose={() => {}} />
    )

    const closeButton = screen.getByRole('button', { name: 'チャットを閉じる' })
    // lucide-react は `lucide-<kebab-name>` のクラスを付与する
    expect(closeButton.querySelector('.lucide-panel-right-close')).not.toBeNull()
    expect(closeButton.querySelector('.lucide-chevron-right')).toBeNull()
  })

  it('閉じるボタンのクリックで onClose が呼ばれる', () => {
    const onClose = vi.fn()
    render(
      <MaterialChatPanel messages={[]} inputValue="" onInputChange={() => {}} onClose={onClose} />
    )

    screen.getByRole('button', { name: 'チャットを閉じる' }).click()

    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

let ioCallback: IntersectionObserverCallback | null = null
const mockObserve = vi.fn()
const mockDisconnect = vi.fn()

const mockMessages = [
  { id: '1', role: 'user' as const, content: '質問' },
  { id: '2', role: 'assistant' as const, content: '回答' },
]

function getButtonVisible() {
  const btn = screen.queryByRole('button', { name: '一番下までスクロール' })
  if (!btn) return null
  return btn.getAttribute('data-visible')
}

function fireIO(isIntersecting: boolean) {
  act(() => {
    ioCallback!([{ isIntersecting } as IntersectionObserverEntry], {} as IntersectionObserver)
  })
}

describe('MaterialChatPanel scroll-to-bottom', () => {
  beforeEach(() => {
    ioCallback = null
    mockObserve.mockClear()
    mockDisconnect.mockClear()
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        observe = mockObserve
        disconnect = mockDisconnect
        unobserve = vi.fn()
        takeRecords = vi.fn()
        root = null
        rootMargin = ''
        thresholds = [] as number[]
        constructor(cb: IntersectionObserverCallback) {
          ioCallback = cb
        }
      }
    )
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('メッセージがなければボタンはDOMに存在しない', () => {
    render(<MaterialChatPanel messages={[]} inputValue="" onInputChange={() => {}} />)
    expect(getButtonVisible()).toBeNull()
  })

  it('番兵が交差していない（下端から離れている）ときはボタンが表示される', () => {
    render(<MaterialChatPanel messages={mockMessages} inputValue="" onInputChange={() => {}} />)

    fireIO(false)

    expect(getButtonVisible()).toBe('true')
  })

  it('番兵が交差している（最下部にいるとき）はボタンが非表示', () => {
    render(<MaterialChatPanel messages={mockMessages} inputValue="" onInputChange={() => {}} />)

    fireIO(false)
    expect(getButtonVisible()).toBe('true')

    fireIO(true)
    expect(getButtonVisible()).toBe('false')
  })

  it('ボタンクリックで最下部へスクロールする', () => {
    render(<MaterialChatPanel messages={mockMessages} inputValue="" onInputChange={() => {}} />)

    const container = document.querySelector('[data-slot="chat-screen-messages"]')
    expect(container).not.toBeNull()
    const mockScrollTo = vi.fn()
    container!.scrollTo = mockScrollTo

    fireIO(false)
    expect(getButtonVisible()).toBe('true')

    screen.getByRole('button', { name: '一番下までスクロール' }).click()

    expect(mockScrollTo).toHaveBeenCalled()
  })
})

describe('MaterialChatPanel メインチャットとの機能パリティ', () => {
  const assistantMessage = [
    { id: '1', role: 'user' as const, content: '質問' },
    { id: '2', role: 'assistant' as const, content: '回答', feedback: null },
  ]

  it('AI 回答の下にコピー・Good/Bad・講師に質問のアクション行を出す', () => {
    render(
      <MaterialChatPanel
        messages={assistantMessage}
        inputValue=""
        onInputChange={() => {}}
        onFeedback={() => {}}
        instructorQuestion={{
          canAskInstructor: true,
          onOpenChange: () => {},
          onSubmit: () => {},
        }}
      />
    )

    expect(screen.getByRole('button', { name: 'コピー' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Good' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Bad' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '講師にも質問する' })).toBeInTheDocument()
  })

  it('Good を押すと onFeedback に good が渡る', () => {
    const onFeedback = vi.fn()
    render(
      <MaterialChatPanel
        messages={assistantMessage}
        inputValue=""
        onInputChange={() => {}}
        onFeedback={onFeedback}
      />
    )

    screen.getByRole('button', { name: 'Good' }).click()

    expect(onFeedback).toHaveBeenCalledWith('2', 'good')
  })

  it('教材ページではスコープ切替の Popover を出さない（スコープは教材で固定のため）', () => {
    const scopeLabel = '機械学習概論'
    // 対照。同じ描画本体でも courses を渡せばトリガーが出る＝後段の不在確認が空振りしていない。
    const { unmount } = render(
      <ChatConversation
        messages={assistantMessage}
        inputValue=""
        onInputChange={() => {}}
        onSubmit={() => {}}
        scopeLabel={scopeLabel}
        courses={[{ slug: 'ml-101', title: scopeLabel, lectures: [] }]}
      />
    )
    expect(screen.getByRole('button', { name: scopeLabel })).toBeInTheDocument()
    unmount()

    render(<MaterialChatPanel messages={assistantMessage} inputValue="" onInputChange={() => {}} />)

    expect(screen.queryByRole('button', { name: scopeLabel })).toBeNull()
  })

  it('空状態は教材向けの案内文と「最近のチャット」一覧を出し、クリックでスレッドを開く', () => {
    const onChatClick = vi.fn()
    render(
      <MaterialChatPanel
        messages={[]}
        inputValue=""
        onInputChange={() => {}}
        chats={[{ id: 'c1', title: '前のチャット' }]}
        onChatClick={onChatClick}
      />
    )

    expect(screen.getByText('この教材について質問してみましょう')).toBeInTheDocument()
    expect(screen.getByText('最近のチャット')).toBeInTheDocument()

    screen.getByRole('button', { name: /前のチャット/ }).click()

    expect(onChatClick).toHaveBeenCalledWith({ id: 'c1', title: '前のチャット' })
  })

  it('会話中でも履歴ポップアップから名前を変更できる', async () => {
    const user = userEvent.setup()
    const onRenameChat = vi.fn()
    const chat = { id: 'c1', title: '前のチャット' }
    render(
      <MaterialChatPanel
        messages={mockMessages}
        inputValue=""
        onInputChange={() => {}}
        allChats={[chat]}
        onRenameChat={onRenameChat}
      />
    )

    await user.click(screen.getByRole('button', { name: 'チャット履歴' }))
    await user.click(await screen.findByRole('button', { name: /その他の操作/ }))
    await user.click(await screen.findByRole('menuitem', { name: '名前を変更' }))
    const input = await screen.findByRole('textbox', { name: `${chat.title}の名前を変更` })
    await user.clear(input)
    await user.type(input, '教材から変更{Enter}')

    expect(onRenameChat).toHaveBeenCalledWith(chat, '教材から変更')
  })

  it('入力欄のプレースホルダは教材向けの文言', () => {
    render(<MaterialChatPanel messages={[]} inputValue="" onInputChange={() => {}} />)

    expect(screen.getByPlaceholderText('質問を入力…')).toBeInTheDocument()
  })
})

describe('MaterialChatPanel ローディング表示', () => {
  it('送信直後（アシスタントメッセージ未着手）は「考え中...」を表示する', () => {
    render(
      <MaterialChatPanel
        messages={[{ id: '1', role: 'user', content: '質問' }]}
        isLoading
        inputValue=""
        onInputChange={() => {}}
      />
    )

    expect(screen.getByText('考え中...')).toBeInTheDocument()
  })

  it('アシスタントメッセージのストリーミング中は進行中表示を消し、応答表示と二重にならない', () => {
    render(
      <MaterialChatPanel
        messages={[
          { id: '1', role: 'user', content: '質問' },
          { id: '2', role: 'assistant', content: '回答が生成中...' },
        ]}
        isLoading
        streamingStatus={{ phase: 'generating', toolSteps: [] }}
        inputValue=""
        onInputChange={() => {}}
      />
    )

    expect(screen.queryByText('考え中...')).toBeNull()
  })
})

describe('MaterialScreen のチャットパネルの開閉', () => {
  const chatProps = { messages: [], inputValue: '', onInputChange: () => {} }
  const panelOpenButton = () => screen.queryByRole('button', { name: 'パネルを開く' })

  beforeEach(() => {
    stubMatchMedia(true)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('onToggleChatPanel があるときは chatPanelOpen の値どおりに開閉する', () => {
    const onToggleChatPanel = vi.fn()
    const { rerender } = render(
      <MaterialScreen
        {...chatProps}
        onClose={() => {}}
        chatPanelOpen={false}
        onToggleChatPanel={onToggleChatPanel}
      >
        <div />
      </MaterialScreen>
    )
    expect(panelOpenButton()).not.toBeNull()

    rerender(
      <MaterialScreen
        {...chatProps}
        onClose={() => {}}
        chatPanelOpen
        onToggleChatPanel={onToggleChatPanel}
      >
        <div />
      </MaterialScreen>
    )
    expect(panelOpenButton()).toBeNull()

    screen.getByRole('button', { name: 'チャットを閉じる' }).click()
    expect(onToggleChatPanel).toHaveBeenCalledTimes(1)
  })

  it('onToggleChatPanel がないときは chatPanelOpen を初期値にして自分で開閉する', async () => {
    const user = userEvent.setup()
    render(
      <MaterialScreen {...chatProps} onClose={() => {}} chatPanelOpen>
        <div />
      </MaterialScreen>
    )
    expect(panelOpenButton()).toBeNull()

    await user.click(screen.getByRole('button', { name: 'チャットを閉じる' }))
    expect(panelOpenButton()).not.toBeNull()

    await user.click(panelOpenButton()!)
    expect(panelOpenButton()).toBeNull()
  })
})

describe('MaterialScreen のサイドバーの切り替え（チャット／メモ）', () => {
  const renderScreen = (props: Partial<ComponentProps<typeof MaterialScreen>> = {}) =>
    render(
      <MaterialScreen
        messages={[]}
        inputValue=""
        onInputChange={() => {}}
        onClose={() => {}}
        chatPanelOpen
        annotationsPanel={<p>メモのパネルの中身</p>}
        {...props}
      >
        <div />
      </MaterialScreen>
    )

  beforeEach(() => {
    stubMatchMedia(true)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('メモのパネルを渡さなければ、切り替えのタブを表示せず、チャットだけを表示する', () => {
    renderScreen({ annotationsPanel: undefined })

    expect(screen.queryByRole('tablist')).toBeNull()
    expect(screen.getByRole('button', { name: 'チャットを閉じる' })).toBeInTheDocument()
  })

  // jsdom では要素の座標がすべて 0 なので、どこを押してもリサイズの境界を押したと判定され、タブに mousedown が届かない。そのためキーボードで切り替える
  it('メモのパネルを渡すと「チャット」「メモ」をキーボードで切り替えられ、最初はチャットを表示する', async () => {
    const user = userEvent.setup()
    renderScreen()
    const tablist = screen.getByRole('tablist', { name: 'パネルの切り替え' })

    expect(within(tablist).getByRole('tab', { name: 'チャット' })).toHaveAttribute(
      'aria-selected',
      'true'
    )
    expect(within(tablist).getByRole('tab', { name: 'メモ' })).toBeInTheDocument()
    expect(screen.queryByText('メモのパネルの中身')).not.toBeVisible()

    within(tablist).getByRole('tab', { name: 'チャット' }).focus()
    await user.keyboard('{ArrowRight}')
    expect(screen.getByText('メモのパネルの中身')).toBeVisible()
    expect(screen.getByPlaceholderText('質問を入力…')).not.toBeVisible()

    await user.keyboard('{ArrowLeft}')
    expect(screen.getByPlaceholderText('質問を入力…')).toBeVisible()
  })

  it('チャット履歴と新規チャットのボタンは、チャットの表示中だけ表示する', async () => {
    const user = userEvent.setup()
    renderScreen({ onNewChat: () => {}, allChats: [{ id: '1', title: '前のチャット' }] })
    expect(screen.getByRole('button', { name: '新規チャット' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'チャット履歴' })).toBeInTheDocument()

    screen.getByRole('tab', { name: 'チャット' }).focus()
    await user.keyboard('{ArrowRight}')

    expect(screen.queryByRole('button', { name: '新規チャット' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'チャット履歴' })).toBeNull()
  })

  it('メモを表示した状態でパネルを閉じて開き直すと、またメモを表示する', async () => {
    const user = userEvent.setup()
    renderScreen()
    screen.getByRole('tab', { name: 'チャット' }).focus()
    await user.keyboard('{ArrowRight}')

    await user.click(screen.getByRole('button', { name: 'パネルを閉じる' }))
    await user.click(screen.getByRole('button', { name: 'パネルを開く' }))

    expect(screen.getByRole('tab', { name: 'メモ' })).toHaveAttribute('aria-selected', 'true')
  })
})
