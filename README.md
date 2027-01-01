# open-quri

学習支援サービス Quri の一部を、オープンソースとして公開するリポジトリです。AI × 教育の実験的なアイディアを、誰でも手元で試せる状態にすることを目指します。

ライセンスは [Apache License 2.0](LICENSE) です。

## 課題での取り組み

教材を読んでいて分からない所があったら、その場で指して Quri に聞けるようにしました。文をなぞる、図を押す、ページを選ぶ、のどれかをするだけで、どこの話かが伝わります。

### 取り組んだテーマ

| テーマ | したこと |
|---|---|
| 1. 継続利用と学習体験（中心） | 教材を読む流れを切らずに質問できるようにした。説明の後には、教材の例で考える問いが 1 つ出る（例が見つからなければ出ない） |
| 2. 品質、速さ、費用 | 選んだ所について聞いたときと、見ているページの話だと分かったときは、そのページの文字と絵をはじめから AI に渡す。教材を検索するのは、それで足りないときだけになる |
| 3. 自分のテーマで学ぶ（入口だけ） | 自分で用意した PDF を教材にして、同じように質問できる |

### 追加した機能

| できること | 使い方 |
|---|---|
| 分からない文を聞く | PDF の文をなぞって「この文を聞く」を押す。何も書かずに送れる |
| 図、表、数式を聞く | 図を 1 回押して選び、そのまま送る。チャットを閉じているときは「選んだ所を聞く」を押す。一部だけなら「囲んで聞く」で囲む |
| ページの話をする | 何も選ばずに「このページは…」と書く。見ているページが伝わる。「ページ全体を選ぶ」でも聞ける |
| 分かったかを確かめる | 文、図、ページを選んで聞くと、説明の後に、教材の例で考える問いが出る（使える例があるとき）。答えなくてもよく、出さない設定もできる |
| PDF を教材にする | 索引を作ると、ページ番号付きで検索し、引用元のページを開ける |
| 手元の AI だけで動かす | Mac の oMLX を使うと、教材の検索も答えも Mac の中だけで処理する |

### 効果

改善の前と後に同じことを聞いて比べました。使ったのは Mac の中の AI と、講座のスライド 2 回分です。

| | 改善前 | 改善後 |
|---|---|---|
| 図や表の中の値を正しく答えた（12 問） | 1 | **11** |
| この説明だけで続きを読めそう（32 件。2 つの AI の判定） | 11、0 | **26、24** |
| 文の説明が終わるまで（中央値） | 41.8 秒 | **16.0 秒** |
| 説明 1 回で AI が読む量（中央値） | 17,686 トークン | **4,544 トークン** |
| 最初の字が出るまで（中央値） | **1.5 秒** | 9.1 秒 |

悪くなったのは最初の字です。同じ所について続けて聞くときは 2〜3 秒まで縮めましたが、1 つ目の説明はまだ 9 秒ほどかかります。目標、測り方、採らなかった形は [docs/evaluation.md](docs/evaluation.md) にあります。

### 起動の手順

元の手順との違いは、PDF の教材をそのまま索引にできることです。自作の教材（3 ページの PDF）を付けたので、手元に教材がなくても試せます。

Node.js 24、pnpm 10、uv と、AI の API キーを 1 つ用意します（[必要なもの](#必要なもの)）。コマンドはリポジトリの直下で実行します。

1. 依存を入れる。

   ```bash
   pnpm install
   ```

2. 設定のファイルを作る。

   ```bash
   cp apps/demo-api/.env.example apps/demo-api/.env
   ```

   `apps/demo-api/.env` を開いて `OPENAI_API_KEY` に値を入れ、付属の教材を使うための 1 行を足す。Gemini と、Mac で動く oMLX の書き方は、同じファイルのコメントにある。oMLX では、先にモデルを 2 つ用意する（[手順](apps/demo-api/README.md#omlxローカルで動かす)）。

   ```bash
   MATERIALS_DIR=../../.claude/skills/web-app-verification/fixtures
   ```

3. 教材の索引を作る。

   ```bash
   cd apps/demo-api
   uv run python scripts/build_index.py \
     --materials-dir ../../.claude/skills/web-app-verification/fixtures \
     --output data/index.sqlite
   cd ../..
   ```

   oMLX を使うときは、`--output` を `data/index.omlx.sqlite` にする。

4. 起動する。

   ```bash
   pnpm dev
   ```

   設定か索引が足りないと、AI につながらない画面だけのモードになる。足りない物は端末に出るので、直してから起動し直す。

5. http://localhost:5173 を開き、「コンピュータの仕組み」の教材「LRU で何を捨てるか」を選ぶ。文をなぞって「この文を聞く」を押し、そのまま送ると、説明が返る。

自分の PDF を使うときは、PDF と `manifest.json` を 1 つのフォルダに置きます（[書き方](apps/demo-api/README.md#教材索引indexsqliteの作り方)）。2 の `MATERIALS_DIR` と 3 の `--materials-dir` をそのフォルダの絶対パスに替え、索引を作り直して起動すると、`manifest.json` に書いたコースと教材の名前で出ます。

AI のキーがなくても、`pnpm dev:mock` で画面の動きを試せます。

### 元の open-quri からの主な変更点

- `packages/contracts`: 質問に、選んだ所（`focus`）と見ているページ（`location` の `page_number`）を付けられるようにした
- `packages/chat-core`: 選んだ文、図、ページごとの指示と、説明の後の問いを作る処理を足した
- `apps/demo-api`: PDF の索引作り、ページの絵の用意、見ているページの話かどうかの見分けを足した
- `packages/material-viewer`: 文、図、ページを選ぶ操作を足した。ページの多い PDF で白いままになる不具合と、拡大で見ていた所がずれる不具合を直した
- `apps/learning-app`: 選んだ所の札、教材の横での質問、問いの表示を足した
- `.claude/skills`: 本物のアプリで確かめる `web-app-verification` と、答えの質、時間、費用を測る `answer-evaluation` を足した

変更は機能ごとに [PR #1〜](https://github.com/tm6259wt/open-quri/pulls?q=is%3Apr+is%3Amerged) に分けてあります。

### 費用の試算

OpenAI の gpt-5.6-luna を使うとして、測った量に単価を掛けました。年に 20 万人が使うときの 1 か月の費用です。

| | 1 回 | 1 人が年 4 回聞く | 1 人が年 50 回聞く |
|---|---|---|---|
| 改善前の説明 | 0.85 円 | 5.8 万円 | 71 万円 |
| 改善後の説明 | 0.27 円 | 1.8 万円 | 23 万円 |
| 改善後の説明と、その後の問い | 1.68 円 | 11 万円 | 140 万円 |

年 4 回は、公開されている利用者数と発話数から出した、いまの本番の使われ方です。説明だけなら改善前の 3 分の 1 になり、問いも出すと 2 倍になります。数の出し方と、ほかの使われ方は [docs/evaluation.md](docs/evaluation.md#費用の試算) にあります。

### 使ったライブラリ、データ、ライセンス

| 足した物 | 使い道 | ライセンス |
|---|---|---|
| [pypdfium2](https://github.com/pypdfium2-team/pypdfium2) | PDF の文字の取り出しと、ページの絵 | Apache-2.0 または BSD-3-Clause（PDFium などの同梱物はそれぞれのライセンス） |
| [Pillow](https://github.com/python-pillow/Pillow) | ページの絵の加工 | MIT-CMU |
| [ReportLab](https://www.reportlab.com/)（テストだけ） | テスト用の PDF を作る | BSD |

確かめるときは、手元の AI として [Muse-Glimmer-1.5-30B](https://huggingface.co/meta-models/Muse-Glimmer-1.5-30B)（説明。Apache-2.0 と Meta の利用ポリシー）と [EmbeddingGemma 2](https://ai.google.dev/gemma/docs/embeddinggemma/model_card_2)（検索。Apache-2.0 と Gemma の禁止事項）を [oMLX](https://github.com/jundot/omlx) で動かしました。どちらもこのリポジトリには入っていません。

付属の教材「LRU で何を捨てるか」は自作です。文字には Noto Sans CJK JP（SIL Open Font License 1.1）を使いました。講義の資料と、そこから作った索引は入れていません。

### アピールポイント

- **読む流れを切らない。** 文を写す、ページ番号を書く、図を言葉で説明する、という手間をなくした
- **効いたかどうかを、作り手の印象で決めない。** 目標の線を測る前に決め、どちらの版の返事かを伏せて 2 つの AI に見てもらった。悪くなった所も同じ表に載せた
- **誰でも測り直せる形で残した。** 質問から判定、費用までを 1 つのスキルにし、自作の教材で試せる

## いま動かせるもの

1. **モックモード**: 受講者向け SPA **learning-app** を MSW のモックだけで単体起動。バックエンド・LLM の API キー・認証（Auth0）はいずれも不要
2. **RAG agent モード**: 単体で動く RAG agent（`apps/demo-api`）に learning-app を接続し、教材のローカル検索つきチャットを体験。OpenAI、Gemini（Google AI Studio の無料枠も利用可）、[oMLX（ローカル）](apps/demo-api/README.md#omlxローカルで動かす) から選べます

```
apps/
  learning-app/     # 受講者向け React SPA
  demo-api/         # 単体で動く RAG agent（FastAPI + sqlite ローカル検索）
  desktop/          # デスクトップアプリの試作（検証用。製品のコードではない）
packages/
  ui/                          # @quri/ui            共有 UI コンポーネント
  material-viewer/             # @quri/material-viewer 教材ビューア（PDF / ipynb）
  auth-react/                  # @quri/auth-react    ログイン（useAuth()。Auth0 / 汎用 OIDC）
  contracts/                   # @quri/contracts     受講者向け API 契約
  eslint-config/               # @quri/eslint-config ESLint の共通設定
  chat-core/                   # quri-chat-core      chat ドメイン + RAG チャットエンジン（Python）
  chat-presentation-adapters/  # quri-chat-presentation-adapters chat のイベントを SSE の形式に変換する（Python）
  primitives/                  # quri-primitives     ドメインの基本型（Python）
  ruff-config/                 # quri-ruff-config    ruff の共通設定（Python）
  ast-grep-rules/              # quri-ast-grep-rules ESLint と ruff にない自作の lint ルール（ast-grep・Python）
```

## 必要なもの

- Node.js 24（`.nvmrc` 参照）
- pnpm 10（`packageManager` でピン留め済み）
- （demo-api モードのみ）[uv](https://docs.astral.sh/uv/) 0.12.10 以降と、OpenAI、Gemini、oMLX のいずれかの API キー（oMLX は接続先も必要）

## 起動

```bash
pnpm install
pnpm dev            # http://localhost:5173
```

`pnpm dev` は demo-api の前提（uv / `LLM_PROVIDER` に対応する接続設定 / ANSWER_AGENT_MODEL_NAME / 教材索引）が揃っていれば **demo-api + learning-app を同時起動**し、揃っていなければ案内を表示して **MSW モックモード**で起動します。設定は demo-api 自身の設定の読み込みで確かめるので、`apps/demo-api/.env` はサーバと同じ書き方（行末コメントなど）で読まれます。モックモードを明示するには `pnpm dev:mock` を使います。

demo-api モードのセットアップ（環境変数・教材索引の作り方・教材の差し替え）は [`apps/demo-api/README.md`](apps/demo-api/README.md) を参照してください。

### Gemini（無料枠）で動かす

OpenAI のキーがなくても、Google AI Studio の無料枠の Gemini API キーだけで demo-api モードを動かせます。
`apps/demo-api/.env` に次を書き、Gemini の埋め込みで作った教材索引を `apps/demo-api/data/index.sqlite` に置いてから
`pnpm dev` を実行します。

```bash
# apps/demo-api/.env
LLM_PROVIDER=gemini
GEMINI_API_KEY=...                            # 環境変数で渡しているなら書かなくてよい
ANSWER_AGENT_MODEL_NAME=gemini-3.5-flash-lite
```

1 つの質問で Gemini を複数回呼ぶため、無料枠の 1 分あたりの上限にすぐ達します。チャットに
「AIの応答を生成できませんでした。しばらくしてからもう一度お試しください。」と出たら、1 分ほど待ってから送り直してください。
索引の作り方と、上限に達したときの詳しい対処は [`apps/demo-api/README.md` の「Gemini（無料枠）で動かす」](apps/demo-api/README.md#gemini無料枠で動かす)を参照してください。

> [!NOTE]
> 講義の教材は同梱していません（動作確認用の自作の PDF は、上の[起動の手順](#起動の手順)で使えます）。`apps/demo-api/README.md` の手順で索引（`index.sqlite`）を生成するか、
> 配布された `index.sqlite` と教材ファイルを受け取った場合は `apps/demo-api/README.md` の
> 「配布された教材索引（index.sqlite）を使う」に従って配置してください。

`pnpm dev` で起動した demo-api は、`apps/demo-api/src` と `packages/chat-core/src` のファイルを保存すると自動で再起動します（数秒）。

## GitHub Codespaces で動かす

手元に Node.js・pnpm・uv を入れずに、ブラウザだけで demo-api と learning-app を動かせます。Codespace を作ると、`.devcontainer/` の設定で Node.js 24・pnpm 10・uv と依存が入ります。

Codespace を作ってから最初の質問を送るまで、**約 5 分** かかります（2-core のマシン、プリビルドなしで実測）。

| 区間 | 時間 |
|------|------|
| 作成から、ブラウザで VS Code が開くまで | 約 2 分 |
| 教材索引を置いて展開するまで | 約 1 分 |
| `pnpm dev` を実行してから、ブラウザで learning-app が開けるまで | 約 2 分 |

実測には `.md` 1 件の小さな教材索引を使いました。配布される索引や教材ファイルが大きいときは、アップロードの分だけ長くなります。

### 1. API キーを Codespaces のシークレットに登録する

API キーはコードやファイルに書かず、Codespaces のシークレットとして渡します。Codespace を作る **前に** 登録してください（作った後に登録したときは、Codespace の停止と再開が要ります）。

1. GitHub の [Settings → Codespaces](https://github.com/settings/codespaces) の「Secrets」で「New secret」を押す
2. 次の 2 つを登録し、それぞれ「Repository access」でこのリポジトリを選ぶ

| 名前 | 値 |
|------|-----|
| `OPENAI_API_KEY` | OpenAI API キー |
| `ANSWER_AGENT_MODEL_NAME` | 応答に使うモデル名（例: `gpt-5.6-luna`） |

リポジトリの「Code → Codespaces → … → New with options」から作る場合は、作成画面の「Recommended secrets」でも入力できます。

### 2. Codespace を作る

リポジトリの「Code → Codespaces → Create codespace on main」を押します。ブラウザに VS Code が開き、続けて依存のインストールが走ります。ターミナルにプロンプトが戻るまで待ってください。

### 3. 教材索引と教材ファイルを置く

配布された `data/` ディレクトリを、左のエクスプローラーの `apps/demo-api/` にドラッグ＆ドロップします。置き終えると次の形になります（`apps/demo-api/data/` は `.gitignore` 済みで、コミットされません）。

```
apps/demo-api/data/
├── index.sqlite
└── materials/
```

zip で配られた場合は、zip を `apps/demo-api/` にドロップしてから、ターミナルで展開します。

```bash
cd apps/demo-api && python -m zipfile -e data.zip . && cd -
```

### 4. 起動する

```bash
pnpm dev
```

`learning-app は https://<codespace 名>-5173.app.github.dev で開きます` と表示され、ブラウザの新しいタブで learning-app が開きます。開かないときは、下のパネルの「ポート」タブで 5173 の地球儀のアイコンを押します。

- ブラウザが開くのは learning-app（5173）だけです。API と教材ファイルは learning-app の dev サーバーが demo-api（8001）へ中継するので、どちらのポートも「プライベート」のままで動きます。公開に変える必要はありません
- この中継は、ブラウザで開いた Codespace で使う前提です。VS Code のデスクトップ版から Codespace につないだ場合は動きません

### 5. システムプロンプトを書き換える

システムプロンプトは `pydantic_ai_engine.py` の `_ANSWER_RULES` です。`pnpm dev` を動かしているのとは別のターミナルで、次のコマンドを実行するとエディターで開きます（ターミナルは、パネルの「＋」で増やせます）。

```bash
code packages/chat-core/src/quri_chat_core/infrastructure/pydantic_ai_engine.py
```

`_ANSWER_RULES = (` の下に、1 行ずつ `"...\n"` の形で指示が並んでいます。たとえば 1 行目の下に次の 1 行を足すと、回答の最後に確認の問題がつくようになります。

```python
_ANSWER_RULES = (
    "You are an educational assistant. Answer students' questions carefully.\n"
    "Always end your answer with one short quiz question to check the student's understanding.\n"
    ...
```

保存すると demo-api が自動で再起動し（ターミナルに `Reloading...` と出ます）、次の質問から新しいプロンプトで答えます。learning-app の再読み込みや `pnpm dev` のやり直しは要りません。

### 6. 回答までの流れ（トレース）を読む

Codespaces では `QURI_TRACE=1` にしてあり、質問を送るたびに、`pnpm dev` のターミナルに `--- trace ---` から `--- end trace ---` までのまとまりが出ます。AI が呼んだ検索のツールと返ったチャンク、AI が根拠として申告したチャンクと、アプリが引用から外したチャンクとその理由が読めます。

同じ中身は `apps/demo-api/data/traces.jsonl` に 1 回の質問につき 1 行で残ります。システムプロンプトを書き換えると `[versions]` の `prompt=` の値が変わるので、書き換えの前後の回答を見比べられます。読み方と `jq` での集計の例は [`apps/demo-api/README.md`](apps/demo-api/README.md) の「トレースを読む」を参照してください。

### うまくいかないとき

| 症状 | 対処 |
|------|------|
| `pnpm dev` が「MSW モックモードで起動します」と表示する | 表示された不足を解消して `pnpm dev` をやり直す。シークレットを Codespace を作った後に登録したときは、Codespace を停止して再開する。急ぐときは `apps/demo-api/.env` に `OPENAI_API_KEY=...` と `ANSWER_AGENT_MODEL_NAME=...` を書いてもよい（`.gitignore` 済み） |
| `Port 5173 is already in use` で止まる | 前の `pnpm dev` が残っている。そのターミナルが残っていれば Ctrl+C で止める。見つからなければ、下の「残った `pnpm dev` を止める」の手順で止めてからやり直す |
| 質問を送るとエラーになる | ターミナルの demo-api のログを見る。API キーの誤りやモデル名の誤りが多い。モデルによっては動かないことがあるので、まず `ANSWER_AGENT_MODEL_NAME` を既定の `gpt-5.6-luna` にして試す |
| 教材を開くと 404 になる | `apps/demo-api/data/materials/` のファイル名が索引と一致しているか確かめる（[`apps/demo-api/README.md`](apps/demo-api/README.md) を参照） |
| 「教材索引のスキーマバージョンが一致しません」で起動しない | このリポジトリの版に合う `index.sqlite` を配布元から取り直す |

#### 残った `pnpm dev` を止める

learning-app（5173）と demo-api（8001）で待っているプロセスを探し、その pid を止めます（`pkill -f "vite --port 5173"` では、プロセスのコマンド名が一致せず止まりません）。

```bash
ss -ltnp | grep -E ':(5173|8001) '
# LISTEN ... 127.0.0.1:5173 ... users:(("node",pid=1234,fd=23))
kill 1234   # 表示された pid に置き換える
```

## 動作確認用のサンプル教材（モックモード）

MSW モックモードで教材ビューア（PDF / Jupyter Notebook）を手元で確認するには、**任意の** PDF / ipynb を以下の名前で配置してください。モックハンドラがこれらを教材の中身として参照します。

| 配置先 | 用途 |
|--------|------|
| `apps/learning-app/public/sample_portrait.pdf` | 縦向きの PDF 教材 |
| `apps/learning-app/public/sample_landscape.pdf` | 横向きの PDF 教材（講義スライド等） |
| `apps/learning-app/public/sample_notebook.ipynb` | 演習ノートブック |

権利保護のためサンプル教材はリポジトリに同梱していません。これらのパスは `.gitignore` で除外済みなので、配置したファイルがコミットされることはありません。未配置の場合は教材ビューアがファイルを読み込めず 404 になりますが、それ以外の機能は問題なく動作します。

## テスト / Lint

```bash
pnpm test           # 各ワークスペースの単体テスト
pnpm lint           # TypeScript の各パッケージの ESLint
pnpm format         # Prettier
```

Python のパッケージ（`packages/` と `apps/` の下で `pyproject.toml` を持つもの）は、ルートの `pyproject.toml` で 1 つの [uv workspace](https://docs.astral.sh/uv/concepts/projects/workspaces/) にまとめ、外部の依存の版を ルートの `uv.lock` 1 つで固定しています。テストと lint は、パッケージのディレクトリで流します。

```bash
cd packages/chat-core
uv sync --all-extras   # このパッケージとそれが使う依存だけを、ルートの .venv に入れる
uv run pytest
uv run ruff check . && uv run ruff format --check .
```

- `.venv` はルートの 1 つを共有します。別のパッケージのディレクトリで `uv sync` すると、そのパッケージの依存に入れ替わります。すべてのパッケージの依存を入れるには、ルートで `uv sync --all-packages --all-extras` を流します
- 依存を足したり上げたりしたら、`uv lock` でルートの `uv.lock` を更新します。パッケージ間の依存は `tool.uv.sources` の `workspace = true` で指します

ESLint と ruff にない自作のルール（Python の複数行コメントの禁止など）は、PR で追加した行だけを検査します。使い方は [`packages/ast-grep-rules/README.md`](packages/ast-grep-rules/README.md) を参照してください。

## 貢献・脆弱性の報告

- 現在、メンテナー以外からの Pull Request は受け付けていません。提案やバグ報告は Issue で受け付けています。詳しくは [CONTRIBUTING.md](CONTRIBUTING.md) を参照してください。
- 脆弱性は公開の Issue には書かず、[SECURITY.md](SECURITY.md) の手順で非公開で報告してください。

## 開発上の注意

- このリポジトリは一般公開されています。**秘密情報（API キー・トークン・本番のホスト名やバケット名など）は一切コミットしないでください。**
- API 契約は受講者向けの必要最小限のみを公開します。非公開エンドポイントの形状を持ち込まないでください。
- 何を誰から守り、何は守らないかは [脅威モデル](docs/threat-model.md) を参照してください。対策を足すときや、脆弱性の指摘を判断するときの前提です。
- 教材のドキュメント（多言語教材）の契約の意味は [多言語教材の公開契約](docs/multilingual-materials-contract.md) を参照してください。
- Claude Code / Codex の共通設定を変更する場合は、[AI agent 設定の SSOT](docs/agent-configuration.md)を参照してください。

## ライセンス

[Apache License 2.0](LICENSE) で公開しています。著作権表示は [NOTICE](NOTICE) を参照してください。
