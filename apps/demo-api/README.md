# Quri Demo API

learning-app の動作確認用の簡易 API サーバ（受講者向け契約サブセット準拠・FastAPI）です。
教材の事前索引（`index.sqlite`）に対するローカル検索（キーワード + ベクトル）つきの
RAG チャットを、単体で動く形で提供します。

- 検索エンジン本体: [`packages/chat-core`](../../packages/chat-core)（`quri-chat-core`）
- 検索の実装: sqlite による `Retriever` 実装（このアプリの `src/infrastructure/retrieval/`）

## 必要なもの

- [uv](https://docs.astral.sh/uv/) 0.12.10 以降（`pnpm dev` の事前チェックは `uv run --no-build` で動かす。古い uv では
  チェックが失敗して MSW モックモードで起動するので、`uv self update` で更新する）
- チャット応答とクエリ埋め込みに使う提供元を 1 つ選ぶ
  - OpenAI API キー（`LLM_PROVIDER=openai`。既定）
  - Gemini API キー（`LLM_PROVIDER=gemini`。[Google AI Studio](https://aistudio.google.com/apikey) の無料枠でよい。
    [Gemini（無料枠）で動かす](#gemini無料枠で動かす)を参照）
  - [oMLX（ローカル）](#omlxローカルで動かす) の接続先と API キー（`LLM_PROVIDER=omlx`）

## セットアップ

```bash
cd apps/demo-api
uv sync --all-extras
```

## サーバの起動

教材索引（後述）を用意したうえで、環境変数を設定して起動します。

```bash
# .env または環境変数で設定
LLM_PROVIDER=openai                    # 既定値（openai、gemini、omlx。チャット応答とクエリ埋め込みの提供元）
OPENAI_API_KEY=sk-...                  # LLM_PROVIDER=openai のとき必須
GEMINI_API_KEY=...                     # LLM_PROVIDER=gemini のとき必須
OMLX_BASE_URL=http://host.docker.internal:18080/v1  # LLM_PROVIDER=omlx のとき必須
OMLX_API_KEY=...                       # LLM_PROVIDER=omlx のとき必須
ANSWER_AGENT_MODEL_NAME=gpt-5.6-luna   # 必須（LLM_PROVIDER のモデル名。Gemini なら例: gemini-3.5-flash-lite）
INDEX_DB_PATH=data/index.sqlite        # 既定値
CHAT_DB_PATH=data/chat.sqlite          # 既定値（gitignore 済み・使い捨て）
MATERIALS_DIR=data/materials           # 既定値（教材ファイルの静的配信元）
PUBLIC_BASE_URL=http://localhost:8001  # 既定値（教材ファイルの配信 URL に使う）
CORS_ORIGINS=http://localhost:5173     # 既定値（learning-app の dev サーバ origin。複数はカンマ区切り）
PASSAGE_HELP_ENABLED=true              # 既定値（公開 PDF で選んだ文や選んだ所について質問できる）
# RECALL_ENABLED=true                 # 思い出したい所を残す（既定は無効）
QURI_TRACE=1                           # 任意（回答までの流れを書き出す。後述「トレースを読む」）
QURI_TRACE_FILE=data/traces.jsonl      # 既定値（トレースの書き出し先）

uv run uvicorn "src.main:create_app" --factory --reload --host 127.0.0.1 --port 8001
```

- `.env.example` を `.env` に写して値を入れると、上の設定をまとめて用意できます
  （`.env.example` では `QURI_TRACE=1` にしてあります）
- 必須設定や索引が欠けている場合は、設定方法を案内するエラーで起動に失敗します
- 索引を作った埋め込みモデルが `LLM_PROVIDER` の埋め込みモデルと違う場合も、両方のモデル名を示す
  エラーで起動に失敗します（[埋め込みモデルの照合](#埋め込みモデルの照合)）
- 会話履歴は `chat.sqlite` に保存されます。壊れた場合は削除すれば空の状態で再生成されます
- バージョン分岐導入前など、現行スキーマと互換性のない `chat.sqlite` は自動移行されません。
  エラーの案内に従って旧DBを削除し、demo-apiを再起動して空のDBを再生成してください

## PDF の文、選んだ所、ページ全体について質問する

公開 PDF の文を選んで質問すると、教材名、ページ番号、選んだ文、2 ページ前から次のページまでの
最大 4 ページの文字と、選んだ文があるページの画像を、`LLM_PROVIDER` で選んだ AI プロバイダーに送ります。
画像を作れないときと、モデルが画像を受け付けないときは、文字だけを送ります。
同じ会話で続けて質問すると、前に選んだ文とページ番号、説明のあとに出した問いも履歴に含まれます。

図、表、数式を押すか、ページの一部を囲んで質問するときは、`POST /v1/chat` の `focus` に次の形で範囲を指定します。
`message` には学習者の言葉を入れます。入力がなければ画面が「選んだ所の意味が分からないです。」を入れます。

```json
{
  "type": "material_region",
  "material_id": "00000000-0000-0000-0000-000000000001",
  "page_number": 2,
  "box": {"left": 0.081, "top": 0.641, "width": 0.419, "height": 0.189}
}
```

表示したページの左上を原点に、幅と高さをそれぞれ 1 とします。面積がない範囲やページをはみ出す範囲は HTTP 422 になります。
教材名、ページ番号、前後の文字に加え、選んだ所にオレンジの枠を付けたページと、その所の拡大画像を順に送ります。
拡大画像にも枠を付け、枠の外は薄くします。どちらも長辺は最大 1280 px です。
範囲を選んだ質問では、教材の検索は使いません。ほかのページのことを聞くときは、選んだ所を外して質問します。
画像を作れないときは HTTP 404 で断ります。会話には範囲を保存し、AI に渡す履歴にはページ番号と範囲を選んだことを添えます。

ページ全体について質問するときは、`POST /v1/chat` の `focus` に教材とページ番号を指定します。

```json
{
  "type": "material_page",
  "material_id": "00000000-0000-0000-0000-000000000001",
  "page_number": 2
}
```

AI には教材名、ページ番号、そのページだけの文字と画像を送ります。画像を作れないときやモデルが画像を断ったときは、文字だけで説明します。
AI に渡す履歴にはページ番号とページ全体について聞いたことを添えます。会話の質問の上にあるページ番号を押すと、そのページへ移り、ページ全体に枠が付きます。

選んだ文、範囲、ページ全体を変えずに続けて質問する間は、AI に送る本文と画像を、その所を最初に聞いた質問にだけ添えます。
AI が教材を読み直さずに済むので、2 つ目からの回答が早く始まります。
別の所を選んだときは、本文と画像を新しい質問に添え、それまでの質問からは外します。

何も選ばずに質問するときは、`POST /v1/chat` の `location` に、表示中の PDF のページを指定できます。

```json
{
  "segments": [
    { "type": "material", "id": "00000000-0000-0000-0000-000000000001", "page_number": 2 }
  ]
}
```

`material` が 1 件で、そのページを読めるとき、AI に表示中のページについての質問かを聞きます。
判定のたびに教材名、ページ番号、本文の先頭 500 文字、直近の発言 2 件（各 200 文字まで）と質問を送ります。
編集時は編集箇所より前の発言だけを使います。

ページの話なら、ページ全体を選んだときと同じ文字と画像で回答します。
このときだけ、保存した質問の `focus` と同じ値を `data-sequence` の `data.focus` に返します。
`location` 自体は会話に保存しません。ほかの話、判定の失敗、30 秒の時間切れでは、表示中のページを回答に使いません。
`focus` を指定したときと `PASSAGE_HELP_ENABLED=false` のときは判定しません。

説明が終わったら、その回答の ID で `POST /v1/messages/{message_id}/passage-question` を呼ぶと、
教材の例で考える問いを一つ作ります。リクエスト本文は不要です。
作成と確認のたびに、同じ質問と教材、説明を AI に送ります。文やページ全体の質問では、ページ画像の長辺を
説明時の 1280 px から 2880 px に広げます。範囲を選んだ質問では、説明のときと同じ 2 枚を送ります。
確認で問題があれば 2 回まで作り直します。

- 200 なら `{"text":"…"}` を返し、会話の詳細でもその説明の `passage_question` に同じ問いを返します。
- 204 なら問いを出しません。問いがないときと、まだ作成を頼んでいないときは、会話の詳細から項目を省きます。
- 同じ説明には次回も同じ結果を返します。全員が待つのをやめたときや、AI の失敗で 502 を返したときは、次回また作成を試みます。

`PASSAGE_HELP_ENABLED=false` にすると、`focus` 付きの質問を HTTP 422 で、問いの作成を HTTP 404 で断ります。
保存済みの会話は引き続き読めます。教材詳細の `passage_help_enabled` は、
設定が有効で教材が公開 PDF のときだけ `true` になります。

## 思い出したい所を残す

`RECALL_ENABLED=true` で起動し、`PASSAGE_HELP_ENABLED` も有効なときだけ、
`GET /v1/users/me/settings` が `recall_enabled: true` を返します。
無効なときはこの項目を省き、以下の API はすべて 404 を返します。作成待ちの記録があっても AI には送りません。

- `POST /v1/recall-items` で、公開 PDF から選んだ文（`type: passage` と `passage`）か、
  説明の元になった文・範囲・ページ全体（`type: explanation` と回答の `message_id`）を残します。
  どちらも UTC に足す分数 `utc_offset_minutes`（日本なら 540）を添えます。
  説明が見つからないときやページが読めないときは 404 です。
- `GET /v1/users/me/recall` で、残した所を新しい順に取得します。
- `DELETE /v1/recall-items/{recall_item_id}` で一覧から消します。すでに消した場合も 204、未知の ID は 404 です。

朝 4 時から翌朝 4 時までに 1 つ残せます。新しく残すと 201、同じ所なら元の記録を 200 で返します。
その日に別の所を残していると 409 で `current` にその記録を返します。
入れ替えるときは確認した記録の ID を `replaces` に指定してください。
別の画面で入れ替わっていれば再び 409、消えていればそのまま残せます。
問いを作れなかった所は、その日の一つに数えません。別の所を残すと一覧から外れます。

新しく残すとすぐに `status: writing` を返し、サーバーが古い記録から一つずつ問いを作ります。
説明や説明のあとの問いを頼むと作成を中断し、両方が終わって 3 秒たってからやり直します。
サーバーを再起動しても、作成待ちの記録から続けます。
問いを作る時点で、同じ所についてのやりとりと表示言語を読み取ります。
説明から残すとその説明の枝から、選んだ文から残すと最後に聞いた会話の開いている枝から、やりとりを拾います。
[AI に送るもの](../../docs/threat-model.md#ai-プロバイダーへ送るもの)も確認してください。

- 作成できたら `scheduled` になり、`question` に問いと答えの例、あればヒントが入ります。
  `due_on` は残した日の 2 日後です。
- 作成できなければ `unwritten` になります。`reason` は作成に失敗したときは `failed`、
  問えることがないときは `nothing_to_ask` です。
- 入れ替え先で作れなければ、元の問いを一覧に戻し、`new_question` に理由を入れます。
  作成中に入れ替え先を消したときも元の問いを戻します。元の所が埋まっていれば戻しません。

作成結果に対して次の操作ができます。

- `POST /v1/recall-items/{recall_item_id}/rewrite` に `utc_offset_minutes` を渡すと、作れなかった所の問いをもう一度頼めます。
  同じ所を残し直しても同じです。`counted_on` は変わらず、頼み直した日の 2 日後に出ます。
  `unwritten` 以外での `rewrite` は 409 です。
- `POST /v1/recall-items/{recall_item_id}/restore` は消した問いを元の日付で戻します。問いがなかった場合や、同じ日か同じ所が
  すでに埋まっている場合は 409 です。埋めているのが問いを作れなかった所だけなら、それを一覧から外して戻します。
- `PUT /v1/recall-items/{recall_item_id}/seen` は作成結果を見た印を付けます。繰り返しても 204、作成中は 409 です。

## トレースを読む

`QURI_TRACE=1` で起動すると、質問ごとに回答までの流れ（トレース）を、demo-api のターミナルと
`QURI_TRACE_FILE`（既定 `data/traces.jsonl`）に書き出します。未設定なら何も書き出しません。

思い出す問いの作成が終わると、JSONL に `kind: recall_question` の行が増えます。
記録の ID、ページ、作成結果、各案と指摘、所要秒数を確認できます。
`talks` は同じ所についてのやりとりの総数です。AI に送るのはそのうち直近 4 往復までです。

表示中のページについての質問かを判定すると、同じ質問の `page_sort`（端末では `[page sort]`）に、
教材 ID、ページ番号、結果（`page`、`other`、`failed`）、所要秒数 `elapsed_s` とトークン数を記録します。
判定の費用は `page_sort.input_tokens` と `page_sort.output_tokens` にそれぞれの単価を掛けて足します。
回答の `usage` と `elapsed_s` は判定を含みません。失敗して使用量を取得できなかったときの 0 は、無料という意味ではありません。

`focus_type` は文なら `material_passage`、範囲なら `material_region`、ページ全体なら `material_page` です。
ページ全体の質問では、教材名、ページ番号、渡したページの番号と画像の寸法・バイト数を `page` に記録します。
範囲は `region.box` に、画像の寸法とバイト数は `region.picture` と `region.enlargement` に記録します。
選んだ文があるときは、教材名、選んだ文、ページ番号、渡したページの番号を `passage` に記録します。
画像は幅と高さ（ピクセル）とバイト数だけを `passage.picture` に記録します。画像がない場合は `null` です。
ページの本文と画像そのものはこの項目に残しません。

ターミナルには、1 回の質問ぶんを区切りの中にまとめて出します。

```
--- trace ---
[question]    演習用のブランチを作り直したいときのコマンドを教えてください。
[tool call]   keyword_search(query="ブランチ 作り直す lec08")
[tool return] 5件
              c51d5265 第8回_演習資料       keyword 1.00  準備：lec08 ブランチを作る …
              …
[answer basis] grounded  申告 2 / 採用 1 / 外した 1
              S6  検索で返っていない ID
[citations]   第8回_演習資料
[answer]      1,234字  12.3秒  入力 8,123 / 出力 912 トークン
[versions]    model=gpt-5.6-luna  prompt=3f2a9c01d4e7
--- end trace ---
```

- `[tool call]` / `[tool return]`: AI が呼んだ検索のツールと検索語、返ったチャンク（ID の先頭 8 文字・
  教材名・検索の種類・スコア・本文の先頭）
- `[answer basis]`: AI が `record_answer_basis` で申告した回答の種類（answer_type）と、根拠に申告した
  チャンクの数・引用に採った数・外した数。外した ID は全桁と理由を出します
  - `検索で返っていない ID`（`not_returned`）: 申告の時点までに、その会話の検索で返っていない。
    AI が書いた参照番号（`S6` など）のまま出します
  - `表示可（visible）でない ID`（`not_visible`）: 返ってはいるが、受講者に出さない教材
  - AI が申告せずに答えたときは `申告なし` と出し、引用も出しません
- `[versions]`: 回答に使ったモデルと、システムプロンプトの版（全文の SHA-256 の先頭 12 文字）

JSONL には同じ中身を 1 回の質問につき 1 行で書きます。ターミナルに出ない回答の本文、
チャンク本文の先頭 120 文字、スレッドとシーケンスの ID、教材索引のパスと更新日時も入ります。
`answer_basis.declared` が `false` なら、AI は申告せずに答えています。システムプロンプトの全文は、
同じハッシュで初めて出たときだけ `data/prompts/<hash>.txt` に書きます。

教材の問いを出すか決めると、JSONL に `kind` が `passage_question` の行を一つ足します。
スレッドと説明の ID、ページ番号、選んだ文または選んだ範囲、各案の本文と指摘と所要秒数、最終的な問い
（出さない場合は `null`）、モデル名、作成と確認の指示文の SHA-256 を記録します。

`traces.jsonl` には質問の文面が入るため、コミットしないでください（`.gitignore` 済み）。

`jq` で分類したり数えたりできます。

```bash
# answer_type ごとの件数（申告しなかった回答は undeclared）
jq -s 'map(select(.kind != "passage_question")) | group_by(.answer_basis.answer_type // "undeclared")
  | map({answer_type: (.[0].answer_basis.answer_type // "undeclared"), count: length})' data/traces.jsonl

# 引用から外した ID がある質問の一覧
jq -c 'select((.answer_basis.rejected // []) | length > 0)
  | {ts, question, rejected: .answer_basis.rejected}' data/traces.jsonl

# システムプロンプトの版ごとの件数（変更の前後を比べる）
jq -s 'map(select(.kind != "passage_question")) | group_by(.versions.system_prompt_sha256)
  | map({prompt: .[0].versions.system_prompt_sha256, count: length})' data/traces.jsonl
```

## learning-app との接続

learning-app を**ローカル demo-api モード**（Auth0 なし・このサーバへ直接接続）で起動すると、
ブラウザから教材検索つきチャットを通しで試せます。

いちばん簡単なのはリポジトリルートの `pnpm dev` です。demo-api の前提
（`uv` / `LLM_PROVIDER` に対応する接続設定 / `ANSWER_AGENT_MODEL_NAME` / `INDEX_DB_PATH` の索引）が揃っていれば、
demo-api（`http://localhost:8001`）と learning-app（`http://localhost:5173`）を同時に起動し、
`VITE_API_BASE_URL=http://localhost:8001` を渡してローカル demo-api モードで繋ぎます
（揃っていなければ MSW モックモードにフォールバック）。手順の全体像はルートの
[`README.md`](../../README.md) を参照してください。

demo-api と learning-app を別々に起動したい場合:

```bash
# 1) このディレクトリで demo-api を起動（上記「サーバの起動」参照）
uv run uvicorn "src.main:create_app" --factory --reload --host 127.0.0.1 --port 8001

# 2) 別ターミナルで learning-app をローカル demo-api モードで起動
#    apps/learning-app/.env.local に VITE_AUTH0_* が残っていると Auth0 モードに
#    なるため、ローカル demo-api モードでは空にしておくこと。
cd ../learning-app
VITE_API_BASE_URL=http://localhost:8001 pnpm dev   # http://localhost:5173
```

接続まわりの要点:

- **CORS**: ブラウザは `http://localhost:5173` から `http://localhost:8001` へ直接アクセスします。
  demo-api は `CORS_ORIGINS`（既定 `http://localhost:5173`）の origin を許可します。learning-app を
  別ポートで動かす場合はその origin を `CORS_ORIGINS` に追加してください。
- **認証なしの単一ユーザー**: ローカル demo-api モードは Auth0 を使いません。`PUT /v1/users/me` は
  冪等な no-op で、固定の `external_id`（`00000000-0000-0000-0000-000000000001`）を含む 200 を返します。
  ユーザー設定（表示言語など）は `chat.sqlite` に単一ユーザー分だけ保存されます。
- **教材ファイルの配信**: 教材本文は `MATERIALS_DIR` から `GET /static/materials/<file>` で配信されます。
  検索対象は `.txt`、`.md`、`.pdf` です。ビューア表示用のファイルとしては
  `manifest.json` の `file` に置いた任意形式が静的配信されます。
- **未提供の機能**: 以下は open-quri では提供しておらず、該当 API はスタブ応答または未実装になります。
  いずれも画面は壊れず（サイレント劣化）、それ以外の受講者向け機能は通しで動作します。
  - 理解度チェック（クイズ）… スタブ応答（`422` / 空）
  - 講師質問インボックス（`/v1/users/me/instructor-questions`）… 未実装（`404` → インボックス空表示）
  - 推薦トピック（`/v1/users/me/recommended-topics`）… 未実装（`404` → 推薦 pill / サジェスト非表示）

## 配布された教材索引（index.sqlite）を使う

教材索引（`index.sqlite`）と教材ファイルを**配布された場合**は、自分で索引を作る必要は
ありません。配布物は `apps/demo-api/data/` にそのまま展開できる構成で配られます。索引には
チャンクの埋め込みが含まれており、**検索はこの SQLite だけで完結します**（別途ベクトル
データベースは不要です）。

1. 配布された `data/` ディレクトリを `apps/demo-api/` に展開する。既定パス
   （`INDEX_DB_PATH=data/index.sqlite` / `MATERIALS_DIR=data/materials`）に一致するため、
   パス系の環境変数を設定する必要はありません。

   ```
   apps/demo-api/data/
   ├── index.sqlite          # 教材索引（メタデータ + 本文ブロック + 埋め込み）
   └── materials/            # 教材ファイル（PDF 等。索引の materials.file_name と同名）
       └── ...
   ```

2. `LLM_PROVIDER` と、それに対応する API キー、`ANSWER_AGENT_MODEL_NAME` を設定する
   （[サーバの起動](#サーバの起動)と同じ。API キーはクエリ埋め込みとチャット応答に使われます）。
   `LLM_PROVIDER` は、**配布された索引を作ったときと同じもの**にしてください。Gemini の埋め込みで
   作られた索引なら `LLM_PROVIDER=gemini`、OpenAI の埋め込みなら `LLM_PROVIDER=openai`（既定）です。
   違うと起動時にエラーになります（[埋め込みモデルの照合](#埋め込みモデルの照合)）。
3. [サーバの起動](#サーバの起動)の手順でサーバを起動し、learning-app から接続する。

```bash
# data/ を apps/demo-api/ に展開した状態で
uv run uvicorn "src.main:create_app" --factory --reload --host 127.0.0.1 --port 8001
```

- 配布された索引は**そのまま使えます**。`build_index.py` を実行する必要はありません
  （実行すると索引が作り直されます）。
- 索引は読み取り専用です。起動時に「教材索引のスキーマバージョンが一致しません」と出た
  場合は、この demo-api のバージョンに合う `index.sqlite` を配布元から取得し直してください。
- 教材ビューアでファイルが 404 になる場合は、`MATERIALS_DIR` 内のファイル名が索引の
  `materials.file_name` と一致しているか確認してください。
- `apps/demo-api/data/` は `.gitignore` 済みです。配布された `index.sqlite` や教材ファイルを置いても
  コミットされません。

## 教材索引（index.sqlite）の作り方

教材ディレクトリを用意し、`manifest.json` で構成を記述します。
対応形式は `.txt`、`.md`、`.pdf` です。PDF はページごとに文字を取り出し、引用元に元のページ番号を表示します。
画像の文字は読み取りません（OCR なし）。白紙や画像だけのページは検索対象に入りません。
破損やパスワードのために PDF を読めないときは、ファイル名を表示して処理を止めます。
索引は作成に成功したときだけ置き換わります。

```
data/materials/
├── manifest.json
├── nn.txt
└── prob.txt
```

`manifest.json` の例:

```json
{
  "courses": [
    {
      "slug": "ml-basics",
      "title": "機械学習入門",
      "lectures": [
        {
          "slug": "nn",
          "title": "ニューラルネットワーク",
          "materials": [
            { "title": "NN 講義ノート", "file": "nn.txt" },
            { "title": "非公開ドラフト", "file": "draft.txt", "visible": false }
          ]
        }
      ]
    }
  ]
}
```

- `file` は教材ディレクトリからの相対パス
- `visible: false` の教材は検索（LLM への文脈提供）には使われますが、
  受講者への出典表示には出ません（matsuolab/quri と同じ可視性セマンティクス）
- `google_drive_file_id`（任意）を付けると、その教材の閲覧画面に「Colab で開く」導線が出ます
  （`https://colab.research.google.com/drive/{id}` を新規タブで開く）

索引の生成（チャンクの埋め込みの生成に、`LLM_PROVIDER` に対応する API キーが必要です）:

```bash
# OpenAI の埋め込み（text-embedding-3-large・3072 次元）で作る
OPENAI_API_KEY=sk-... uv run python scripts/build_index.py \
  --materials-dir data/materials --output data/index.sqlite

# Gemini の埋め込み（gemini-embedding-001・768 次元）で作る
LLM_PROVIDER=gemini GEMINI_API_KEY=... uv run python scripts/build_index.py \
  --materials-dir data/materials --output data/index.sqlite

# oMLX の接続先とキーを .env に設定し、既存の索引を残す
LLM_PROVIDER=omlx uv run python scripts/build_index.py \
  --materials-dir data/materials --output data/index.omlx.sqlite
```

`LLM_PROVIDER`、API キー、oMLX の接続先は、サーバと同じく環境変数か `.env` から読みます。索引には使った埋め込み
モデルが記録されるので、サーバは**索引を作ったときと同じ `LLM_PROVIDER`** で起動してください。

### 埋め込みモデルの照合

ベクトル検索は、質問の埋め込みと索引のチャンクの埋め込みを比べます。違うモデルの埋め込み同士は
比べても意味がないため、サーバは起動時に、索引に記録された埋め込みモデル（名前と次元数）が
`LLM_PROVIDER` の埋め込みモデルと同じかを確かめます。

| `LLM_PROVIDER` | チャット応答 | 質問と索引の埋め込み |
|---|---|---|
| `openai`（既定） | `ANSWER_AGENT_MODEL_NAME` の OpenAI モデル | `text-embedding-3-large`（3072 次元） |
| `gemini` | `ANSWER_AGENT_MODEL_NAME` の Gemini モデル | `gemini-embedding-001`（768 次元） |
| `omlx` | `ANSWER_AGENT_MODEL_NAME` の oMLX モデル | `embeddinggemma-2-bf16`（768 次元） |

違う場合は、次のようなエラーで起動に失敗します。索引を作ったときと同じ `LLM_PROVIDER` で起動するか、
いまの `LLM_PROVIDER` で `build_index.py` を実行して索引を作り直してください。

```
教材索引の埋め込みモデルが、検索に使う埋め込みモデルと一致しません。
  索引を作ったモデル: text-embedding-3-large（3072 次元）
  検索に使うモデル:   gemini-embedding-001（768 次元）
```

## oMLX（ローカル）で動かす

教材の埋め込み、質問の埋め込み、回答の生成には Mac 上の oMLX だけを使います。
OpenAI や Gemini の API キーは不要です。oMLX に接続できなくても外部 API には切り替わりません。

1. oMLX で `embeddinggemma-2-bf16` と、ツール呼び出しとストリーミングに対応するチャットモデルを用意します。
   demo-api の実行環境から oMLX サーバーに接続できるようにしてください。
2. `apps/demo-api/.env` の設定を次のように変更します。コンテナから Mac に接続する例です。
   Mac 上で直接実行する場合は `http://localhost:18080/v1` を使います。
   ポート番号とチャットモデル名は oMLX の設定に合わせてください。

   ```dotenv
   LLM_PROVIDER=omlx
   OMLX_BASE_URL=http://host.docker.internal:18080/v1
   OMLX_API_KEY=<oMLX で設定した API キー>
   ANSWER_AGENT_MODEL_NAME=Muse-Glimmer-1.5-30B-MLX-4bit
   INDEX_DB_PATH=data/index.omlx.sqlite
   ```

3. `apps/demo-api` で[教材を用意](#教材索引indexsqliteの作り方)し、別名で索引を作ります。
   `--output` には `INDEX_DB_PATH` と同じパスを指定します。

   ```bash
   uv run python scripts/build_index.py --materials-dir data/materials --output data/index.omlx.sqlite
   ```

4. リポジトリルートで `pnpm dev` を実行し、`http://localhost:5173` でチャットを開きます。

OpenAI または Gemini に戻すには、`LLM_PROVIDER`、`ANSWER_AGENT_MODEL_NAME`、`INDEX_DB_PATH` を
元の値に戻し、その提供元の API キーを設定してから再起動します。
この手順では元の `data/index.sqlite` は変更されないため、以前の索引をそのまま使えます。

## Gemini（無料枠）で動かす

OpenAI のキーがなくても、Google AI Studio の無料枠の Gemini API キーだけで動かせます。

1. [Google AI Studio](https://aistudio.google.com/apikey) で API キーを作る
2. `apps/demo-api/.env` に次を書く（`GEMINI_API_KEY` を環境変数で渡しているなら、その行は不要）

   ```bash
   LLM_PROVIDER=gemini
   GEMINI_API_KEY=...
   ANSWER_AGENT_MODEL_NAME=gemini-3.5-flash-lite
   ```

3. Gemini の埋め込みで作った索引を用意する。配布された索引を使うか、
   [教材索引の作り方](#教材索引indexsqliteの作り方)に従って `.env` を書いたこのディレクトリで作る

   ```bash
   uv run python scripts/build_index.py --materials-dir data/materials --output data/index.sqlite
   ```

4. リポジトリルートで `pnpm dev` を実行する（または[サーバの起動](#サーバの起動)の手順で起動する）

### 無料枠の上限に達したとき

無料枠には 1 分あたり・1 日あたりの上限があります。上限の値は
[Gemini API のレート制限のページ](https://ai.google.dev/gemini-api/docs/rate-limits)で確認してください。
1 つの質問で、回答のモデルを検索ツールの呼び出しと回答の生成のために複数回（最大 10 回）、
埋め込みモデルを `vector_search` の呼び出しごとに 1 回呼ぶため、続けて質問すると早く上限に達します。

上限に達したときの表示と対処:

| どこで上限に達したか | 画面の表示 | サーバのログ |
|---|---|---|
| 回答のモデル | チャットに「AIの応答を生成できませんでした。しばらくしてからもう一度お試しください。」 | `LLM API エラー: status_code=429` |
| 質問の埋め込み | エラーは出ず、教材を検索できないまま回答が返る（キーワード検索の結果だけで答えることがある） | `vector_search 例外` と `429 RESOURCE_EXHAUSTED` |

- 1 分あたりの上限なら、1 分ほど待ってから送り直してください
- 1 日あたりの上限なら、上限が戻るまで待つか、別のモデル（`ANSWER_AGENT_MODEL_NAME`）を試してください。
  上限はモデルごとに決まっています
- 大きな教材の索引を作ると、埋め込みの上限に達して `build_index.py` が途中で止まることがあります。
  時間をおいて実行し直してください（索引は毎回作り直されます）

## 教材の差し替え

1. 教材ディレクトリの `.txt` / `.md` / `.pdf` と `manifest.json` を編集する
2. `build_index.py` を再実行する（`index.sqlite` は毎回作り直されます）

索引のスキーマは migration を持ちません。スキーマバージョンが合わない・壊れた場合は
`index.sqlite` を削除して再生成してください。

## テスト・lint

```bash
uv run pytest
uv run ruff check --fix . && uv run ruff format .
```

テストでは埋め込みや Gemini、oMLX の HTTP 通信を差し替えるため、API キーは不要です。

## 構成

```
src/infrastructure/
  index_db.py                  # index.sqlite のスキーマ・接続
  trace_log.py                 # トレースのターミナル・JSONL への書き出し（QURI_TRACE=1）
  index_builder.py             # manifest + テキスト教材 → 索引生成
  chunking.py                  # チャンク分割（matsuolab/quri の pipeline のコピー、150/20 トークン）
  embeddings.py                # Embedder Protocol と OpenAI / Gemini / oMLX 実装
  llm_provider.py              # LLM_PROVIDER ごとのチャットモデルと Embedder の組み立て
  retrieval/sqlite_retriever.py  # keyword / vector の Retriever 実装
scripts/build_index.py         # 索引ビルド CLI
scripts/check_settings.py      # pnpm dev の事前チェック（サーバと同じ設定の読み込みで確かめる）
```

検索の挙動は matsuolab/quri の検索ツールに合わせています:

- keyword: トークン OR マッチ + ヒット数降順（ILIKE 互換の LIKE 検索）
- vector: コサイン類似度の総当たり、チャンク一致をブロック全文に展開（Small-to-Big）
- visible は検索層でフィルタしない（出典表示の境界はエンジン側）
- scope ヒット 0 件でも scope なしへのフォールバック検索はしない
