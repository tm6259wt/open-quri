import { expect, it } from 'vitest'
import { passageQuestion } from './passageQuestion'

it('履歴では最後の問いだけ開き、別の説明の問いも独立して開き直せる', () => {
  const first = { id: 'a', passageQuestion: '何を捨てる？' }
  const last = { id: 'b', passageQuestion: '何が残る？' }
  expect(passageQuestion(first, 'b')).toEqual({ kind: 'skipped', text: '何を捨てる？' })
  expect(passageQuestion(last, 'b')).toEqual({ kind: 'open', text: '何が残る？' })
  const choices = new Map([
    ['a', 'open'],
    ['b', 'skipped'],
  ] as const)
  expect(passageQuestion(first, 'b', { choices })).toEqual({ kind: 'open', text: '何を捨てる？' })
  expect(passageQuestion(last, 'b', { choices })).toEqual({ kind: 'skipped', text: '何が残る？' })
})

it('問いのない説明では、依頼中の一件だけに進行状況を出す', () => {
  const controls = { choices: new Map(), writing: 'a' }
  expect(passageQuestion({ id: 'a' }, 'a', controls)).toEqual({ kind: 'writing' })
  expect(passageQuestion({ id: 'b' }, 'b', controls)).toEqual({ kind: 'none' })
})
