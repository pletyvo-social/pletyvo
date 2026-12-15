/**
 * The web app's colour schemes, by id (`apps/frontend/src/theme/themes.ts`).
 * A person's choice is kept on their account, so every device they sign in
 * on shows the same one. A new scheme needs its id here and in the
 * `users_color_scheme_check` constraint (a migration). New accounts start
 * with «Затишок» (`zatyshok`), the column's default.
 */
export const COLOR_SCHEMES = ['zatyshok', 'zharyna'] as const;
export type ColorScheme = (typeof COLOR_SCHEMES)[number];
