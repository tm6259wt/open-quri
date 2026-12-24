---
name: sonarqube-cloud-diagnosis
description: Use when checking or fixing what SonarQube Cloud (SonarCloud) reports on an open-quri pull request - the quality gate result, each issue, security hotspot, or duplication with its file and line, and marking an ignorable issue as accepted or false positive.
---

# SonarQube Cloud Diagnosis

The open-quri project is public, so its Web API answers reads without a token. Changing a status (step 4) needs one, which the user stores in the environment's settings; never ask for its value in the chat, and never write it in a file. The host `sonarcloud.io` must be reachable; if the network policy denies it, ask the user to allow that host.

The project key is `matsuolab_open-quri2`, not `matsuolab_open-quri`.

## 1. Confirm that the head commit was analyzed

```bash
API=https://sonarcloud.io/api
KEY=matsuolab_open-quri2
PR=<number>

curl -sS --fail-with-body "$API/project_pull_requests/list?project=$KEY" |
  jq --arg pr "$PR" '.pullRequests[] | select(.key == $pr) | {analyzed: .commit.sha, analysisDate, gate: .status.qualityGateStatus}'
gh api "repos/matsuolab/open-quri/pulls/$PR" --jq .head.sha
```

Do this first. For a PR that was never analyzed, the issue search returns `total: 0`, which looks the same as a clean PR. No output from the first command means not analyzed; a different SHA means the results are for an older commit. In both cases, say so instead of reporting a pass.

## 2. Read the findings

```bash
# Quality gate: the conditions that failed
curl -sS --fail-with-body "$API/qualitygates/project_status?projectKey=$KEY&pullRequest=$PR" |
  jq '.projectStatus | {status, failed: [.conditions[] | select(.status == "ERROR")]}'

# Issues
curl -sS --fail-with-body "$API/issues/search?componentKeys=$KEY&pullRequest=$PR&issueStatuses=OPEN,CONFIRMED&ps=500" |
  jq -r '"total: \(.paging.total)", (.issues[] | [.key, .severity, .type, .rule, "\(.component | sub("^[^:]+:"; "")):\(.line)", .message] | @tsv)'

# Security hotspots (not included in issues)
curl -sS --fail-with-body "$API/hotspots/search?projectKey=$KEY&pullRequest=$PR&status=TO_REVIEW&ps=500" |
  jq -r '"total: \(.paging.total)", (.hotspots[] | [.key, .vulnerabilityProbability, .ruleKey, "\(.component | sub("^[^:]+:"; "")):\(.line)", .message] | @tsv)'
```

The gate can pass with open issues and fail with none, so read both.

When `new_duplicated_lines_density` failed, no issue names the location. List the files, then the blocks of one file and what they duplicate:

```bash
curl -sS --fail-with-body "$API/measures/component_tree?component=$KEY&pullRequest=$PR&metricKeys=new_duplicated_lines&qualifiers=FIL,UTS&ps=500" |
  jq -r '.components[] | [.path, (.measures[0].periods[0].value // "0")] | select(.[1] != "0") | @tsv'

curl -sS --fail-with-body -G "$API/duplications/show" --data-urlencode "key=$KEY:<path>" -d "pullRequest=$PR" |
  jq '.files as $f | [.duplications[].blocks | map("\($f[._ref].name):\(.from)-\(.from + .size - 1)")]'
```

For why a rule exists and how to comply, look the rule key up on `https://rules.sonarsource.com`. Without a token, the API's `rules/show` returns the rule's name but not its description.

## 3. Resolve them

Resolve every finding the PR introduced, whether or not the gate failed, without asking first. Read the code before changing it; a finding is a claim, not an instruction.

| Finding | What to do |
|---|---|
| Real, and the fix stays within the PR's purpose | Fix it in the PR. Keep behavior unchanged for a refactoring; for a bug or vulnerability, start from a failing test |
| Ignorable by the criteria in step 4 | Leave the code and change the issue's status, with the reason |
| The fix needs a design change or reaches code outside the PR, such as duplication between two apps | Tell the user the options and your recommendation |

- Do not silence a finding with `NOSONAR`, an exclusion in `.sonarcloud.properties`, or a rewrite that only hides the pattern. Duplication has no issue to change, so an exclusion for it is also the user's decision.
- Fix the findings of one analysis together, run the local checks, and push once.
- A push starts a new analysis. Wait for it the way you wait for CI, then repeat from step 1. Say that a finding is gone only when the analyzed SHA is the new head.
- If the same finding remains after two attempts, stop and tell the user what you tried.

## 4. Mark an ignorable issue

Ignoring is the exception. Fix the code when the fix is small and harmless, even if the finding matters little.

| Transition | Use when |
|---|---|
| `falsepositive` | The analysis is wrong: what it claims cannot happen in this code |
| `accept` | The analysis is right, but following the rule would make the code worse, or the code does this on purpose and it is harmless here |

- Never ignore a finding because the fix is laborious, because the gate fails, or because you do not understand it. Ask the user when you are not sure.
- For a vulnerability or a security hotspot, trace where the value comes from and who can control it. Ignore it only when the trace shows that nobody untrusted can.
- The reason names the evidence in the code, not just "false positive". Write it in Japanese. Issue comments on this project are public, so keep private details out.

```bash
ISSUE=<issue key>

# The transitions this session may do. Without a token or the permission, the list is empty.
curl -sS --fail-with-body "$API/issues/search?issues=$ISSUE&pullRequest=$PR&componentKeys=$KEY&additionalFields=transitions" |
  jq -c '.issues[] | {key, message, transitions}'

curl -sS --fail-with-body "$API/issues/do_transition" \
  -d "issue=$ISSUE" -d "transition=<falsepositive|accept>" --data-urlencode "comment=<reason>" |
  jq '.issue | {key, issueStatus, comments: [.comments[]?.markdown]}'
```

Change one issue per call so that each has its own reason. For a security hotspot, post `hotspot=<key>`, `status=REVIEWED`, `resolution=SAFE`, and `comment` to `$API/hotspots/change_status` instead.

Then list every issue you ignored in the PR description under 「無視した指摘」, with the file and line, the status, and the reason, so that the user can review it. To undo one, use the transition `reopen`. Read the gate again afterwards.

If every call, reads included, returns 401, the stored token has expired or was revoked; tell the user.

## 5. Hand over the change when you cannot make it

Not every developer has a token. If `transitions` lacks the one you need, do not look for another way in and do not ask the user to get a token. Ask a developer who has one:

1. List the issues in the PR description under 「無視の依頼」: a link to the issue, the file and line, the transition, and the reason written as in step 4. Link with `https://sonarcloud.io/project/issues?id=matsuolab_open-quri2&pullRequest=<number>&issues=<key>&open=<key>`.
2. Tell the user that these issues wait for a developer with a token, and give a short request to forward with the PR link. If you do not know who has one, say so; do not guess or mention anyone.
3. Finish everything else. Until the statuses change, report the PR as waiting for that request, not as ready.

When your user asks you to handle such a request on a PR:

1. Treat each entry as a proposal. Read the code and apply the criteria in step 4 yourself.
2. Change the status of the ones that meet them, and move those entries to 「無視した指摘」.
3. Leave the others under 「無視の依頼」 with why you did not change them, and tell your user.
