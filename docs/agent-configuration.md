# AI agent 設定の SSOT

open-quri は、このリポジトリが所有するコードと、consumer repositoryでも再利用
できる Claude Code / Codex 向け共通設定の Single Source of Truth（SSOT）です。
他のプロジェクトを汚染しないよう、user scope は使いません。

## 基本戦略

常時コンテキストへ積む指示は、小さな「憲法」に限定します。特定の作業でだけ
必要になる知識や手順は Skill として用意し、AIが作業内容に応じて読み込みます。

常時適用ルールに残すもの:

- 公開情報と秘密情報の境界など、読み漏らすと危険な制約
- リポジトリやpackageの所有権とSSOT
- 言語規約など、ほぼすべての変更に適用する規約
- 重要なアーキテクチャ不変条件
- どの状況でどのSkillを使うかというrouting

Skillへ置くもの:

- 特定の言語、subsystem、ファイル種別にだけ適用する実装規約
- testing、review、releaseなどの作業手順
- UI、Storybook、i18nなどの専門的なチェックリスト
- 詳細な例、参照資料、反復可能なworkflow

機械的に判定できる制約は、文章だけにせずCI、lint、testで検証します。ルールを
Skillへ移す際は一括で削除せず、代表的な作業で発見・適用されることを確認しながら
段階的に進めます。

## 配置

- `CLAUDE.md`: 最小限の常時適用ルールとSkill routing
- `AGENTS.md`: `CLAUDE.md` への相対 symlink
- `.claude/skills/<name>/SKILL.md`: 共通 Skill の実体
- `.agents/skills/<name>`: 対応する `.claude/skills/<name>` への相対 symlink

Skillの`name`と`description`には、対象となる作業、ファイル、変更の種類を具体的に
書きます。Skill本文をconsumer repositoryへコピーせず、importまたは相対symlinkで
参照します。

## 変更先の判断

- open-quriが所有するコードのルールやSkill: open-quri
- 複数のconsumerでも再利用できるルールやSkill: open-quri
- consumer固有の製品、infrastructure、運用、非公開情報: 各consumer repository

共通設定はopen-quriで検証・mergeしてから、consumer側で参照versionを更新します。
consumer内に取得されたopen-quriを、consumer固有の変更として直接編集しません。

## 検証

CI の `Agent config`（`.github/workflows/agent-config.yml`、`ci.yml` から呼ぶ）がrootとSkillのsymlink、およびSkill frontmatterを検証します。
公開する数を出す `answer-evaluation` の台本は、テストも流します。
今後は、代表的な依頼に対して期待するSkillが選択されるかを確認する軽量なevalも
追加対象とします。
