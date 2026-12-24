# open-quri shared agent instructions

This repository is the single source of truth for agent instructions and Skills
shared by open-quri and its private consumer repository. Keep private product,
infrastructure, and operational details in the private repository.

## Language

- Write README files, code comments, docstrings, test descriptions, PRs, and
  commits in Japanese.
- Write agent instructions, Skills, and code identifiers in English.

## TDD

Use the Red-Green-Refactor cycle: write one failing test for one behavior,
confirm that it fails for the intended reason, implement the minimum needed to
pass, and refactor only after Green. Do not skip tests for apparently simple
code or implement speculative behavior.

## YAGNI

Design with foresight but implement only what the current requirement needs.
Do not add fields, columns, methods, abstractions, or public API surface for a
hypothetical future use. Prefer omission in public contracts because adding a
field later is non-breaking while removing one is not.

## SOLID

Follow the SOLID principles. Single responsibility applies to every change: a
module, class, or function has one reason to change. When a change would give
it a second reason, split it instead of extending it.

- Open-closed: add behavior behind an existing boundary instead of editing
  every place that branches on the case.
- Liskov substitution: an implementation works wherever its interface is
  expected, without the caller checking which one it has.
- Interface segregation: keep an interface small enough that no client depends
  on methods it does not use.
- Dependency inversion: inner layers define the abstractions they need and
  outer layers implement them. Inner layers do not import outer layers.

SOLID does not override YAGNI. Introduce an abstraction when a second
implementation or a real boundary exists, not in anticipation of one.

## Make invalid states unrepresentable

When a combination of values must never occur, shape the type, contract, or
schema so it cannot be written, instead of allowing it and rejecting it in
validation. State a kind explicitly rather than leaving it to be inferred from
which optional fields are present.

## Ubiquitous language

Call the same thing by the same word in the UI, docs, code, and public
contract. Do not use two words for one thing or one word for two things. When
the UI language and the code language differ, record the mapping where the
term is defined.

## Threat model

open-quri's `docs/threat-model.md` states what Quri protects, from whom, and
what it deliberately does not protect against. The cloud and desktop versions differ.
Read it before adding or rejecting a security measure, judging a vulnerability
finding, or touching credentials, stored learner data, file access, or
AI-generated content.

- Do not add a measure that only helps against something it rules out.
- Do not ask the user about a premise it already answers.
- When a change makes it wrong or the user settles a premise, update it in the
  same PR.

## PR hygiene

Before submitting work:

- In open-quri, prove behavior changes in the real app with the `verify` Skill,
  including its check by an agent that did not write the change.
- Remove passing `xfail` markers, stale import fallbacks, skips, commented-out
  tests, dead code, unused mocks, and avoidable lint/type suppressions.
- Make comments explain why or why-not and ensure they describe current
  behavior. Update stale names across code and documentation.
- Ensure test names match their assertions and documentation matches the
  implementation.
- Stage files explicitly and inspect the staged file list before committing.
- Keep build artifacts and unrelated files out of the change.

## After opening a PR

Opening a pull request in open-quri does not finish the work. After opening it
and after every push, follow both CI and the SonarQube Cloud analysis of the
head commit, without being asked:

- Read the analysis with the `sonarqube-cloud-diagnosis` Skill. Read the
  findings even when the quality gate passes; it can pass with open issues.
- Resolve every finding the PR introduced: fix it, or, when that Skill's
  criteria allow ignoring it, change its status in SonarQube Cloud with the
  reason, or request the change from a developer who has a token. Then check
  again. Ask the user only about the ones that Skill leaves to them.
- Report the PR as ready only when CI passes and no finding is left except
  those, and list them with the reason.

## Shared Skills

Shared Skills live in `.claude/skills/`. `.agents/skills/` exposes those same
directories to Codex through relative symlinks. Do not duplicate their content
in a consumer repository.
