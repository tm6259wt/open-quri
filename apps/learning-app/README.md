# learning-app

学習者向け React UI。

## 起動モード

learning-app は環境変数から接続先を解決します（`src/lib/apiMode.ts` の `resolveApiMode()`）。

| モード | 条件 | 接続先 |
|--------|------|--------|
| **mock** | `VITE_API_BASE_URL` 未設定 | MSW モック（バックエンド不要） |
| **oidc** | `VITE_API_BASE_URL` 設定 + OIDC 変数（`VITE_OIDC_*`）が 1 つでもある | 汎用 OIDC（例: WorkOS AuthKit）のトークンで保護された API |
| **auth0** | `VITE_API_BASE_URL` 設定 + OIDC 変数なし + Auth0 変数（`VITE_AUTH0_*`）が 1 つでもある | Auth0 で保護された本番 API |
| **local** | `VITE_API_BASE_URL` 設定 + OIDC 変数・Auth0 変数がすべて未設定 | `apps/demo-api`（認証なし・ローカル RAG agent） |

上から順に判定し、OIDC 変数は Auth0 変数より優先します。認証の変数が 1 つでもあれば認証つきのモードになり、
必要な変数がそろっていなければ、欠けた変数名を示して起動時に止まります（設定漏れを local モードとして黙って動かさないため）。
設定例は [`.env.example`](.env.example) を参照してください。

### モックモード（バックエンド不要）

```bash
pnpm dev          # http://localhost:5173（VITE_API_BASE_URL 未設定なら MSW モック）
```

「LRU で何を捨てるか」の 2 ページ目を開き、何も選ばずに「このページは何の話ですか？」と送ります。
「p.2 を見ています」の番号を質問に添えます。モックは「このページ」「この図」「ここ」を含む質問にだけページを付けて答えます。
質問の上の「p.2」を押すと、2 ページ目に戻って枠が付きます。自動でページが付いたときは説明のあとに問いが出ません。
「×」でページを伝えるのをやめられます。別の教材を開いても設定は続き、再読み込みで元に戻ります。

「ページ全体を選ぶ」を押すと、別のページに移っても選んだページについて質問できます。
最初の 1 回は空のまま送れます。同じページを選び直すと、もう一度空で送れます。
文や選んだ所、ページ全体を選ぶと、質問には選んだ対象だけを付けます。札の画像は送りません。

3 ページ目で文を選び、「この文を聞く」から送信します。
図、表、数式はそのまま押して選べます。2 ページ目の図を押すと、図全体に枠が付きます。
チャットを閉じているときは、枠を確かめてから「選んだ所を聞く」を押します。× や Esc で選択を外せます。
図の一部だけを聞くには、「囲んで聞く」を押し、「C 5 時間前」をマウスや指、ペンで囲みます。
狭い画面ではペンのアイコンだけが出ます。Esc か、もう一度ボタンを押すと中止できます。
入力欄の上に切り抜きと「p.2」が出たら、何も書かずに送れます。同じ図を選び直すと、もう一度空で送れます。別の場所や文を選ぶと、札が入れ替わります。
質問の上の切り抜きを押すと、選んだ所に戻ります。切り抜きは画面のメモリにだけ残し、質問にはページ番号と範囲を付けます。
保存した会話を再読み込みすると、切り抜きの代わりに「p.2 選んだ所」が出ます。モックの会話は再読み込みで消えます。

説明のあとに「教材の例で考えてみる」が出たら、入力欄から質問を続けられます。
「スキップ」で問いをたたみ、「もう一度見る」で開き直せます。
1 ページ目の文を選ぶと、問いが出ない場合を試せます。
「チャットの設定」で「説明のあとに問いを出す」をオフにしても、文やページ全体を選んだり、図を選んだりして質問できます。
作成中の問いは取り消され、すでに届いた問いは残ります。設定はこの端末のすべての教材に適用されます。
オンに戻すと、次に新しく選んだ文、選んだ所、ページ全体の説明から問いが出ます。

### ローカル demo-api モード（open-quri の RAG agent に接続）

`apps/demo-api` を配布索引（`index.sqlite`）で起動したうえで、learning-app を
`VITE_API_BASE_URL=http://localhost:8001`・OIDC 変数と Auth0 変数なしで起動します。

いちばん簡単なのはリポジトリルートの `pnpm dev` です。demo-api の前提が揃っていれば
demo-api と learning-app を同時起動し、ローカル demo-api モードで繋ぎます（全体像はルートの
[`README.md`](../../README.md)、demo-api 側の手順・接続要点は
[`apps/demo-api/README.md`](../demo-api/README.md) を参照）。

learning-app だけを手動で起動する場合:

```bash
# apps/demo-api を別ターミナルで起動済みにしておく
VITE_API_BASE_URL=http://localhost:8001 pnpm dev   # http://localhost:5173
```

> [!NOTE]
> `.env.local` に `VITE_OIDC_*` が残っていると oidc モード、`VITE_AUTH0_*` が残っていると auth0 モードに切り替わります。
> ローカル demo-api モードでは OIDC 変数と Auth0 変数をすべて空にしてください。
> クイズ・講師質問インボックス・推薦トピックは demo-api 側で未提供のため、その導線のみ無効化（空表示 / pill 非表示）されます。

## コードの置き場所と依存の向き

上の層は下の層を読めますが、下の層から上の層は読めません。同じ層の機能どうしも読み合いません。この向きは `eslint.config.js` で止めています。

```mermaid
flowchart TD
  app["app（組み立ての起点）"]
  shells["shells（Web 版・デスクトップ版の配置）"]
  pages["pages（ページ）"]
  screen["components/screen・material・schedule（見た目）"]
  subgraph features["features（機能どうしは読まない）"]
    chat
    course
    navigation
    others["changelog など"]
  end
  parts["components/ui・layout・artifact（部品と枠）"]
  base["lib・stores・i18n"]
  app --> shells
  app --> pages
  shells --> features
  pages --> screen
  pages --> features
  screen --> features
  features --> parts
  parts --> base
```

- `pages`・`shells`・`mocks`・`test` を読めるのは `app` だけです。
- `components/ui`・`components/layout`・`components/artifact`（教材の種類ごとの機能が使う欄の見た目）は機能を読みません。`components/screen`（と、複数の画面で使う見た目だけの部品の `components/material`・`components/schedule`）は機能の部品を組み合わせてよい層です。
- 層や機能をまたぐ import は `@/` で書きます（相対パスで層をまたぐと lint で止まります）。
- `shared`・`common`・`misc`・`helpers` のような、中身を言わない名前のフォルダは作りません。
- stories とテストは、部品を見せたり試したりするために層をまたいでかまいません。

機能をまたぐ用事は、上の層で組み合わせます。

| 用事 | 組み合わせる場所 | 形 |
| --- | --- | --- |
| 出典のプレビュー（チャットの回答から教材を開く） | `pages`（`ChatPage`・`MaterialPage`） | `chat` の出典のプレビューに、`course` の `MaterialPreview` を差し込む |
| サイドバーの名前の変更と変更履歴の未読 | `shells` | `navigation` の `<Sidebar />` に、`chat` の名前の変更と `changelog` の入口を渡す |
| サイドバーのプロジェクトの一覧（デスクトップ版だけ） | `shells/desktop`（`DesktopShell`） | `navigation` の `<Sidebar />` に、`projects` の一覧と画面への遷移を渡す |
| チャットのツールの記録からプロジェクトを開く・一覧を読み直す（デスクトップ版だけ） | `shells/desktop`（`useDesktopPlatform`） | `lib/platform` の操作として、`projects` の読み直しと画面への遷移を渡す |
| チャットの中のプロジェクトの提案（デスクトップ版だけ） | `shells/desktop`（`useDesktopPlatform`） | `lib/platform` の部品として、`projects` の `<ProjectProposal />` を渡す |
| プロジェクトの中でチャットを始める（デスクトップ版だけ） | `pages`（`ProjectPage`） | `projects` で会話を作り、`chat` で最初の質問を送る |

## Google Analytics

production / staging 環境で Google Analytics 4 (gtag.js) を読み込む。本セクションは **コードを書く時の参照** をまとめる。GA4 property / Admin 操作 / staging 検証手順 / カスタムディメンション登録などの**運用情報は [`docs/runbooks/learning-app-ga4-operations.md`](../../docs/runbooks/learning-app-ga4-operations.md)** にある。設計判断は [ADR](../../docs/stories/20260511T1914_adr_learning-app-analytics-events.md) を参照。

### 環境変数

| 環境変数 | 用途 | 設定先 |
|----------|------|--------|
| `VITE_GA_MEASUREMENT_ID` | GA4 Measurement ID（`G-XXXXXXX`） | CI/CD では SSM Parameter Store `/quri/<env>/deploy-config` からデプロイスクリプトが注入する（GA Measurement ID は HTML に露出する公開値のため Secret 化不要） |

### 挙動

- `import.meta.env.PROD === true` かつ `VITE_GA_MEASUREMENT_ID` が設定されている場合のみ `https://www.googletagmanager.com/gtag/js?id=...` を読み込む
- 開発モード (`pnpm dev`) / テスト (`vitest`) では読み込まない
- Measurement ID 未設定の場合は読み込まずに無視する（console error は出さない）
- `page_view` は GA4 property の Enhanced Measurement が自動送信する。アプリ側からは送らない (二重計測防止)。Admin で OFF にしないこと(詳細は runbook)

実装: `src/lib/analytics.ts`。

ローカルで GA 読み込みを試したい場合は `apps/learning-app/.env.local` に `VITE_GA_MEASUREMENT_ID` を設定して `pnpm build && pnpm preview` を実行する（`pnpm dev` では `PROD` が false のため読み込まれない）。

### `trackEvent()` の使い方

カスタムイベントは必ず `src/lib/analytics.ts` の `trackEvent()` を経由して送信する。`window.gtag` を各画面から直接呼び出してはならない。

```ts
import { trackEvent } from '@/lib/analytics'

trackEvent('material_view', {
  screen_name: 'material_detail',
  material_id: material.id,
  material_title: material.title,
  course_slug: courseSlug,
  document_type: 'file',
})
```

`trackEvent()` は以下の条件がひとつでも満たされない場合に no-op となる。

- `import.meta.env.PROD === true`
- `VITE_GA_MEASUREMENT_ID` が設定されている
- `window.gtag` が初期化済み

#### 送信するイベント一覧

| イベント名 | 用途 |
|---|---|
| `material_view` | 教材詳細画面 (`MaterialPage`) で教材を内部ビューアで閲覧した時 |
| `material_link_open` | 外部リンク教材をクリックして開こうとした時 |
| `chat_message_send` | AI チャットでメッセージを送信した時。教材ページでは、選んだ文の有無を `has_passage`、選んだ所の有無を `has_region`、ページ全体の選択を `has_page`、表示中のページを添えたかを `has_page_in_view` で記録する。文や位置、画像は記録しない |
| `passage_question_shown` | 教材で選んだ文、選んだ所、ページ全体の説明に、新しい問いが届いた時。教材 ID と講座の slug だけを記録する |
| `passage_question_skipped` | 教材の問いをスキップした時。教材 ID と講座の slug だけを記録する |
| `quiz_start` | 理解度チェックを開始した時 |
| `quiz_answer` | 理解度チェックで問に回答またはスキップした時 |
| `quiz_submit` | 理解度チェックの回答をサーバーへ提出し成功した時 |
| `note_create` | 教材閲覧ページで付箋を作成できた時（`material_type` は `pdf` または `notebook`、`has_page` は PDF のページを記録したか） |
| `note_page_jump` | 付箋のページ表示を押して、ビューアがそのページへ移動できた時 |

#### 自動付与される共通パラメータ

すべてのイベントに以下が付与される。呼び出し元で指定する必要はない。

| パラメータ | 値 |
|---|---|
| `app_name` | `"learning-app"` |
| `event_version` | `1` |
| `page_location` | `window.location.href` |
| `page_path` | `window.location.pathname + window.location.search` |

#### 相関 ID（`*_correlation_id`）の扱い

DB に発番される実 ID（`thread_id`, `session_id` 等）と区別するため、フロントエンドが発行する ID には `_correlation_id` サフィックスを使う（ADR 決定 9 参照）。

- `thread_correlation_id`: 新規スレッドの `chat_message_send` でのみ送信。値は `useChatStream.sendMessage()` が返す `requestToken`。既存スレッドでは `thread_id`（実 ID）のみを送り、両者は **排他的に送る**。
- `quiz_session_correlation_id`: `quiz_start` / `quiz_answer` / `quiz_submit` の全てで送信。受験開始時にフロントエンドで `crypto.randomUUID()` により発行し、リセット・再受験時に再生成する。

GA4 / BigQuery 側でのスレッド軸集計は `COALESCE(thread_id, thread_correlation_id)` を使う。

#### センシティブ情報の非送信ポリシー

以下は絶対に GA4 へ送信しない。

- 外部リンク URL
- チャット本文・教材本文・付箋の本文・理解度チェックの問題文・回答内容本文・正誤詳細
- 氏名・メールアドレス・学籍番号
- Auth0 `sub` などのユーザー識別子

## Storybook

UIコンポーネントと画面のカタログ。新しい UI は、原則としてここで見られるようにする。デザインシステム（`docs/design-system/`）準拠のスタイルを視覚的に確認できる。

```bash
pnpm storybook   # http://localhost:6006
```

デスクトップアプリの設定画面と準備画面は `Components/desktop-setup` にある。

公開しているカタログ:

| 対象 | URL | 更新 |
|------|------|------|
| main | https://matsuolab.github.io/open-quri/ | learning-app か依存するパッケージが main で変わるたび |
| 画面に出るものを変えた PR（Draft を含む） | `https://matsuolab.github.io/open-quri/pr-<番号>/` | PR を更新するたび。マージするか閉じると削除（コンフリクトのある PR を閉じたときは、次の公開か毎晩の片付けで削除） |

- PR の結果は、公開が終わると PR のコメントに出る。追加・更新したストーリーと、使っている部品が変わったコンポーネントへ直接リンクし、変えたのにどのストーリーにも出てこないコンポーネントを警告する。fork と dependabot の PR は公開しない
- GitHub Pages の上限は 1 GB。達しているときは公開せず、プレビューのある PR をコメントに古い順で並べる
- ビルドは [`storybook-build.yml`](../../.github/workflows/storybook-build.yml)、公開は [`storybook-pages.yml`](../../.github/workflows/storybook-pages.yml) が行う。公開は main の内容で動くので、公開の手順を変えた PR では、その変更はマージするまで効かない

Storybook 10.3+ では MCP サーバーも同時に立ち上がる。エンドポイントは `http://localhost:6006/mcp`。

チーム共有設定:

- Claude Code: ルート [`.mcp.json`](../../.mcp.json)
- Codex: ルート [`.codex/config.toml`](../../.codex/config.toml)
- MCP 名: `learning-app-storybook`

利用の基本:

- Storybook を起動した状態で MCP を使う
- UI 実装前に `list-all-documentation` / `get-documentation` で既存コンポーネントを確認する
- story の更新前に `get-storybook-story-instructions` を参照する

### play function のテスト

story の play function は、CI と同じく Chromium で実行する。hover・見切れ・フォーカス・要素の位置など、jsdom ではレイアウトが計算されず確かめられない振る舞いはここで検証する。

```bash
pnpm exec playwright install chromium   # 初回のみ
pnpm test:storybook
```

`pnpm test` / `pnpm test:coverage` は jsdom の単体テスト（Vitest の `unit` project）だけを実行し、story は含まない。

ストーリーの配置:

| 対象 | パス |
|------|------|
| `@quri/ui` 準拠コンポーネント | `src/stories/ui/*.stories.tsx` |
| 共有コンポーネント | `src/components/*.stories.tsx` |
| Feature コンポーネント | `src/features/*/components/*.stories.tsx` |

## Vite

React + TypeScript + Vite で構成。

## React Compiler

The React Compiler is not enabled on this template because of its impact on dev & build performances. To add it, see [this documentation](https://react.dev/learn/react-compiler/installation).

## Expanding the ESLint configuration

If you are developing a production application, we recommend updating the configuration to enable type-aware lint rules:

```js
export default defineConfig([
  globalIgnores(['dist']),
  {
    files: ['**/*.{ts,tsx}'],
    extends: [
      // Other configs...

      // Remove tseslint.configs.recommended and replace with this
      tseslint.configs.recommendedTypeChecked,
      // Alternatively, use this for stricter rules
      tseslint.configs.strictTypeChecked,
      // Optionally, add this for stylistic rules
      tseslint.configs.stylisticTypeChecked,

      // Other configs...
    ],
    languageOptions: {
      parserOptions: {
        project: ['./tsconfig.node.json', './tsconfig.app.json'],
        tsconfigRootDir: import.meta.dirname,
      },
      // other options...
    },
  },
])
```

You can also install [eslint-plugin-react-x](https://github.com/Rel1cx/eslint-react/tree/main/packages/plugins/eslint-plugin-react-x) and [eslint-plugin-react-dom](https://github.com/Rel1cx/eslint-react/tree/main/packages/plugins/eslint-plugin-react-dom) for React-specific lint rules:

```js
// eslint.config.js
import reactX from 'eslint-plugin-react-x'
import reactDom from 'eslint-plugin-react-dom'

export default defineConfig([
  globalIgnores(['dist']),
  {
    files: ['**/*.{ts,tsx}'],
    extends: [
      // Other configs...
      // Enable lint rules for React
      reactX.configs['recommended-typescript'],
      // Enable lint rules for React DOM
      reactDom.configs.recommended,
    ],
    languageOptions: {
      parserOptions: {
        project: ['./tsconfig.node.json', './tsconfig.app.json'],
        tsconfigRootDir: import.meta.dirname,
      },
      // other options...
    },
  },
])
```
