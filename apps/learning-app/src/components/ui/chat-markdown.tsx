import ReactMarkdown, {
  defaultUrlTransform,
  type Components,
  type ExtraProps,
  type UrlTransform,
} from 'react-markdown'
import { ErrorBoundary } from 'react-error-boundary'
import {
  Children,
  createContext,
  createElement,
  isValidElement,
  lazy,
  Suspense,
  useContext,
} from 'react'
import type { ComponentProps, JSX, ReactElement } from 'react'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import rehypeKatex from 'rehype-katex'
import { Badge } from './badge'
import { CodeBlock } from './code-block'

/** 読み込みに失敗してから読み込み直すまでの時間。回答が流れている間に、届いた文字ごとに読み込み直さない。 */
const FIGURE_RELOAD_DELAY_MS = 10_000

/** 図のコードは図が出たときだけ読み込む。lazy は失敗を覚え続けるので、失敗したら少し待って作り直す。 */
const loadChatFigureBlock = () =>
  lazy(() =>
    import('./chat-figure/chat-figure-block').catch((error: unknown) => {
      setTimeout(() => {
        ChatFigureBlock = loadChatFigureBlock()
      }, FIGURE_RELOAD_DELAY_MS)
      throw error
    })
  )
let ChatFigureBlock = loadChatFigureBlock()

/** モデルが図の形式（JSON）を書くコードブロックの言語名。 */
const FIGURE_LANGUAGE_CLASS = 'language-quri-figure'

type MarkdownElementProps<Tag extends keyof JSX.IntrinsicElements> = ComponentProps<Tag> &
  ExtraProps

type MarkdownListItemState = { firstDirectionSource: ExtraProps['node'] }

const MarkdownListContext = createContext<MarkdownListItemState | null>(null)

/** 引用やリストの中か。chat-core は中の図を見直さないので、中の図は描かずにコードのまま出す。 */
const NestedBlockContext = createContext(false)

function cleanMarkdownElementProps<Tag extends keyof JSX.IntrinsicElements>(
  props: MarkdownElementProps<Tag>
) {
  const cleanProps = { ...props }
  // react-markdown の AST メタデータを DOM へ渡さない。
  Reflect.deleteProperty(cleanProps, 'node')
  return cleanProps
}

function findFirstDirectionSource(node: ExtraProps['node']) {
  const source = node?.children.find(
    (child) => child.type === 'element' && (child.tagName === 'p' || /^h[1-6]$/.test(child.tagName))
  )
  return source?.type === 'element' ? source : undefined
}

function autoDirection<Tag extends keyof JSX.IntrinsicElements>(tag: Tag) {
  return function AutoDirectionBlock(props: MarkdownElementProps<Tag>) {
    const markdownNode = props.node
    const cleanProps = cleanMarkdownElementProps<Tag>(props)
    const listItemState = useContext(MarkdownListContext)

    // 最初の段落または見出しは項目に方向を判定させ、後続ブロックは個別に判定する。
    if (listItemState?.firstDirectionSource === markdownNode) {
      return createElement(tag, { ...cleanProps, lang: '' })
    }
    return createElement(tag, { ...cleanProps, dir: 'auto', lang: '' })
  }
}

function MarkdownListItem(props: MarkdownElementProps<'li'>) {
  const cleanProps = cleanMarkdownElementProps<'li'>(props)
  const state = { firstDirectionSource: findFirstDirectionSource(props.node) }
  return (
    <NestedBlockContext.Provider value={true}>
      <MarkdownListContext.Provider value={state}>
        <li {...cleanProps} dir="auto" lang="" />
      </MarkdownListContext.Provider>
    </NestedBlockContext.Provider>
  )
}

const AutoDirectionBlockquote = autoDirection('blockquote')

function BlockquoteRenderer(props: MarkdownElementProps<'blockquote'>) {
  return (
    <NestedBlockContext.Provider value={true}>
      <AutoDirectionBlockquote {...props} />
    </NestedBlockContext.Provider>
  )
}

function listDirection<Tag extends 'ul' | 'ol'>(tag: Tag) {
  return function MarkdownList(props: MarkdownElementProps<Tag>) {
    const cleanProps = cleanMarkdownElementProps<Tag>(props)
    return createElement(tag, { ...cleanProps, dir: 'auto', lang: '' })
  }
}

const listDirectionComponents = {
  ul: listDirection('ul'),
  ol: listDirection('ol'),
  li: MarkdownListItem,
} satisfies Pick<Components, 'ul' | 'ol' | 'li'>

function TableRenderer(props: MarkdownElementProps<'table'>) {
  const cleanProps = cleanMarkdownElementProps<'table'>(props)
  return <table {...cleanProps} dir="ltr" lang="" />
}

const autoDirectionTags = ['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'th', 'td'] as const

const autoDirectionComponents = Object.fromEntries(
  autoDirectionTags.map((tag) => [tag, autoDirection(tag)])
) as Pick<Components, (typeof autoDirectionTags)[number]>

/** fenced code block は <pre><code class="language-*"> で来るので、言語と本文を取り出し、図の形式は図に、それ以外は CodeBlock に委譲する */
function PreRenderer({ children }: { children?: React.ReactNode }) {
  const nested = useContext(NestedBlockContext)
  if (!isValidElement(children))
    return (
      <pre dir="ltr" lang="">
        {children}
      </pre>
    )
  const codeEl = children as ReactElement
  const props = codeEl.props as Record<string, unknown>
  const className = props.className as string | undefined
  const codeChildren = props.children as React.ReactNode
  const code = Children.toArray(codeChildren)
    .filter((c): c is string => typeof c === 'string')
    .join('')
    .replace(/\n$/, '')
  if (!nested && className?.split(/\s+/).includes(FIGURE_LANGUAGE_CLASS)) {
    return (
      // 図の読み込みや描画に失敗しても、図だけを出さずに回答の本文は読めるようにする
      <ErrorBoundary resetKeys={[code]} fallback={null}>
        <Suspense fallback={null}>
          <ChatFigureBlock code={code} />
        </Suspense>
      </ErrorBoundary>
    )
  }
  const language = /language-(\w+)/.exec(className ?? '')?.[1]
  return <CodeBlock code={code} language={language} />
}

/** インラインコードは本文の方向から独立した LTR のまとまりにする。 */
function InlineCodeRenderer({
  className,
  children,
}: {
  className?: string
  children?: React.ReactNode
}) {
  return (
    <code className={className} dir="ltr" lang="">
      {children}
    </code>
  )
}

const EXTERNAL_URL = /^https?:\/\//i

/** 外部のリンクは別のタブで開く。デスクトップ版は画面を外へ移らせないので、同じタブのままでは押しても開かない。 */
function LinkRenderer(props: MarkdownElementProps<'a'>) {
  const cleanProps = cleanMarkdownElementProps<'a'>(props)
  const { href, children, ...anchorProps } = cleanProps
  const newTabProps =
    href && EXTERNAL_URL.test(href) ? { target: '_blank', rel: 'noopener noreferrer' } : {}
  return (
    <a href={href} {...anchorProps} {...newTabProps}>
      {children}
    </a>
  )
}

function SpanRenderer(props: MarkdownElementProps<'span'>) {
  const cleanProps = cleanMarkdownElementProps<'span'>(props)
  const { className, ...spanProps } = cleanProps
  const isMath = className?.split(/\s+/).some((name) => name.startsWith('katex')) ?? false
  return (
    <span
      className={className}
      {...spanProps}
      dir={isMath ? 'ltr' : undefined}
      lang={isMath ? '' : undefined}
    />
  )
}

const DATA_IMAGE = /^data:image\//i

/** 画像の src は原稿に埋め込んだ data: の画像だけを残し、外を指すものは空にする。 */
const dataImagesOnlyUrlTransform: UrlTransform = (url, key, node) => {
  if (node.tagName !== 'img' || key !== 'src') return defaultUrlTransform(url)
  return DATA_IMAGE.test(url) ? url : ''
}

/** src を空にした画像は読み込まず、代わりの文字を出す。 */
function DataImageRenderer(props: MarkdownElementProps<'img'>) {
  const { src, alt, ...imgProps } = cleanMarkdownElementProps<'img'>(props)
  return src ? <img src={src} alt={alt} {...imgProps} /> : <span>{alt}</span>
}

type PageLinks = { count: number; jump: (page: number) => void }
type MarkdownRoot = Parameters<ReturnType<typeof rehypeKatex>>[0]
type MarkdownChild = NonNullable<ExtraProps['node']>['children'][number]

// 数式も code の段階で除外する。KaTeX の出力には手を加えない。
function pageLinks(count: number) {
  return () => (root: MarkdownRoot) => {
    function link(node: MarkdownChild): MarkdownChild[] {
      if (node.type === 'element' && !['code', 'pre', 'a'].includes(node.tagName)) {
        node.children = node.children.flatMap(link)
      }
      if (node.type !== 'text') return [node]
      const parts: MarkdownChild[] = []
      let from = 0
      for (const match of node.value.matchAll(/\bp\.(\d+)\b/g)) {
        const page = Number(match[1])
        if (page < 1 || page > count) continue
        parts.push(
          { type: 'text', value: node.value.slice(from, match.index) },
          {
            type: 'element',
            tagName: 'button',
            properties: { value: page },
            children: [{ type: 'text', value: match[0] }],
          }
        )
        from = match.index + match[0].length
      }
      if (!from) return [node]
      parts.push({ type: 'text', value: node.value.slice(from) })
      return parts
    }
    for (const child of root.children) if (child.type === 'element') link(child)
  }
}

/** チャットメッセージ用 Markdown レンダラー。dataImagesOnly なら外の画像を読み込まない。 */
export function ChatMarkdown({
  children,
  dataImagesOnly = false,
  pages,
}: Readonly<{
  children: string
  dataImagesOnly?: boolean
  /** 開いている教材で移動できるページ番号だけをボタンにする。 */
  pages?: PageLinks
}>) {
  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm, remarkMath]}
      rehypePlugins={pages ? [pageLinks(pages.count), rehypeKatex] : [rehypeKatex]}
      urlTransform={dataImagesOnly ? dataImagesOnlyUrlTransform : defaultUrlTransform}
      components={{
        ...(dataImagesOnly && { img: DataImageRenderer }),
        ...(pages && {
          button: ({ value, children }: ComponentProps<'button'>) => (
            <button
              type="button"
              className="group relative inline-flex items-center align-middle outline-none max-lg:after:absolute max-lg:after:inset-x-0 max-lg:after:top-1/2 max-lg:after:h-11 max-lg:after:-translate-y-1/2"
              dir="ltr"
              onClick={() => pages.jump(Number(value))}
            >
              <Badge
                variant="outline"
                className="h-4 px-2 py-0 tabular-nums transition-colors group-hover:bg-secondary group-focus-visible:border-ring group-focus-visible:ring-3 group-focus-visible:ring-ring/50"
              >
                {children}
              </Badge>
            </button>
          ),
        }),
        ...autoDirectionComponents,
        ...listDirectionComponents,
        blockquote: BlockquoteRenderer,
        a: LinkRenderer,
        span: SpanRenderer,
        code: InlineCodeRenderer,
        pre: PreRenderer,
        table: TableRenderer,
      }}
    >
      {children}
    </ReactMarkdown>
  )
}
