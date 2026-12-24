# Desktop app features

What the desktop app does now, how to reach each feature, and what shows that it works. Commands are `pnpm verify` commands; see the `desktop-app-verification` Skill. Add an entry in the PR that adds the feature, after driving it. Do not list features that are only planned.

## Setup screen

- **Sign in to Quri**: click `#quri-login`, then `approve quri`. Works when the code appears first and the status then reads 「ログイン済み」.
- **Connect ChatGPT**: click `#chatgpt-login`, then `approve chatgpt`. Works when the status reads 「接続済み」 with the model name. After `deny chatgpt`, an error appears and the button can be pressed again.
- **Open Quri**: 「Quri を開く」 stays disabled until both are done, then opens `app://quri/`.

## Chat

- **Ask and get an answer**: fill `role=textbox[name=/質問を入力/]` and click 「送信」. Works when the `reply` text appears in full and the thread appears under 「最近のチャット」.
- **Ask about a lecture**: open a lecture from the home screen and ask in 「この講義について質問...」. Works when the last request in `.verify/model-requests.jsonl` has the course and lecture names in `instructions`.
- **Continue after a restart**: `stop`, `start` without `--fresh`, `sign-in`, and open the thread under 「最近のチャット」. Works when no new sign-in was needed and the question, the answer, and its materials are all there.

## AI-generated materials

Queue a tool call and then a text `reply`, and ask for the material. Works when a button to open the material appears above the answer, the right panel shows its title and content, and the tool result in `.verify/model-requests.jsonl` has `"status": "saved"`.

- **Slides** (`write_slide_artifact`): 「スライドを開く」. The panel shows the first slide and 「1 / <count>」; 「次のスライド」 moves on.
- **HTML material** (`write_html_artifact`): 「HTML教材を開く」. The content is in `[frame=1]`, and its own buttons respond.
- **Text material** (`write_markdown_artifact`): 「テキスト教材を開く」. Headings, emphasis, and math are rendered, not shown as source.
- **Revise a material** (`edit_…`, with the `artifact_id` and `content_hash` of the last tool result): the panel shows the new content, and 「表示する履歴」 has one more entry.
- **See an earlier version**: `eval 'document.querySelector("select[aria-label=表示する履歴]").focus()'`, then `press ArrowUp`. The panel shows the earlier content.
