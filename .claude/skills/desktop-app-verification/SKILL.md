---
name: desktop-app-verification
description: Use when running, operating, or screenshotting the desktop app (apps/desktop) to check a change in the real app, including in a headless cloud session.
---

# Desktop App Verification

`pnpm verify` runs the built Electron app with the real Python backend and drives its window from the shell. Only services outside the app are replaced (`apps/desktop/verify/fakes/`), so no account or network access is needed. Run every command from `apps/desktop`.

## Setup

Once per checkout, from the repository root:

```bash
pnpm install --frozen-lockfile
(cd apps/desktop/backend && uv sync --locked)
```

On headless Linux, `xvfb-run` must be installed. The first start downloads the Electron binary from GitHub.

## Loop

```bash
pnpm verify start --fresh   # build, wipe the previous data, launch
pnpm verify status          # running? current code? signed in?
pnpm verify sign-in         # finish both sign-ins and open learning-app
pnpm verify snapshot        # read the screen as text
pnpm verify screenshot name # prints the image path; look at the image
pnpm verify stop
```

- `start` builds the main process and learning-app every time. Restart after changing either; restart with `--no-build` after changing only the Python backend.
- Run `status` before you trust what you see, and after switching branches or editing. It only reads, and exits non-zero when nothing is running or when the running app does not contain the current code; it lists the changed files.
- Without `--fresh`, `start` keeps sign-ins, threads, and artifacts. Use stop, then start, to check that data survives a restart.
- `click`, `fill`, and `wait` take Playwright selectors. Prefer the roles and names that `snapshot` prints: `pnpm verify click 'role=button[name="送信"]'`.
- Generated HTML materials run in a frame. `snapshot` lists it as `[frame=1]`; prefix the selector to act inside it: `pnpm verify click 'frame=1 role=button[name="次へ"]'`.
- A selector must match one element. When several match, such as one 「HTML教材を開く」 per answer, append `>> nth=-1` for the last.
- A command exits non-zero when it fails, for example when an element does not appear within 10 seconds.

## Deciding what the AI answers

Each `reply` is the answer to one model request, used in order. When none is left, the model returns a fixed sentence. A tool call needs a second `reply` for the text after the tool returns.

```bash
pnpm verify reply @/tmp/tool-call.json
pnpm verify reply '[{"type":"text","text":"教材を作りました。"}]'
```

```json
[{"type":"tool_call","name":"write_html_artifact","arguments":{"title":"…","html":"<!doctype html>…"}}]
```

`.verify/model-requests.jsonl` holds every request body the model received (instructions, tools, tool results), one per line. Use it to check what a change tells the model:

```bash
jq -r '.tools[].name' .verify/model-requests.jsonl | sort -u
tail -n 1 .verify/model-requests.jsonl | jq -c '.input[] | select(.type == "function_call_output")'
```

## Sign-in states

To check the setup screen itself, skip `sign-in` and act step by step: `click '#quri-login'` then `approve quri`; `click '#chatgpt-login'` then `approve chatgpt` or `deny chatgpt`. URLs the app opens in the OS browser are logged as `[opened]` in `.verify/app.log`.

## Main process and OS dialogs

`eval` runs an expression in the page, `eval-main` in the main process with `electron` in scope. Replace a native dialog before clicking what opens it:

```bash
pnpm verify eval-main 'void (electron.dialog.showOpenDialog = async () => ({ canceled: false, filePaths: ["/tmp/materials"] }))'
```

## Evidence

- `.verify/app.log` records every command (`[verify]`) in order with the app's own log, so it shows both what was done and what followed. `.verify/model-requests.jsonl` holds the model's side.
- Both survive a restart, and `start --fresh` erases them. Screenshots with the same name are overwritten. Copy what you need out of `.verify/` first.
- Do not rely on the screen alone for stored data. Read it from `.verify/data/backend/` as well, for example the SQLite files and `local-api/artifacts/`.

## Running side by side

State is kept in `apps/desktop/.verify`, so one checkout runs one app. Use a separate git worktree to run another, with its own Setup. The ChatGPT sign-in callback uses the fixed port 1455, so only one app on the machine can be signing in to ChatGPT at a time; once signed in, they do not interfere.

## When something fails

- `.verify/app.log`: main process, backend (`[backend]`), page console, and page errors.
- `.verify/daemon.log`: the process that holds the app and the fakes.
- A page stuck in a synchronous loop needs a restart.
- When the app or its daemon died, or a command hangs, `stop` cleans up what is left. A command is cut off after 30 seconds.
- `sign-in` failing with 「バックエンドでエラーが起きました。」 and `Address already in use` in `app.log` means that another app holds port 1455.
- dbus errors in `app.log` are expected on headless Linux.

## Reporting

State what was exercised and what was replaced. This does not cover real ChatGPT or Quri accounts, staging, the quality of real model answers, PDF materials, the packaged app, or macOS- and Windows-only behavior. Never describe those as verified.
