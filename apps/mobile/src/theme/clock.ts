import type { Theme } from '@pletyvo/core/themes'

/**
 * The colour of the clock and the signs at the top of the phone. They stand on
 * the app's own bar, so they go by the scheme and not by the phone's light or
 * dark mode. Each page of a native stack says it for itself (shell/bar.ts):
 * what `<StatusBar>` says holds only where there is no such page.
 */
export const clockStyle = ({ type }: Theme) => (type === 'universal' ? 'auto' : type === 'light' ? 'dark' : 'light')
