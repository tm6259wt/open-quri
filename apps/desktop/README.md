# Quri デスクトップアプリ（検証用）

講座と教材はクラウドの Quri から読み込み、AI への質問は受講生の ChatGPT のプランを使って PC の中で処理する
デスクトップアプリの試作です。製品のコードではありません。

## 構成

```
apps/desktop/
├── src/
│   ├── main/       # main プロセス。要求の振り分け、クラウドへのログイン、バックエンドの起動
│   ├── preload/    # 準備画面にだけ公開する操作
│   └── renderer/   # 準備画面（ログインと ChatGPT への接続）。学習の画面は learning-app を使う
└── backend/        # Python のバックエンド（uv のプロジェクト）
```

```
learning-app（app://quri/。ローカル demo-api モードでビルドし、learning-app のコードは変えない）
   │ app://quri/v1/*
   ▼
Electron の main（src/main/router.ts）
   ├─ /v1/chat・/v1/threads・/v1/messages・/v1/artifacts
   │                                      → バックエンド（標準入出力でつなぎ、ポートを開かない）
   └─ そのほかの /v1/*                    → クラウドの Quri。main が WorkOS のトークンを付ける
```

バックエンドは、learning-app の契約どおりのチャット・スレッド・フィードバックの API を自分で持ち、`packages/chat-core` の
エンジンを Pydantic AI の `openai-chatgpt` provider（Sign in with ChatGPT）で動かします。会話はバックエンドの SQLite に保存します（[DB と移行](#db-と移行)）。
講座・講義の名前は、main にクラウドへの取得を頼みます。

バックエンドだけが落ちたときは、main が待っている要求をエラーで終わらせ、次の要求が来たときに起動し直します
（起動のたびに落ちても、要求がなければ起動を繰り返しません）。

クラウドの Quri のトークンは main だけが持ち、OS の暗号化（`safeStorage`）で保存します。ChatGPT の資格情報は
バックエンドだけが持ちます。learning-app の画面には、どちらも渡しません。ログインとサインインは OS のブラウザで行います。

メインプロセスは、どの枠でもページのスクリプトより先に WebRTC（`RTCPeerConnection`）を消します（`src/preload/no-webrtc.ts`）。HTML の教材の枠の CSP では止まらず、STUN / TURN の宛先や名前に入力を載せて外へ送れるためです。

## 学習メモリの初回生成

デスクトップ版の保存済み会話から、短い`memory.md`とタスクグループ別の`details/*.md`を生成します。
ChatGPTへのサインイン後、リポジトリのルートから実行します。

```bash
uv run --package quri-desktop-backend quri-desktop-backend generate-memory
# 取得済みの1ユーザーの会話で、別の新規保存先を使う場合
uv run --package quri-desktop-backend quri-desktop-backend generate-memory \
  --from-export /path/to/conversations.json --output /path/to/new-memory
```

既定の保存先は`~/.quri/`です。既存ディレクトリは上書きしません。回答時の参照は未接続です。回答後の増分更新は下記の試験設定でのみ有効になります。
`--from-export`と`--output`には、ホームディレクトリ配下のパスだけを指定できます（シンボリックリンクは解決後の場所で判定）。exportは`.json`のみ読み込みます。
ローカルDBは読み取り専用で、現在表示中の分岐だけを取得します。
exportは`external_id`（UUID）、`title`、`messages`を持つ会話の配列です。
各messageには`role`（user/assistant）、`content`、`sent_at`（タイムゾーン付き日時）が必要です。
`user_sample`または`user_id`が付く場合、全行で同じ所有者であることを検査します。

各記述に元スレッドIDを残し、全会話の根拠が詳細に含まれることを検査してから保存します。
`/chat/<UUID>`へのリンクは、対象スレッドがそのQuriに存在する場合に開けます。
BQから取得した会話は、このコマンドではローカルDBへ取り込みません。

入力・生成物の容量上限を超えた場合や生成に失敗した場合は、切り捨てず失敗とします。
ファイル群を一時ディレクトリに書き終えてから、保存先へまとめて反映します。

## 学習メモリの増分更新（試験実装）

初回生成済みのメモリに、指定したスレッドの未処理分を取り込みます。
全ユーザー履歴を自動取得する更新は行いません。

```bash
uv run --package quri-desktop-backend quri-desktop-backend update-memory \
  --thread-id 00000000-0000-0000-0000-000000000001
# 合成会話など、明示した対象だけを処理する場合
uv run --package quri-desktop-backend quri-desktop-backend update-memory \
  --from-export /path/to/changed-threads.json --output /path/to/existing-memory
```

`--thread-id`は複数指定できます。JSONも対象スレッドの現在の表示経路を渡します。
処理済みメッセージのハッシュと比較し、追加・編集された部分と直前の1往復だけをモデルへ送ります。
アプリ側では対象スレッドの表示経路を読み込んで比較しますが、他のスレッドの本文は取得しません。
更新対象に含めなかったスレッドを削除とは扱いません。

モデルへ最初に渡す既存メモリは`memory.md`だけです。Agentが`read_detail`で関連する詳細を選んで取得し、
保存不要か、概要・詳細の変更かを返します。概要だけの更新も受け付け、その場合の`details`は空辞書です。未読の既存詳細は上書きできません。
無関係な詳細は保持し、新しいグループには索引更新を必須にします。通常取込ではグループの削除・改名は行いません。

保存先の`.processing.json`に、スレッドID・タイトルとメッセージのハッシュを記録します。会話本文や独自の会話日時は保存しません。
メモリと処理状態は同じディレクトリで反映し、保存成功後だけ処理済みにします。
保存不要の判断も処理済みにし、Markdownが変わらなければinode・更新時刻を維持します。
初回生成からの一括移行は未実装です。処理状態のないスレッドは、明示的に処理対象となった最初の1回に表示経路全体を取り込みます。

### 回答後のバックグラウンド取込

`QURI_DESKTOP_PERSONAL_MEMORY=1`をデスクトップ起動時の環境変数に指定すると有効になります。初回メモリは`~/.quri/`に別途生成してください。
試験では、保存成功した回答を配信し終えた後、待機時間を設けずに更新ワーカーを起動します。
これは比較検証用の実行条件であり、本運用の頻度・集約方法を確定するものではありません。通常起動では有効になりません。

未完了のスレッドIDはローカルAPIの`db.sqlite`内の`memory_pending`に残します。既存の表示経路・題名の変更をSQLiteトリガーで検知し、会話更新と同じトランザクションで記録します。
保存完了イベントのスレッド・会話版をHTTP応答ごとに保持し、最終bodyの送信成功後だけ配信済みと記録します。
モデルの失敗・キャンセル後は、配信済みの版に限って次のHTTP応答完了時に再試行します。同じ版は3回の失敗で自動再試行を停止し、仕事は保持します。
失敗回数はDBに保存するため再起動後も維持し、新しい発言・編集による版の更新でリセットします。キャンセルは失敗回数に含めません。
別のGET・チャットの完了では、配信中の版を解禁しません。会話取得後にも版と世代番号を再確認し、生成中の追記を消しません。
更新失敗はログへ記録し、配信済みの回答は失敗にしません。メモリを使った回答生成は行いません。

### 保護と未実装の範囲

ファイルロックで同時書き込みを拒否し、プロセス終了時にはOSがロックを解放します。手動編集を検知した場合は反映しません。
管理対象外のファイルやシンボリックリンク、根拠・索引・容量が不整合な生成物は拒否します。
反映時の例外では元のディレクトリへ戻し、復元自体に失敗した場合も退避先の原本を残します。
ディレクトリ切替中の強制終了・OS障害時は、退避先からの手動復旧が必要になる場合があります。

有効化前の会話の全体照合、削除・権限変更後の根拠の除去、定期整理、次の質問に対する鮮度制御は未実装です。
更新待ちの表とトリガーはDB移行で作成するため、ワーカーの有効・無効によらず変更を記録します。再試行は次のHTTP応答後で、無操作時のタイマー起動はありません。
配信未確認の仕事は次の正常な回答まで保持します。未公開の旧試作DB（`chat.sqlite`）の更新待ち形式は自動移行しません。既存メモリの移行方法と合わせて、運用方針の相談事項です。入力・取得量・出力の上限超過は切り捨てず失敗として残します。

## 用語

画面の言葉と、コード・API の名前の対応です。

| 画面 | コード・API | 例 |
|---|---|---|
| 教材（種類によらない） | artifact | `/v1/artifacts`、`ArtifactReader`（読む）・`ArtifactRepository`（1 つの種類を読み書きする）、保存先の `artifacts/<artifact_id>/` |
| スライド（1 つの教材） | slide artifact（教材の種類 `slides`） | `write_slide_artifact`、`SlideArtifactPanel` |
| HTML教材 | html artifact（教材の種類 `html`） | `write_html_artifact`、`HtmlArtifactPanel` |
| テキスト教材 | markdown artifact（教材の種類 `markdown`） | `write_markdown_artifact`、`MarkdownArtifactPanel` |
| スライドの 1 枚 | slide | `insert_slides`・`delete_slides`、結果の `slide_count`（枚数） |
| 原稿 | source（スライドは Marp の Markdown） | 保存する側の `source`。API の応答では種類ごとに `markdown`（スライド・テキスト教材）か `html`（HTML教材） |
| 手元のフォルダ（学ぶ人が選んだ、AI に読ませてよいフォルダ） | local folder | `LocalFolders`、`local_files/`、ツールの `list_local_files`・`read_local_file` |

## 起動

uv と Node.js 24、pnpm が要ります。リポジトリのルートで `pnpm install` を済ませてから、次を実行します。

```bash
cd apps/desktop/backend && uv sync
cd ..
pnpm build:web   # learning-app のデスクトップ版（--mode desktop）を web-dist/ にビルドする
pnpm start       # TypeScript をビルドして起動する（初回は Electron 本体を取得する）
pnpm typecheck   # 型検査だけ
```

接続先は環境変数で渡します。足りないか正しくないと、起動時に知らせて終了します。

| 環境変数 | 内容 |
| --- | --- |
| `QURI_CLOUD_API_URL` | クラウドの Quri の API の URL |
| `QURI_CLOUD_MATERIALS_ORIGIN` | 教材ファイルの配信元のオリジン |
| `QURI_CLOUD_AUTHKIT_DOMAIN` | WorkOS AuthKit のドメイン（ホスト名だけ） |
| `QURI_CLOUD_AUTHKIT_CLIENT_ID` | AuthKit の Connect の OAuth アプリ（public client）の client_id。API がトークンの aud として受け付けるもの |
| `QURI_DESKTOP_MODEL` | 回答するモデル（任意。既定 `gpt-6.1-sol`。ChatGPT のプラン経由では `gpt-5.4` は使えない） |

準備画面で次の 2 つを済ませると、「Quri を開く」で learning-app が開きます。

1. **Quri にログイン**: OS のブラウザで WorkOS AuthKit が開きます。表示されたコードを確かめて承認してください
   （アクセストークンの期限が切れたら、更新用トークンで取り直します。取り直せないときだけログインし直します）
2. **ChatGPT に接続**: **個人の Plus / Pro** のアカウントで「Quri Desktop」にプランの利用を許可してください。
   組織のワークスペース（Business・Enterprise・Edu）は `3p_delegated_access_policy_denied` で断られることがあります。
   サインインの画面を閉じてしまったときは、ボタンを押し直すとやり直せます。待っているサインインの URL は準備画面に出るので、
   別のブラウザで開くときはコピーして貼り付けてください。戻り先のポート（1455）をほかのアプリ（Codex など）が使っているときは、
   そのアプリを閉じてから押し直してください

準備画面の「手元のフォルダ」で選んだフォルダにある PDF・PowerPoint（.pptx）・テキストのファイル（.txt・.md・
ソースコード・設定ファイルなど）は、AI がツール（`list_local_files`・`read_local_file`）で探して読みます。
フォルダは OS のダイアログで選んだものだけを足せます。選んだフォルダの一覧はバックエンドが `local-folders.json` に
保存し、その外（`..` やシンボリックリンクの先）と、隠しファイル・隠しフォルダの中（`.env`・`.git` や、
OS の属性で隠れている `AppData`・`~/Library` など）、アプリ自身のデータの場所（サインインの情報がある）は読みません。

- PDF はページ、PowerPoint はスライド（本文・表・ノート）、テキストは行の番号を付けて返します。本文が（番号や見出しも
  含めて）40,000 文字を超える手前で止め、続きの番号（`start`）を AI に伝えます。1 つのページ・スライド・行だけで超えるときは、
  その中の続きの位置（`offset`）も伝えます
- テキストは少しずつ読み、頼まれた範囲だけをメモリに載せます（大きいファイルや長い行でも、全体を読み込まない）
- テキストかどうかは拡張子ではなく中身で見分けます。最後まで調べ、どこかに NUL を含むものはバイナリとして
  一覧に出さず、読みません。文字コードは BOM（UTF-8・UTF-16）を見てから、UTF-8・EUC-JP・Shift_JIS（cp932）の順に試します
- 一覧に出すのは 500 件までです。501 件目が見つかったところで探すのを止め、フォルダを絞るよう案内します
- 図や画像の中の文字（スキャンした PDF など）は読みません
- PDF と PowerPoint のテキストの取り出しには pypdf（BSD-3-Clause）と python-pptx（MIT）を使います

資格情報は OS のアプリのデータの場所に保存します（mac では `~/Library/Application Support/Quri Desktop`、Windows では
`%APPDATA%\Quri Desktop` の下）。

## DB と移行

バックエンドは、会話などの手元のデータを 1 つの SQLite に保存します。場所は、アプリのデータの場所の
`local-api/db.sqlite` です（mac では `~/Library/Application Support/Quri Desktop/local-api/db.sqlite`）。

表の定義は `backend/src/quri_desktop_backend/storage/` にあります。

```
storage/
  migrations/NNNN_<内容>.sql  … 移行。番号の順に当てる
  migrations.sum             … 移行のファイルのハッシュの控え（sha256sum -c で確かめられる形）
  schema.sql                 … 移行をすべて当てた後の形。今の形を一か所で読むためのもの
  database.py                … DB を開き、まだ当てていない移行を当てる
```

バックエンドは、起動してから初めてローカルの API を使うときに DB を開き、DB の `PRAGMA user_version`
（当てた最後の番号）より新しい移行だけを、1 つのトランザクションで当てます。表を変えるときは、次の 3 つを 1 つのコミットにします。

1. `migrations/` に、次の番号で `NNNN_<内容>.sql` を足す。DDL もデータの書き換え（`UPDATE`・`INSERT … SELECT`）も
   同じ SQL に書く。`BEGIN` と `COMMIT` は書かない（まとめて 1 つのトランザクションで当てるため）
2. `schema.sql` を同じ形に直す
3. `backend` で `UPDATE_MIGRATIONS_SUM=1 uv run pytest tests/test_migrations.py` を実行し、`migrations.sum` を作り直す

`tests/test_migrations.py` が、番号の並び、`migrations.sum` との一致、`schema.sql` と移行を当てた DB の形の一致を確かめます。

- 移行は前に進めるだけで、戻す移行は作らない。main に入った移行は書き換えず、直すときは次の番号の移行で直す
- 並行する PR が同じ番号を足すと、`migrations.sum` が git で衝突し、番号の並びのテストも落ちる。後から入る側が番号を振り直す
- 移行が途中で失敗したら、DB は移行の前のまま残る。ローカルの API は作られず、会話・教材への要求はエラーになる
  （理由はバックエンドのログに出る）
- 古いアプリで新しい版の DB を開くと、DB を書き換えずに断る。要求は同じくエラーになる

Python で書く移行、表の作り直し（`ALTER TABLE` ではできない変更）の手順、移行の前の DB の控えは、まだ用意していません。
要るときに足します。

## テスト

メインプロセスと preload の守りは、Chromium と Electron の挙動そのものに依るので、実物の Electron で確かめます。
準備画面の操作も、画面・preload・メインプロセスを通した動きを同じ方法で確かめます。
ビルドした本体を起動し、画面の親のページとバックエンドだけを差し替える結合テストです。

```bash
pnpm test:integration   # ビルドしてから、実物の Electron で守りと準備画面を確かめる（初回は Electron 本体を取得する）
```

テストは実装の隣ではなく `integration/` に置きます。

```
integration/
  guards.test.ts          … 守りのテスト（describe と it）
  setup.test.ts           … 準備画面の ChatGPT へのサインイン
  setup-folders.test.ts   … 準備画面の手元のフォルダ（OS のダイアログは戻り値だけを差し替える）
  helpers/                … テストから import する TypeScript（本体の起動、手元の受け口、枠の中で動かす攻め手と結果の集め方）
  pages/                  … テストが読み込ませる・起動する置き物（親のページ、file: の枠、バックエンドの代わり）
```

テストは、ビルドした本体（`out/`）をそのまま起動します。本体の設定を写した別のメインプロセスは持たないので、
`main.ts` や preload から守りを外すとテストが落ちます。変えるのは本体の外側だけです。learning-app のビルドの代わりに
枠からの知らせを並べるだけのページを `app://quri` で配り、Python のバックエンドの代わりに、要求にすぐ「終わり」を返すプログラムを動かします。
手元のフォルダの一覧は覚えて返し、ChatGPT へのサインインは待たせておいて、テストが送る 1 行で進めます。
本体が捕まえなかった例外と受け手のない reject は、ウィンドウが開かないまま止まる代わりにすぐ終わらせます（`pages/exit-on-uncaught.cjs`）。

本体の配置（`out/` の隣の `web-dist` と `backend`）は、一時のフォルダに写します（`helpers/staged-app.ts`）。
本体の配置を変えると起動や画面の移動が失敗するので、失敗には写したときの前提を添えます。

HTML の教材の枠は、learning-app が描くときと同じ関数（`buildFrameDocument`）で組み立て、その中から外へ出ようとします
（WebRTC、枠の移動、子の枠、準備画面の操作）。確かめるのは、手元に立てた UDP と TCP の受け口に何も届かないことと、
枠の中から見えたもの・メインプロセスが止めたことです。

検査用のウィンドウ（AI が書いた教材を、保存する前に動かして確かめるウィンドウ）は、バックエンドが検査を頼んだときに開きます。
テストでは、バックエンドの代わりのプログラムに検査を頼む 1 行を送らせ、開いたウィンドウの中で同じ攻め手を動かします。

ウィンドウを開くので、画面のない Linux では `xvfb-run --auto-servernum pnpm test:integration` のように仮の画面の中で動かします（CI も同じ）。

## 実際のアプリを操作して確かめる

`pnpm verify` は、ビルドしたアプリを起動し、コマンドで画面を操作します。画面のない Linux（エージェントのクラウドの環境など）でも、
仮の画面（`xvfb-run`）の中で動きます。アカウントも外への通信も要りません。

```bash
pnpm verify start --fresh   # ビルドして、空のデータで起動する
pnpm verify status          # 起動中か、いまのコードか、サインイン済みかを確かめる
pnpm verify sign-in         # 準備画面の 2 つのログインを済ませ、Quri を開く
pnpm verify snapshot        # 画面の要素を文字で出す
pnpm verify screenshot home # .verify/screenshots/home.png に保存する
pnpm verify stop            # 終了する（データは残り、次の start で続きから確かめられる）
```

操作の一覧と確かめ方は [`desktop-app-verification` skill](../../.claude/skills/desktop-app-verification/SKILL.md) にあります。

アプリのコードは本物のまま動かし、外のサービスだけを手元の代わり（`verify/fakes/`）に差し替えます。
つなぎ替えは、メインプロセスとバックエンドに先に読み込ませるファイル（`verify/hooks/`）で行います。

| 外のサービス | 代わり |
|---|---|
| クラウドの Quri の API | learning-app の開発用のモック（`src/mocks/`） |
| WorkOS AuthKit | コードの発行・承認・更新を返す。承認は `approve quri` で行う |
| ChatGPT のサインイン・回答のモデル | サインインの通知と、`reply` で決めた回答（なければ固定の文）を返す |
| OS のブラウザ | 開かずに、URL を `.verify/app.log` に残す |

確かめられないもの: 本物のアカウントでのログイン、staging との通信、本物のモデルの回答の質、PDF の教材の表示
（サンプルの教材を同梱していないため）、配布用にまとめたアプリ、mac・Windows だけの挙動。

## 配布用のアプリを作る（mac・Apple Silicon）

```bash
pnpm dist:mac            # release/Quri Desktop-<版>-arm64.dmg を作る（証明書があれば署名する）
pnpm dist:mac:unsigned   # 証明書があっても署名しない（手元で確かめるだけのとき）
```

TypeScript、learning-app、Python（`scripts/build-backend.sh`）の順にビルドし、electron-builder で dmg にします。
アプリには次のものを同梱し、受講生の PC に Python や Node.js がなくても動きます。

- `Contents/Resources/python`: 単体で動く Python（python-build-standalone）に、バックエンドのロックファイルどおりの依存と
  バックエンドを入れたもの
- `Contents/Resources/web-dist`: learning-app のビルド
- `Contents/Resources/config.json`（任意）: 接続先の設定。キーは環境変数と同じ。リポジトリには置かず、ビルドする側が
  `build/config.json` を用意する（Finder から起動したアプリには環境変数が渡らないため）

electron-builder は依存を調べるために `pnpm` コマンドを呼ぶので、`pnpm` を PATH に通しておきます
（`corepack enable` など）。

手元で確かめるだけなら、Apple Developer Program の証明書は要りません。証明書がなければ署名せずに作り、
作った Mac ではそのまま起動できます。ほかの Mac で開くには、署名と公証が要ります（ないと Gatekeeper に止められます）。

- 署名: キーチェーンに Developer ID Application の証明書があれば、アプリ（同梱した Python を含む）と dmg に
  hardened runtime で署名します。権限は `resources/entitlements.mac.plist`（V8 の JIT だけ）です。署名のときに
  キーチェーンの確認が出たら「常に許可」を選びます（ファイルごとに聞かれるため）
- 公証: 環境変数 `APPLE_KEYCHAIN_PROFILE` に、`xcrun notarytool store-credentials` で登録した資格情報の名前を渡すと、
  electron-builder がアプリを公証します。dmg の公証と staple は、ビルドする側で行います

## 配布用のアプリを作る（Windows・x64）

```bash
pnpm dist:win   # release/Quri Desktop Setup <版>.exe を作る（署名しない）
```

Windows の上で、**Git Bash から**実行します（`scripts/build-backend.sh` を Git Bash で動かすため）。uv と Node.js 24、
pnpm が要ります。同梱するものは mac と同じで、アプリの `resources` の下に置きます。同梱する Python は Windows 向けの
もの（`resources/python/python.exe`）で、作ったあとに同梱物だけで読み込めるかを確かめます。

CI では、デスクトップ版の Electron かバックエンドが変わった PR（draft を除く）と main への push で、Windows のランナーが
バックエンドのテストを流し、インストーラーを作ります（`.github/workflows/desktop-windows.yml`）。インストーラーは、
その実行の Artifacts の `quri-desktop-windows` から取り出せます（7 日で消えます）。

- 署名しないので、起動するときに SmartScreen が警告を出す。ほかの PC に配るには Windows のコード署名が要る
- CI のインストーラーは接続先の設定（`config.json`）を同梱しない。確かめる人が下の手順で置く

## Windows の実機で確かめる

CI で作ったインストーラーで、起動・ログイン・チャット・教材の生成を確かめる手順です。Windows 11（x64）の PC と、
接続先の設定と、ChatGPT の個人の Plus / Pro のアカウントを用意します。

1. **入れる**: CI の実行の Artifacts から `quri-desktop-windows` を取り出し、`Quri Desktop Setup <版>.exe` を実行する。
   SmartScreen の警告が出たら「詳細情報」→「実行」を選ぶ
2. **接続先を設定する**: インストール先（スタートメニューの「Quri Desktop」を右クリックし、「ファイルの場所を開く」で
   たどれる。既定では `%LOCALAPPDATA%\Programs` の下）の `resources` に、`config.json` を置く。キーは「起動」の環境変数と
   同じ（`{"QURI_CLOUD_API_URL": "...", ...}`）
3. **起動**: スタートメニューから「Quri Desktop」を起動する
   - [ ] 準備画面が開き、接続先の設定のエラーが出ない
   - [ ] コンソールの黒いウィンドウが開かない（タスクマネージャーでは「Quri Desktop」の下に `python.exe` が動いている）
4. **ログイン**: 「ブラウザで Quri にログイン」を押し、OS のブラウザでコードを確かめて承認する
   - [ ] 準備画面が「ログイン済み」になる
   - [ ] アプリを終了して起動し直しても「ログイン済み」のまま（ログイン情報を Windows のアカウントの鍵で暗号化して保存できている）
5. **ChatGPT に接続**: 「ChatGPT に接続」を押し、OS のブラウザでプランの利用を許可する
   - [ ] 準備画面に接続済みと出る
6. **チャット**: 「Quri を開く」を押し、講座を開いて日本語で質問する
   - [ ] 回答が少しずつ表示され、文字化けしない
   - [ ] アプリを起動し直しても、会話（スレッド）が残っている
7. **教材の生成**: チャットで、スライド・HTML の教材・テキストの教材をそれぞれ作ってもらう
   - [ ] 作った教材が一覧に出て、開くと中身が表示される
8. **終了**: ウィンドウを閉じる
   - [ ] タスクマネージャーに「Quri Desktop」と `python.exe` が残らない

うまく動かないときは、PowerShell から次のように起動すると、メインプロセスとバックエンドのログ（`[backend]` で始まる行）を
ファイルに残せます。

```powershell
Start-Process -FilePath "<インストール先>\Quri Desktop.exe" -RedirectStandardError "$env:TEMP\quri-desktop.log" -Wait
```

会話・教材・ChatGPT の資格情報は `%APPDATA%\Quri Desktop` にあります。

## 試作での回避（製品では直すもの）

- **教材検索なし**: クラウドに、AI が教材を検索するための API がまだないため、回答は講座名・講義名を踏まえた一般知識
- **教材ファイルの CORS**: 教材の配信元がアプリのオリジンを許可していないため、main が応答に app://quri を許可する
  ヘッダーを足している（製品では配信元の CORS にアプリのオリジンを足すか、main 経由で取得する）
- **PDF の表示部品**: material-viewer が `//unpkg.com/...` から読むため、main が app://unpkg.com を https に回している
  （製品では部品を同梱する）
