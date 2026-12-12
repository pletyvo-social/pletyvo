/**
 * A LIKE pattern that finds `text` anywhere: `%` and `_` in it match
 * themselves. Pass with `ESCAPE` left at Postgres' default, the backslash.
 */
export function likePattern(text: string): string {
  return `%${text.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
}
