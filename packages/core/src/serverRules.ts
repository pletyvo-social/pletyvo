import { api } from '@pletyvo/api-client/api'
import { rulesChanged } from './instance'

/** The server's limits: this many rules, each this many characters. */
export const SERVER_RULES_MAX = 30
export const SERVER_RULE_MAX_LENGTH = 500

/**
 * `1. `, `2) `, `- ` or `• `, as a pasted list has them; `18+` and `1.5` are
 * the rule's own. All there are, so what is left reads the same once saved.
 */
const LIST_MARKS = /^(?:(?:\d{1,2}[.)]|[-–—*•])\s+)+/

const ZERO_WIDTH_JOINER = '\u200d'

/** A line as the server stores it, so both count its letters alike: NFC, without invisible characters. */
const stored = (line: string) =>
  line
    .normalize('NFC')
    .replace(/\t/g, ' ')
    .replace(/[\p{Cc}\p{Cf}]/gu, (char) => (char === ZERO_WIDTH_JOINER ? char : ''))
    .trim()

/** The rules in what an administrator typed: one a line, without the number (the page numbers them). */
export const parseRules = (text: string): string[] =>
  text
    .split(/\r\n?|\n/)
    .map((line) => stored(line).replace(LIST_MARKS, ''))
    .filter(Boolean)

/** Publishes the rules in place of the ones before; answers with them as stored. */
export async function saveRules(rules: string[]): Promise<string[]> {
  const answer = await api<{ rules: string[] }>('/admin/rules', { method: 'PUT', body: { rules } })
  rulesChanged(answer.rules)
  return answer.rules
}
