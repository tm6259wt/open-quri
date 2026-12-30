---
name: web-app-verification
description: Use when running, operating, or screenshotting the web app (apps/learning-app connected to apps/demo-api) to check a change in the real app, including what the real AI was given and what it answered.
---

# Web App Verification

`verify.mjs` runs learning-app and demo-api with `pnpm dev` and drives the screen in Chromium from the shell. Nothing is replaced: the AI, its model, and the material index are the ones in `apps/demo-api/.env`. Only the chats and the records go to a folder of their own, so the developer's chats are not touched. Run every command from `.claude/skills/web-app-verification/scripts`.

When the change needs no answer from the AI, `pnpm dev:mock` is enough. [features.md](features.md) lists what the app does and what shows that it works.

## Setup

Once per checkout, from the repository root:

```bash
pnpm install --frozen-lockfile
(cd apps/learning-app && pnpm exec playwright install --only-shell chromium)
```

demo-api also needs `apps/demo-api/.env` and a material index. Git ignores both; `apps/demo-api/README.md` says how to make them. Never open or print `.env`: `start` names what is missing.

## Loop

```bash
./verify.mjs start --fresh     # demo-api, learning-app, and Chromium, without earlier chats
./verify.mjs status            # usable? one line per check
./verify.mjs open-material     # home, course, first material; pass a title to open another
./verify.mjs ask 'この教材の要点を 1 文で教えてください。' beside-material
./verify.mjs stop              # the evidence stays
```

- Run `status` before you trust what you see. It checks that the material files are served, that the screen shows the courses of demo-api, that the AI answers a short question, and that the running code is current. It exits non-zero when one of them fails. It adds nothing to the chats.
- `open-material` exits non-zero when the page opens but the left side shows no material, as with every `.md` material today. The page stays open and the chat beside it works, so `ask` can follow.
- `ask` types into the chat of the screen that is open, sends, waits up to 3 minutes for the answer to end, and saves the evidence under the name you give. Read 「質問した画面」 in its output to see where you asked. It exits non-zero with the reason when no answer comes. A local model often takes 20 to 40 seconds.
- Without `--fresh`, `start` keeps the chats. Use `stop`, then `start`, to check that they survive a restart.
- A saved change to learning-app shows at once, and demo-api restarts itself after a change in `apps/demo-api/src` or `packages/chat-core/src`. Do not save one while an answer is arriving. After a change to other Python packages, `.env`, or a lock file, `status` fails until you `stop` and `start`.
- `click`, `fill`, and `wait` take Playwright selectors. Prefer the roles and names that `snapshot` prints: `./verify.mjs click 'role=button[name="新規チャット"]'`. Pass a selector to `snapshot` to read one part of the screen: `./verify.mjs snapshot 'role=main'`.
- A command exits non-zero when it fails, for example when an element does not appear within 10 seconds.

## Evidence

`ask` writes the files below to `apps/demo-api/data/verify/evidence/<time>-<name>/`. `keep <name>` saves the screen as it is: `summary.md`, `screen.png`, and `screen.txt`. No command deletes evidence. Git ignores it because it holds material text and questions: look at every file before you show one outside.

| File | What it shows |
|---|---|
| `summary.md` | The commit, uncommitted files, the screen it was asked on, question, answer, and searches |
| `before.png`, `screen.png`, `screen.txt` | The question typed in, and the screen after the answer, as an image and as text |
| `request.json` | What the screen sent to demo-api: the question, its scope, and attached materials |
| `system-prompt.txt` | The instructions the AI was given. The last line names the course and lecture it was told |
| `trace.json` | The question the AI was given, each search with its results, the blocks it based the answer on, the model, and the index (`QURI_TRACE`) |
| `thread.json` | The chat as demo-api saved it |
| `log.txt` | Both servers and the page console during the answer |

To say what reached the AI, compare `request.json` with `system-prompt.txt` and `trace.json`: what is only in the first did not reach it. Know the limits of the trace:

- Each search result is cut to 120 characters. The AI gets the whole block.
- The AI also gets the earlier messages of the chat. They are only in `thread.json`.
- A search beyond the limit of 5 per answer is refused, and is listed with 0 results.
- `answer` is the final text. The screen also shows what the AI wrote between searches.
- A question that got no answer has no trace. Read `log.txt`.

## Use the public PDF

Use [LRU で何を捨てるか](fixtures/lru.pdf) for public screenshots. The three slides are original material. Page 2 puts the times in a bitmap. Only its caption should appear in search results.

Run these commands from the scripts directory after setup. The index builder uses the embedding provider configured for demo-api.

```bash
(cd ../../../../apps/demo-api && mkdir -p data && uv run python scripts/build_index.py \
  --materials-dir ../../.claude/skills/web-app-verification/fixtures --output data/lru.sqlite)
INDEX_DB_PATH=data/lru.sqlite MATERIALS_DIR=../../.claude/skills/web-app-verification/fixtures ./verify.mjs start --fresh
./verify.mjs status
./verify.mjs open-material
./verify.mjs ask 'LRU ではキャッシュが満杯になったとき何を捨てますか' lru
```

Expect 「左側: PDF（3 ページ）」. Look for `"page_number": 1` in the citation in `thread.json`. Expand the sources under the answer and click the card marked **p.1**. The preview should show **1 / 3**. Run `./verify.mjs stop` when done.

To rebuild the PDF, install Noto Sans CJK JP and run `node ../fixtures/build.mjs` from the scripts directory. Playwright prints [lru.html](fixtures/lru.html) with Chromium.

## Another index

Environment variables win over `.env`, so another index or another model needs no edit. Paths start at `apps/demo-api`:

```bash
INDEX_DB_PATH=data/index.omlx.sqlite MATERIALS_DIR=data/materials ./verify.mjs start --fresh
```

The index and `MATERIALS_DIR` belong together; `status` fails when the files of the index are not there.

## Running side by side

`pnpm dev` pins the ports 5173 and 8001, so one machine runs one instance. `start` refuses when they are taken. `stop` ends only what `start` began; do not stop a `pnpm dev` that someone else started. To compare two versions or settings, run them one after the other with the same question, and compare the evidence.

A new worktree has no `.env`, index, or materials. Link them from the main checkout:

```bash
ln -s <main checkout>/apps/demo-api/.env apps/demo-api/.env
mkdir -p apps/demo-api/data
ln -s <main checkout>/apps/demo-api/data/{index*.sqlite,materials*} apps/demo-api/data/
```

Its evidence goes away with the worktree. Copy it out first.

## When something fails

- `apps/demo-api/data/verify/run/app.log` has everything in order: every command (`[verify]`), both servers, the trace, the page console (`[console]`), and page errors. `start --fresh` erases it.
- `start` prints that log when it fails. 「MSW モックモードで起動します」 is followed by what demo-api lacks.
- When the app died or a command hangs, `stop` cleans up what is left.
- `uv sync` in another package, such as the Setup of `desktop-app-verification`, removes what demo-api needs from the shared environment. `start` puts it back, so do not run it while this app is up.

## Reporting

State the commit, the model, the index, and the question. One answer is one sample: the same question can lead to other searches and another answer the next time. This does not cover the cloud backend, sign-in, or other AI providers than the one in `.env`. Never describe those as verified.
