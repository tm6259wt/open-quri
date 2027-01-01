---
name: answer-evaluation
description: Use when measuring whether a change makes Quri's answers better, worse, faster, or cheaper - comparing two versions of demo-api on the same questions (waiting time, key points, wrong statements, values read from figures, tokens), estimating the OpenAI or Gemini API cost, or adding a result to docs/evaluation.md.
---

# Answer Evaluation

`evaluate` asks two versions of demo-api the same questions and records each answer, the wait, and every call to the AI. Two other AIs judge the answers without knowing which version wrote them. The same record gives the cost on a paid API.

It measures answers, not the screen. Prove that the change works with `web-app-verification` first.

Run every command from the repository root. The examples measure [questions/lru.json](questions/lru.json), three slides of our own. They take about 6 minutes and show that the tool runs. Do not quote their numbers as a result.

## 1. Decide before you measure

Write these down before the first answer arrives. A target chosen after seeing the numbers proves nothing.

- The sentences you expect to publish, each with a target: 「文の説明が、中央値で 20 秒以内に終わる」. A number without a target is an observation.
- The two commits. Read `git log <before>..<after>`. Nothing but the change under test may lie between them.
- The [question sets](#question-sets).

## 2. Ask both versions

`evaluate` needs `LLM_PROVIDER=omlx`. It reads `apps/demo-api/.env` of this checkout, or of the main checkout when this one has none, and hands the settings to both versions. Never open or print that file. `apps/demo-api/README.md` says how to make it.

```bash
git worktree add --detach ../open-quri-before <commit>
.claude/skills/answer-evaluation/scripts/evaluate ask apps/demo-api/data/evaluation/lru \
  .claude/skills/answer-evaluation/questions/lru.json \
  --before ../open-quri-before --after .
```

- The first argument is the folder for the results, a new one for each measurement. Keep it under `apps/demo-api/data/`, which Git ignores. It holds material text, questions, and answers.
- Name all question sets of a measurement in one command. They follow the folder.
- A local 30B model takes 5 to 70 seconds per answer, so run the command in the background. After an interruption, the same command continues where it stopped and asks failed questions again.
- Other use of the same AI distorts the times. `--yield-to <file>` pauses while that file, such as the log of another demo-api, is being written.
- Each version is asked the way its screen asks. A version that accepts a selected sentence gets the selection. An older one gets the sentence quoted in the message.
- Every prompt of a run starts with an extra line that is unique to the run. oMLX keeps prompts on disk, and without that line a question it has seen before is answered in half the time.

## 3. Have two other AIs judge

```bash
.claude/skills/answer-evaluation/scripts/evaluate sheet apps/demo-api/data/evaluation/lru
```

The command prints one folder per question set. Give each folder to two AIs in fresh sessions. Neither may be you or the model that answered, and two vendors are better than one. Tell them only the path, the name to sign with, and 「`brief.md` を読んで、そのとおりに判定してください」. Do not show them `keys/` or `answers.jsonl`. Do not say what changed either: the sheet hides the version, but an AI that knows the change can tell the versions apart by their style. Each AI writes `verdicts-<name>.json` into the folder.

## 4. Read the result

```bash
.claude/skills/answer-evaluation/scripts/evaluate report apps/demo-api/data/evaluation/lru <judge> <judge>
```

The first table has the rows of `docs/evaluation.md`. Use the second table to doubt the first:

- Explain each large difference with the time spent reading, the time spent writing, or the number of calls. Do not publish a difference you cannot explain.
- In `answers.jsonl`, read every failed answer, every wrong value, and every explanation that all judges called wrong. Compare each with the page.
- Each question is asked once, and judges waver. One or two items more or less is no difference.
- 「続きを読めそう」 is the opinion of an AI. Nobody has read on yet.

## 5. Estimate the cost

```bash
.claude/skills/answer-evaluation/scripts/evaluate cost apps/demo-api/data/evaluation/lru
```

[prices.json](prices.json) holds the prices, the exchange rate, how each model counts images, and how often learners ask, with the sources. When `checked` is more than a month old, open the sources and update the numbers and the date first.

The result is an order of magnitude. Another model thinks and writes a different amount, and Gemini's text is counted with OpenAI's tokenizer. Servers, storage, index building, and search embeddings are left out.

## 6. Record it

Add a column at the right of the table in `docs/evaluation.md` and a section for the day. Never change earlier numbers. Write down what got worse, too.

Columns are comparable only while the AI, the material, the index, and the questions stay the same. When one of them must change, measure the version of the previous column again as `--before`, and say so.

Then run `git worktree remove ../open-quri-before`.

## Question sets

`questions/lru.json` shows the format. `index` and `materials` are relative to the file, and a missing index is built from the materials. The lecture must have exactly one PDF.

- `passages` are sentences a beginner would stumble on. `must` lists one to three points that a correct explanation contains, one fact each. `quiz` also asks for the question after the explanation.
- `values` are numbers or labels that appear only inside a picture, where text search cannot find them.

Have an AI that did not build the change pick the sentences and write `must` from the page alone, before any answer exists. Leave out sentences that somebody tuned a prompt on. Plan for 30 or more, each on a page of its own. The AI answers faster about a page it has just read.

Sets made from material you may not publish stay out of the repository, and so do their answers and sheets.

## Changing the scripts

Run the tests from `apps/demo-api`:

```bash
uv run --locked --extra dev python -m pytest ../../.claude/skills/answer-evaluation/scripts
```

Then measure `lru.json` once. A fake AI does not behave like the real one.
