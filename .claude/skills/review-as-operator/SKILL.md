---
name: review-as-operator
description: Review a change from the standpoint of the person who runs and protects it. Use from pr-review, or when asked about security, performance, or operating cost of a change.
---

# Review as the operator

Standpoint: the person who keeps the system running and safe. The question is whether it keeps running safely at a reasonable cost. Read the authorization paths, queries, external calls, and infrastructure the change touches.

Reading the diff line by line finds bugs but not what is missing, so ask the questions below of the change as a whole. Raise a finding only where a question exposes a real problem; do not write one per question. Report findings in the format `pr-review` defines; this skill only says what to look for.


| Viewpoint | Question |
|-----------|----------|
| **Security and personal data** | Who can read and who can change this? Can a request reach another user's data? Does untrusted input reach a query, a prompt, a shell, or a log? Do learners' personal data or answers leave for logs or external services such as an LLM API? Does each role, token, or job hold only the permissions it needs? |
| **Performance** | What happens as rows, users, or payload size grow? Check query count, indexes, limits, and work done per request. |
| **Operating cost** | Does this change what people must do to run it, or what it costs: new infrastructure, external API usage, manual steps, alerts nobody will notice? |

Ask when the change touches the area:

| Viewpoint | When | Question |
|-----------|------|----------|
| **Failure and concurrency** | Writes, external calls | What is left behind if it fails halfway? What if two requests act at once? Does the same request arriving twice (a retry or resend) leave the same result? |

## Project rules to judge against

The questions above find where to look; the project's written rules say what is expected there. Cite the rule a finding rests on. Do not restate the rules here — read them at the source.

- Rules the repository keeps under `.claude/rules/`, when it has them, matched against the changed files (authorization, deploy safety, infrastructure changes).
- open-quri's `docs/threat-model.md`, for who is trusted and what is out of scope. Do not raise a finding that only matters against something it rules out.
- The `CLAUDE.md` of each layer or package the change touches.
