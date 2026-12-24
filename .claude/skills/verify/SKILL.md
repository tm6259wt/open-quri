---
name: verify
description: Use before committing a behavior change and before reporting a pull request as ready, to prove the change works in the real app. Covers the finish conditions, the evidence to leave in the PR, and the independent check by an agent that did not write the change.
---

# Verify

Passing tests, type checks, and builds do not show that a change works. Run the real thing and look at the result.

Pull requests here may be merged without a human review, so nobody else catches what the author assumed. The independent check in step 3 fills that role.

## 1. Set the finish conditions first

Before implementing, write what must be observable when the change is done, one line each, in the PR description under 「完了の条件」. Take them from the issue or the request, including error cases. Each one names an action and its visible result, not a mechanism:

- Good: 「フォルダを外すと、一覧から消え、AI に渡る一覧にも出ない」
- Bad: 「フォルダの削除処理を実装する」

If a condition changes along the way, update it and say why in the PR.

## 2. Check the change yourself

Before each commit that changes behavior, exercise the changed behavior in the real app. Pick the check by what the change touches:

| Change | Check | Evidence |
|---|---|---|
| Desktop app: screen or flow | Walk the changed flow with `desktop-app-verification` | The commands and the lines of `snapshot` that show the result; look at the `screenshot` too |
| learning-app, web only | Run `pnpm dev:mock` and walk the flow in Chromium | Same as above |
| Stored data | Write, stop the app, start it again, read it back both on the screen and in the stored file | The value before and after the restart |
| Migration or parser | Run it on data saved by the previous version | The input and the output |
| What the AI is told or can do | Read `.verify/model-requests.jsonl` after the flow | The relevant part of the request or tool result |
| Sign-in or an external service | Drive success, refusal, and retry against the stand-ins | The screen in each state |
| CLI, script, or workflow | Run the actual command | The command, its output, and its exit code |

For a bug fix, reproduce the bug before the fix with the same steps, so the check is known to be able to fail.

[features.md](features.md) lists what the desktop app does and what shows that each feature works. Check the entries the change could affect, not only the one it targets. When a change adds, removes, or alters a feature, update its entry in the same PR.

A change to documentation, tests, or comments only needs neither this step nor the next.

## 3. Have another agent check it

After the last push and before reporting the PR as ready, start a fresh subagent that did not write the change. Do not fork yourself: a fork inherits your conclusions.

Give it only:

- the repository path, the base, and the head commit
- the finish conditions
- the prompt below

Do not give it your reasoning, your results, or the PR's 「確かめたこと」. It tends to confirm what it is told.

```text
Independently check a change you did not write. Your job is to find where it does not work.
Repository: <path>. Base: <ref>. Head: <sha>.
Finish conditions: <the list>
Work in a new git worktree at the head commit, outside the repository, set it up as desktop-app-verification says, and remove it when done.
Read the diff, then .claude/skills/verify/SKILL.md (step 2) and features.md, and exercise each condition in the real app. Also try what the author may not have considered: empty, repeated, interrupted, and refused actions, a restart, and the neighbouring features.
Do not edit the code, push, or post anything. Do not read the PR description or its comments.
Report for each condition 確認済み, 満たさない, or 未確認, with the exact commands and what you observed. Reading the code is not enough for 確認済み. List other problems separately, with steps to reproduce them.
```

The new worktree gets its own app and data, so yours can keep running, except while either is signing in to ChatGPT.

Then act on the report:

- Fix each 満たさない, push, and start a new subagent on the new head with the conditions that failed and those the fix could affect. The other results still count. If the change itself was reworked, check every condition again.
- Do not chase every small finding. Once every condition is met, list the rest in the PR instead of starting another round.
- Reproduce any other problem yourself. Fix it if the PR caused it; otherwise report it to the user.
- If you disagree with a finding, show the run that disproves it. Do not argue from the code.
- If your tool has no subagents, ask the user to have a new session do it. Until then, write that the independent check has not been done.

## 4. Leave the evidence in the PR

Write 「確かめたこと」 in the PR description:

| 完了の条件 | 結果 | 証拠 |
|---|---|---|
| 1 行に 1 つ | 確認済み・満たさない・未確認 | 動かしたコマンドと、見えた結果 |

- Before collecting evidence, `pnpm verify status` must report that the app runs the current code.
- Say which commit the independent check covered and what it found, including what was fixed because of it.
- Write 未確認 with the reason when a check could not run. Real accounts, staging, real model answers, macOS, and Windows are 未確認 from a cloud session. Never imply otherwise.
- Do not commit screenshots, and do not put local paths, account details, or real learner data in the evidence. Show screenshots to the user in the conversation instead.
