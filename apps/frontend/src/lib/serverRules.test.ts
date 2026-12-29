import { describe, expect, it } from 'vitest'
import { parseRules } from './serverRules'

describe('parseRules', () => {
  it('takes a rule a line, without blank lines and spaces around', () => {
    expect(parseRules('  Be kind. \n\n\r\nNo spam.\n')).toEqual(['Be kind.', 'No spam.'])
    expect(parseRules(' \n ')).toEqual([])
  })

  it('drops the numbers and bullets of a pasted list: people see their own', () => {
    expect(parseRules('1. Be kind.\n2) No spam.\n- No ads.\n• Поважайте одне одного.')).toEqual([
      'Be kind.',
      'No spam.',
      'No ads.',
      'Поважайте одне одного.',
    ])
  })

  it('drops all the marks before a rule at once: read again after saving, it stays the same', () => {
    expect(parseRules('1. - No spam.\n- 2) No ads.')).toEqual(['No spam.', 'No ads.'])
  })

  it('counts letters as the server does, however their accents were typed', () => {
    const [rule] = parseRules('и\u0306'.repeat(251))
    expect(rule).toBe('й'.repeat(251))
  })

  it('drops what nobody sees, and a line of nothing else', () => {
    expect(parseRules('No\u200b spam.\n\u200b\n\u200b- No ads.\n👩\u200d💻 welcome.')).toEqual(['No spam.', 'No ads.', '👩\u200d💻 welcome.'])
  })

  it('keeps a number that is part of the rule', () => {
    expect(parseRules('18+ content goes behind a warning.\n2026 is the year.\n1.5 MB at most.')).toEqual([
      '18+ content goes behind a warning.',
      '2026 is the year.',
      '1.5 MB at most.',
    ])
  })
})
