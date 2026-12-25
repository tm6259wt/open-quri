import type { Platform } from '@/lib/platform'
import type { ToolStep } from '../stores/chatStore'

type Artifact = 'slides' | 'html' | 'markdown'
type ToolKind = 'write' | 'edit' | 'restore'
type ArtifactTool = Readonly<{ artifact: Artifact; kind: ToolKind }>

/** デスクトップ版の手元のバックエンドが持つ、教材を書くツール。結果は JSON の文字列で、status が saved なら教材の ID を、refused なら断った理由を持つ */
const ARTIFACT_TOOLS: Readonly<Record<string, ArtifactTool>> = {
  write_slide_artifact: { artifact: 'slides', kind: 'write' },
  rewrite_slide_artifact: { artifact: 'slides', kind: 'edit' },
  edit_slide_artifact: { artifact: 'slides', kind: 'edit' },
  insert_slides: { artifact: 'slides', kind: 'edit' },
  delete_slides: { artifact: 'slides', kind: 'edit' },
  restore_slide_artifact_checkpoint: { artifact: 'slides', kind: 'restore' },
  write_html_artifact: { artifact: 'html', kind: 'write' },
  rewrite_html_artifact: { artifact: 'html', kind: 'edit' },
  edit_html_artifact: { artifact: 'html', kind: 'edit' },
  restore_html_artifact_checkpoint: { artifact: 'html', kind: 'restore' },
  write_markdown_artifact: { artifact: 'markdown', kind: 'write' },
  rewrite_markdown_artifact: { artifact: 'markdown', kind: 'edit' },
  edit_markdown_artifact: { artifact: 'markdown', kind: 'edit' },
  restore_markdown_artifact_checkpoint: { artifact: 'markdown', kind: 'restore' },
}

/** 教材の種類ごとの、結果の ID の欄と、欄に開く・書き換えを知らせる Platform の操作 */
export const ARTIFACTS = {
  slides: { idField: 'artifact_id', open: 'openSlideArtifact', changed: 'slideArtifactChanged' },
  html: { idField: 'artifact_id', open: 'openHtmlArtifact', changed: 'htmlArtifactChanged' },
  markdown: {
    idField: 'artifact_id',
    open: 'openMarkdownArtifact',
    changed: 'markdownArtifactChanged',
  },
} as const satisfies Record<
  Artifact,
  { idField: string; open: keyof Platform; changed: keyof Platform }
>

export function artifactToolOf(toolName: string): ArtifactTool | null {
  return Object.hasOwn(ARTIFACT_TOOLS, toolName) ? ARTIFACT_TOOLS[toolName] : null
}

/** 終わった教材のツールの結果（JSON のオブジェクト）。書いている途中や、教材のツールでないとき、JSON でないときは null */
function resultOf(step: ToolStep): { tool: ArtifactTool; result: Record<string, unknown> } | null {
  const tool = artifactToolOf(step.toolName)
  const result = step.output?.result
  if (tool === null || step.status !== 'completed' || typeof result !== 'string') return null
  try {
    const parsed: unknown = JSON.parse(result)
    if (typeof parsed !== 'object' || parsed === null) return null
    return { tool, result: parsed as Record<string, unknown> }
  } catch {
    return null
  }
}

/** 教材のツールが書き終えた教材。書いている途中や、変更しなかったとき（status が saved でない）は null */
export function writtenArtifactOf(step: ToolStep): { artifact: Artifact; id: string } | null {
  const done = resultOf(step)
  if (done?.result.status !== 'saved') return null
  const id = done.result[ARTIFACTS[done.tool.artifact].idField]
  return typeof id === 'string' ? { artifact: done.tool.artifact, id } : null
}

/** 教材のツールが、変更せずに終わったか。引数の誤りで受け付けなかった呼び出しは、結果が status のないエラーの文で届くので、saved でないことで決める */
export function artifactToolRefused(step: ToolStep): boolean {
  return (
    artifactToolOf(step.toolName) !== null &&
    step.status === 'completed' &&
    resultOf(step)?.result.status !== 'saved'
  )
}
