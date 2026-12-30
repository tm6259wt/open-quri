import { useCallback, useId, useState, useRef, type ReactNode } from 'react'
import { Download, History, PanelRightClose, Plus, Settings2 } from 'lucide-react'
import { Switch } from '@quri/ui/switch'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@quri/ui/tabs'
import { ImmersiveLayout } from '@/components/layout/ImmersiveLayout'
import { PageCount } from '@/components/material/page-count'
import { ChatPanel, ChatPanelHeader } from '@/components/ui/chat'
import { Label } from '@/components/ui/label'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import {
  ChatConversation,
  type ChatConversationProps,
  type ChatMessageItem,
  ChatHistoryList,
  type ChatHistoryItem,
} from '@/features/chat'
import { useTranslation } from '@/i18n/messages'

// --- 型定義 ---

export type MaterialChatProps = Partial<
  Pick<
    ChatConversationProps,
    | 'messages'
    | 'isLoading'
    | 'error'
    | 'operationError'
    | 'inputValue'
    | 'onInputChange'
    | 'onSubmit'
    | 'suggestions'
    | 'placeholder'
    | 'emptyMessage'
    | 'inputPrefix'
    | 'passageNavigation'
    | 'passageQuestions'
    | 'onCitationClick'
    | 'onFeedback'
    | 'pendingFeedbackMessageIds'
    | 'streamingStatus'
    | 'instructorQuestion'
    | 'instructorQuestionDetail'
  >
> & { questionSetting?: { enabled: boolean; onChange: (enabled: boolean) => void } }

export type MaterialScreenProps = MaterialChatProps & {
  /** 新たに文を選んだときにチャットへ切り替え、入力欄へフォーカスする。 */
  selectedPassage?: ChatMessageItem['focus']
  /** メインコンテンツ領域（PDF ビューア等） */
  children: ReactNode
  /** 閉じるボタン押下時のコールバック */
  onClose: () => void
  /** 閉じる処理の待機中に表示する文言 */
  closePendingMessage?: string

  /** 現在のページ番号（1始まり） */
  currentPage?: number
  /** 総ページ数 */
  totalPages?: number
  /** ダウンロードボタン押下時のコールバック */
  onDownload?: () => void
  /** ヘッダーの追加アクション */
  headerActions?: ReactNode
  /** ピルの外に独立して置くヘッダーアクション（ラベル付きボタン等） */
  headerStandaloneActions?: ReactNode

  /** パネルの開閉状態 */
  chatPanelOpen?: boolean
  /** パネル開閉トグル */
  onToggleChatPanel?: () => void
  /** 新規チャット作成 */
  onNewChat?: () => void
  /** 最近のチャット一覧（空状態エリア用、直近数件） */
  chats?: ChatHistoryItem[]
  allChats?: ChatHistoryItem[]
  /** チャット項目クリック */
  onChatClick?: (chat: ChatHistoryItem) => void
  onRenameChat?: (chat: ChatHistoryItem, title: string) => void | Promise<void>
  /** メモタブの内容。渡すと、サイドパネルにチャットとメモを切り替えるタブを表示する */
  annotationsPanel?: ReactNode
  /** メモタブを開いたときに呼ぶ。内容が未取得でもメモタブを表示する */
  onAnnotationsTabOpen?: () => void
}

// --- チャットパネル ---

export type MaterialChatPanelProps = MaterialChatProps & {
  /** パネルを開いてから質問を書き始められるようにする入力欄の参照。 */
  inputRef?: ChatConversationProps['inputRef']
  /** 新規チャット作成 */
  onNewChat?: () => void
  /** パネルを閉じる */
  onClose?: () => void
  /** 最近のチャット一覧（空状態エリア用、直近数件） */
  chats?: ChatHistoryItem[]
  allChats?: ChatHistoryItem[]
  /** チャット項目クリック */
  onChatClick?: (chat: ChatHistoryItem) => void
  onRenameChat?: (chat: ChatHistoryItem, title: string) => void | Promise<void>
  /** 外側（チャットとメモを切り替えるパネル）にヘッダーがあるときは true にして、チャットのヘッダーを表示しない */
  hideHeader?: boolean
}

const noop = () => {}

type MaterialChatHeaderActionsProps = Pick<
  MaterialChatPanelProps,
  'questionSetting' | 'onNewChat' | 'allChats' | 'onChatClick' | 'onRenameChat'
>

const hasChatHeaderActions = ({
  allChats = [],
  onNewChat,
  questionSetting,
}: MaterialChatHeaderActionsProps) =>
  allChats.length > 0 || onNewChat != null || questionSetting != null

function MaterialChatHeaderActions({
  questionSetting,
  onNewChat,
  allChats = [],
  onChatClick,
  onRenameChat,
}: Readonly<MaterialChatHeaderActionsProps>) {
  const t = useTranslation()
  const [historyOpen, setHistoryOpen] = useState(false)
  const historyEditingRef = useRef(false)
  const switchId = useId()

  if (!hasChatHeaderActions({ allChats, onNewChat, questionSetting })) return null
  return (
    <span className="inline-flex items-center rounded-full border border-border glass px-1">
      {allChats.length > 0 && (
        <Popover
          open={historyOpen}
          onOpenChange={(open) => {
            if (!open && historyEditingRef.current) return
            setHistoryOpen(open)
          }}
        >
          <PopoverTrigger
            className="p-2 text-secondary-foreground transition-colors hover:text-foreground tap-target"
            aria-label={t('material_chat_history')}
          >
            <History className="size-4" />
          </PopoverTrigger>
          <PopoverContent align="start" className="max-h-80 w-72 overflow-y-auto p-2">
            <ChatHistoryList
              heading={t('material_chat_history')}
              chats={allChats}
              onChatClick={(chat) => {
                setHistoryOpen(false)
                onChatClick?.(chat)
              }}
              onRenameChat={onRenameChat}
              onEditingChange={(editing) => {
                historyEditingRef.current = editing
              }}
            />
          </PopoverContent>
        </Popover>
      )}
      {onNewChat && (
        <button
          onClick={onNewChat}
          className="p-2 text-secondary-foreground transition-colors hover:text-foreground tap-target"
          aria-label={t('material_chat_new')}
        >
          <Plus className="size-4" />
        </button>
      )}
      {questionSetting && (
        <Popover>
          <PopoverTrigger
            className="p-2 text-secondary-foreground transition-colors hover:text-foreground tap-target"
            aria-label={t('material_chat_settings')}
          >
            <Settings2 className="size-4" />
          </PopoverTrigger>
          <PopoverContent
            align="start"
            collisionPadding={8}
            className="flex w-auto items-center gap-4"
          >
            <Label htmlFor={switchId}>{t('material_example_enabled')}</Label>
            <Switch
              id={switchId}
              checked={questionSetting.enabled}
              onCheckedChange={questionSetting.onChange}
            />
          </PopoverContent>
        </Popover>
      )}
    </span>
  )
}

function SidePanelCloseButton({
  label,
  onClose,
}: Readonly<{ label: string; onClose: () => void }>) {
  return (
    <button
      onClick={onClose}
      className="inline-flex rounded-full border border-border glass p-2 text-secondary-foreground transition-colors hover:text-foreground tap-target"
      aria-label={label}
    >
      <PanelRightClose className="size-4 rtl:-scale-x-100" />
    </button>
  )
}

/** 教材ページのサイドバーに出すチャット。教材固有のヘッダーと空状態を共通チャットへ足す */
export function MaterialChatPanel({
  questionSetting,
  onNewChat,
  onClose,
  chats = [],
  allChats = [],
  onChatClick,
  onRenameChat,
  hideHeader = false,
  inputValue = '',
  onInputChange = noop,
  onSubmit = noop,
  messages = [],
  placeholder,
  instructorQuestionDetail,
  ...chatProps
}: MaterialChatPanelProps) {
  const t = useTranslation()
  const inputPlaceholder = placeholder ?? t('material_chat_placeholder')
  const recentChats =
    chats.length > 0 ? (
      <ChatHistoryList
        className="w-full max-w-2xl px-2"
        heading={t('material_chat_recent_heading')}
        chats={chats}
        onChatClick={onChatClick}
        onRenameChat={onRenameChat}
      />
    ) : undefined

  return (
    // 教材と並ぶデスクトップ表示だけ本文を詰める。
    <ChatPanel className="min-h-0 [@media(width>=1024px)]:[&_[data-slot=chat-message-bubble]]:text-sm [@media(width>=1024px)]:[&_[data-slot=chat-message-bubble]]:leading-normal">
      {!hideHeader && (
        <ChatPanelHeader>
          <MaterialChatHeaderActions
            questionSetting={questionSetting}
            onNewChat={onNewChat}
            allChats={allChats}
            onChatClick={onChatClick}
            onRenameChat={onRenameChat}
          />
          {onClose && <SidePanelCloseButton label={t('material_chat_close')} onClose={onClose} />}
        </ChatPanelHeader>
      )}

      {/* OverlayPanel と safe-area が重ならないよう基準の余白へ戻す。 */}
      <div className="min-h-0 flex-1 [&_[data-slot=chat-screen-footer]]:pb-4">
        <ChatConversation
          {...chatProps}
          messages={messages}
          inputValue={inputValue}
          onInputChange={onInputChange}
          onSubmit={onSubmit}
          placeholder={inputPlaceholder}
          emptyPrompt={t('material_chat_empty')}
          emptyStateFooter={recentChats}
          // 教材サイドバーでは詳細を overlay で開く。
          instructorQuestionDetail={
            instructorQuestionDetail && { ...instructorQuestionDetail, forceOverlay: true }
          }
        />
      </div>
    </ChatPanel>
  )
}

type SidePanelTab = 'chat' | 'annotations'

const isSidePanelTab = (value: string): value is SidePanelTab =>
  value === 'chat' || value === 'annotations'

const SIDE_PANEL_TAB_CLASSES = 'rounded-full px-4'

type MaterialSidePanelProps = Omit<MaterialChatPanelProps, 'hideHeader' | 'onClose'> & {
  annotationsPanel: ReactNode
  tab: SidePanelTab
  onTabChange: (tab: SidePanelTab) => void
  onClose: () => void
}

/** チャットとメモを切り替えるサイドパネル。切り替えても両方をマウントしたままにして、書きかけの文章とスクロール位置を残す */
function MaterialSidePanel({
  annotationsPanel,
  tab,
  onTabChange,
  onClose,
  ...chatPanelProps
}: MaterialSidePanelProps) {
  const t = useTranslation()

  return (
    <Tabs
      value={tab}
      onValueChange={(value) => {
        if (isSidePanelTab(value)) onTabChange(value)
      }}
      className="flex h-full w-full flex-col"
    >
      {/* 左右の余白を同じ比率で伸ばして、タブをパネルの中央に置き、閉じるボタンと重ならないようにする */}
      <div className="flex items-center gap-2 px-4 pt-3">
        <div className="flex-1" />
        {/* 枠の幅は中身で決まるため、タブを flex-1 では伸ばせない。等幅の 2 列にして、長いほうの文字の幅にそろえる */}
        <TabsList
          aria-label={t('material_side_panel_tabs_aria')}
          className="tap-target-y grid grid-cols-2 items-stretch rounded-full max-lg:h-auto"
        >
          <TabsTrigger value="chat" className={SIDE_PANEL_TAB_CLASSES}>
            {t('material_side_panel_tab_chat')}
          </TabsTrigger>
          <TabsTrigger value="annotations" className={SIDE_PANEL_TAB_CLASSES}>
            {t('material_side_panel_tab_annotations')}
          </TabsTrigger>
        </TabsList>
        <div className="flex flex-1 justify-end">
          <SidePanelCloseButton label={t('nav_panel_close')} onClose={onClose} />
        </div>
      </div>
      <TabsContent
        value="chat"
        forceMount
        hidden={tab !== 'chat'}
        className="mt-0 flex min-h-0 flex-col"
      >
        {hasChatHeaderActions(chatPanelProps) && (
          <ChatPanelHeader className="justify-end">
            <MaterialChatHeaderActions
              questionSetting={chatPanelProps.questionSetting}
              onNewChat={chatPanelProps.onNewChat}
              allChats={chatPanelProps.allChats}
              onChatClick={chatPanelProps.onChatClick}
              onRenameChat={chatPanelProps.onRenameChat}
            />
          </ChatPanelHeader>
        )}
        <MaterialChatPanel {...chatPanelProps} hideHeader />
      </TabsContent>
      <TabsContent
        value="annotations"
        forceMount
        hidden={tab !== 'annotations'}
        className="mt-0 flex min-h-0 flex-col"
      >
        {annotationsPanel}
      </TabsContent>
    </Tabs>
  )
}

// --- メインコンポーネント ---

/** 没入型の教材ビューアとチャットパネル。props で受け取った状態を描画するだけ */
export function MaterialScreen({
  children,
  onClose,
  closePendingMessage,
  currentPage,
  totalPages,
  onDownload,
  headerActions,
  headerStandaloneActions,
  chatPanelOpen = false,
  selectedPassage,
  onToggleChatPanel,
  onNewChat,
  chats,
  allChats,
  onChatClick,
  onRenameChat,
  annotationsPanel,
  onAnnotationsTabOpen,
  ...chatProps
}: MaterialScreenProps) {
  const t = useTranslation()
  const [panelOpen, setPanelOpen] = useState(chatPanelOpen)
  // パネルを閉じると中身もアンマウントされる。開き直したときに同じタブを表示できるよう、選んだタブはこの画面の state に置く
  const [sidePanelTab, setSidePanelTab] = useState<SidePanelTab>('chat')

  const [previousSelection, setPreviousSelection] = useState(selectedPassage)
  if (previousSelection !== selectedPassage) {
    setPreviousSelection(selectedPassage)
    if (selectedPassage) setSidePanelTab('chat')
  }
  const inputRef = useCallback(
    (input: HTMLTextAreaElement | null) => {
      if (selectedPassage) input?.focus({ preventScroll: true })
    },
    [selectedPassage]
  )
  const handleTogglePanel = () => {
    if (onToggleChatPanel) {
      onToggleChatPanel()
    } else {
      setPanelOpen((prev) => !prev)
    }
  }

  const pageActions =
    headerActions ??
    (currentPage != null && totalPages != null ? (
      <>
        <PageCount currentPage={currentPage} totalPages={totalPages} />
        {onDownload && (
          <button
            onClick={onDownload}
            className="p-2 text-secondary-foreground transition-colors hover:text-foreground tap-target"
            aria-label={t('material_download_aria')}
          >
            <Download className="size-4" />
          </button>
        )}
      </>
    ) : undefined)

  const chatPanelProps = {
    inputRef,
    ...chatProps,
    onNewChat,
    chats,
    allChats,
    onChatClick,
    onRenameChat,
  }
  const sidePanel =
    annotationsPanel || onAnnotationsTabOpen ? (
      <MaterialSidePanel
        {...chatPanelProps}
        annotationsPanel={annotationsPanel}
        tab={sidePanelTab}
        onTabChange={(tab) => {
          setSidePanelTab(tab)
          if (tab === 'annotations') onAnnotationsTabOpen?.()
        }}
        onClose={handleTogglePanel}
      />
    ) : (
      <MaterialChatPanel {...chatPanelProps} onClose={handleTogglePanel} />
    )

  return (
    <ImmersiveLayout
      onClose={onClose}
      closePendingMessage={closePendingMessage}
      headerActions={pageActions}
      headerStandaloneActions={headerStandaloneActions}
      sidePanel={sidePanel}
      sidePanelOpen={onToggleChatPanel ? chatPanelOpen : panelOpen}
      onToggleSidePanel={handleTogglePanel}
    >
      {children}
    </ImmersiveLayout>
  )
}
