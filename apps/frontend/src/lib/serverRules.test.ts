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

  it('keeps a number that is part of the rule', () => {
    expect(parseRules('18+ content goes behind a warning.\n2026 is the year.\n1.5 MB at most.')).toEqual([
      '18+ content goes behind a warning.',
      '2026 is the year.',
      '1.5 MB at most.',
    ])
  })
})
