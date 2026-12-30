# Web app features

What learning-app does when it is connected to demo-api, how to reach each feature, and what shows that it works. Commands are `./verify.mjs` commands; see the `web-app-verification` Skill. Add an entry in the PR that adds the feature, after driving it. Do not list features that are only planned.

Names in `<…>` come from the index in use. `status` lists the materials; `snapshot` prints the other names.

## Materials

- **Open a material**: from the home screen, click the course and then the material. `open-material '<material>'` does both. The course screen lists the lectures above the materials, often under the same names: 「未定 <lecture>」 is the lecture, 「<material>」 or 「<material> PDF」 the material. The other way is the sidebar: `click 'role=complementary >> role=button[name="展開する"]'`, `click 'role=complementary >> role=button[name="<lecture>"]'`, `wait 'role=main >> role=heading[name="<lecture>"]'`, `click 'role=main >> [data-card-body]:has-text("<material>")'`, and `wait 'role=button[name="新規チャット"]'`. Works when the material is on the left (`role=main`) and the chat on the right: `open-material` prints 「左側: PDF（<count> ページ）」 or 「左側: ノートブック」 and exits with zero.
  - A `.md` or `.txt` material does not meet this today. The page opens, but the left side says 「利用できないコンテンツです」 and `open-material` exits non-zero. The chat beside it still works.
  - `scripts/build_index.py` indexes PDF text one page at a time. Blank pages and pages with only images have no searchable text. Notebooks still need a prebuilt index.
- **Read a PDF material**: needs an index that lists a PDF. Open it and scroll: `eval 'document.querySelector("main [data-page-number=\"44\"]").scrollIntoView()'`. Works when the page is drawn, not blank, and the count at the top follows (「44 / 148」). 「拡大表示」 and 「全体表示」 change the size next to them. The viewer loads its worker and character maps from unpkg.com.

## Chat beside a material

- **Ask beside a material**: open a material, then `ask '<question>' <name>`. The chat opens with 「この教材について質問してみましょう」. Works when `ask` prints the URL of the material as 「質問した画面」, the answer ends under the question, `scope` in `request.json` has the lecture of the material, and the last line of `system-prompt.txt` names the same course and lecture. For a question the material answers, `answer_basis.answer_type` in `trace.json` is `grounded` and `citations` names the material.
  - For a PDF, find the page number in the citation in `thread.json`. Click the source under the answer and check that the preview shows that page.
  - Without a selected passage, the AI gets the course and lecture but no reading position.
  - The paperclip in this chat offers nothing: 「追加可能な情報源がありません」.
- **Ask about a passage**: open the public LRU PDF with passage help enabled. Run `select-text '同様の流れで、E が来たときに捨てる物を決める。' 3`, `click 'role=button[name="この文を聞く"]'`, then `ask '' passage`. Check the page and text in `request.json` under `focus`, the quote above the question, and the highlight on the page. Click a page number in the reply, then 「p.3 に戻る」. A second empty send does nothing. Type a follow-up to keep the passage or remove the chip to ask without it. Open the chat from history and click the quote to see the passage again.
- **Check a question about a PDF through demo-api**: send `POST /v1/chat` with a public PDF passage in `focus`. After the answer ends, use its assistant message ID from the thread detail to send `POST /v1/messages/{message_id}/passage-question` without a body. A 200 returns the same `{text}` as `passage_question` on that answer alone. A 204 means no question and the field stays absent. Repeat after a restart. The result stays the same, with no new `passage_question` trace. With `PASSAGE_HELP_ENABLED=false`, the POST returns 404 and saved chats remain readable.
- **See what an answer is based on**: under a grounded answer, `click 'role=button[name=/件の引用元/]'`, then `click '[data-slot=citation-source-card] >> nth=0'`. Works when a dialog with the name of the material shows a passage, and that passage starts like the block with the same `block_id` in `trace.json`. An answer that is not based on the materials has no such button. For a `.md` material the dialog also says 「利用できないコンテンツです」 above the passage.
- **Continue an earlier chat**: on the page of the same material, `click 'role=button[name="チャット履歴"]'`, then `click 'role=dialog >> role=button[name="<first question>"]'`, and `ask` something that only makes sense after the previous answer. Works when the answer follows on from it, `request.json` has `thread_id` and no `scope`, and `thread.json` has all messages in order. After `stop` and `start` without `--fresh`, the chat is still in the list and opens with its answer. 「新規チャット」 starts over with an empty chat.
- **Get no answer**: `stop`, then `OMLX_BASE_URL=http://127.0.0.1:9/v1 ./verify.mjs start --fresh` (with `LLM_PROVIDER=omlx`), and `ask`. Works when a red line above the input says that no answer came, the question stays on the screen, and the input can be used again. The line does not name the cause; `ask` prints it from the log, and exits non-zero. `status` fails at 「AI」 in this state.

## Chat from the course and lecture screens

- **Ask with a material attached**: on the course screen (`open /`, then click the course) or a lecture screen, `click 'role=main >> form button >> nth=0'` (the paperclip has no name), choose a material in the dialog, `press Escape`, and `ask`. Works when the name of the material is shown in the input before sending, the chat opens on its own page, and `references` is in both `request.json` and `thread.json`.
  - The AI is not told about the attachment: it is not in `system-prompt.txt` or `trace.json`, and the AI cannot name the attached material.
