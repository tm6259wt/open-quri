---
name: stacked-pr-workflow
description: Use when shipping one feature as a stack of small PRs, possibly with several agent sessions in parallel - opening drafts, getting them to ready, answering Qero/Codex reviews, keeping the stack in sync after a squash merge, and coordinating branches with other sessions.
---

# Stacked PR Workflow

Ship a feature as small PRs stacked on each other (each PR's base is the PR below it), from draft to merge. Commit and PR text rules are in `git-workflow`. The user merges; never merge yourself.

## 1. Draft to ready

1. Before every push, run the tests, lint, format, and type checks locally. Check each command's exit code; a pipe (`| tail`) hides failures.
2. Open the PR as a draft. Watch CI and the SonarCloud quality gate yourself; do not wait to be asked. To read the gate and resolve its findings, use `sonarqube-cloud-diagnosis`.
3. When both pass and no finding is left to resolve, mark it ready and add the `qero` label. Codex reviews once when the PR becomes ready.
4. CI may skip slow jobs on drafts and run them only once the PR is ready (see the repository's CI workflow). Watch CI again after marking ready; the required check is the one to wait for.
5. If a check fails for a reason unrelated to the PR (a flaky test, a cancelled SonarCloud analysis), rerun only the failed job. SonarCloud runs on push, so a CI rerun does not redo its analysis; check the gate itself.

## 2. Answering reviews

- Read all reviews and comments with `gh api ".../pulls/<n>/reviews?per_page=100" --paginate` (and `comments`, and `issues/<n>/comments`). Without `--paginate` only the first 30 come back and newer reviews, including approvals, are missed.
- Compare timestamps in UTC. GitHub returns UTC; a local time zone filter silently drops comments.
- After fixing a finding, reply in its thread with three things: the commit, how it was fixed, and how it was verified.
- After pushing fixes, comment `@codex review`. Qero re-reviews when the label is re-applied; do not re-apply it after Qero already approved.
- If the user decides not to fix a finding, reply with the decision and its reason, and record the accepted effect in the PR description.

## 3. After a squash merge: merge, never rebase

When a PR in the stack is squash-merged, update only the PR directly above it. Do not rebase or force-push the stack: that reruns CI and review on every PR whose content did not change.

```bash
# PR above the merged one. NEW_BASE: the branch it now targets (main, or the merged PR's base)
git fetch origin
git diff --quiet origin/<NEW_BASE> <old-tip-of-merged-PR> && echo same-tree   # must print same-tree
git merge -s ours origin/<NEW_BASE> -m "Merge branch '<NEW_BASE>' into <branch>"
git diff --quiet <old-head> HEAD && echo tree-unchanged
git push origin <branch>
```

- A plain `git merge` usually conflicts: the merge base is the old base, so the squashed changes arrive from both sides.
- `-s ours` is safe only when the new base's tree equals the merged PR's last tree. If the base also gained PRs from outside the stack, `-s ours` silently drops them. Then restore those files: `git checkout origin/<NEW_BASE> -- $(git diff --name-only <old-tip-of-merged-PR> origin/<NEW_BASE>)` and commit.
- Afterwards, confirm the PR's file count on GitHub is unchanged, and that the PRs above it still show the same diff. They compare against the old tip of their base, so they need no push.
- The merge commit disappears when that PR is squash-merged in turn.

## 4. Merge order

Only a PR whose base is `main` is ready to merge. With auto-delete of merged branches, merging it retargets the next PR to `main`. Merging a PR into a non-main base folds it into the PR below, and the two land as one squash commit. When guiding the user, give the order as a table: PR, what it does, and who updates the next PR after it merges.

## 5. Several sessions on one stack

- Each branch has one owning session. Never push to another session's branch; ask the owner.
- Before pushing to a branch that others build on, tell the sessions above. Say what changes, which files, and whether it is a force-push. You need not wait for a reply, but send it before the push.
- After a restack or merge, give the new head SHAs, so the other session can verify with `git merge-base --is-ancestor` and compare file counts.
- For a single-instance resource (a desktop app, a port), the session that started it stops it, and asks the user first because the user may be using it.
- Treat another session's report as a claim. Check the diff, CI, or files before telling the user it is done.

## 6. Triage review findings

| Finding | Where to fix |
|---|---|
| On an open PR, must fix before merge | That PR |
| On a merged PR | A new PR cut from `main` |
| Changes a shape shared by several PRs (a result format, a shared module) | A new PR at the top of the stack, so lower PRs keep their CI and approvals |
| Can wait | An issue; reply in the thread with its number |

Present the triage to the user with a recommendation before acting on more than a couple of findings.

## 7. Matching another implementation

When code must agree with another implementation (for example, counting what a renderer will draw), treat the real implementation as the oracle. Generate many random inputs, compare, and commit the generated cases as a fixture with the script that regenerates them. Drive the oracle with the same options as production. Stop when the remaining mismatches are inputs nobody writes. Name them in the PR, and add a runtime cross-check that reports a mismatch instead of silently acting on it.

## Checklist

- [ ] Local checks passed with exit codes checked before each push?
- [ ] CI and SonarCloud green before ready + `qero`, and CI watched again after ready?
- [ ] Reviews read with `--paginate`, times compared in UTC?
- [ ] Every addressed thread has a reply with commit, fix, and verification?
- [ ] After a squash merge: same-tree checked, merged with `-s ours`, file count unchanged, no force-push?
- [ ] Sessions above notified before pushing a shared branch?
