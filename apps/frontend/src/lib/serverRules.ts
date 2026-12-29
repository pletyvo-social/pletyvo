import { api } from './api'
import { rulesChanged } from './instance'

/** The server's limits: this many rules, each this many characters. */
export const SERVER_RULES_MAX = 30
export const SERVER_RULE_MAX_LENGTH = 500

/** `1. `, `2) `, `- ` or `• `, as a pasted list has them; `18+` and `1.5` are the rule's own. */
const LIST_MARK = /^(?:\d{1,2}[.)]|[-–—*•])\s+/

/** The rules in what an administrator typed: one a line, without the number (the page numbers them). */
export const parseRules = (text: string): string[] =>
  text
    .split(/\r\n?|\n/)
    .map((line) => line.trim().replace(LIST_MARK, ''))
    .filter(Boolean)

/** Publishes the rules in place of the ones before; answers with them as stored. */
export async function saveRules(rules: string[]): Promise<string[]> {
  const stored = await api<{ rules: string[] }>('/admin/rules', { method: 'PUT', body: { rules } })
  rulesChanged(stored.rules)
  return stored.rules
}
