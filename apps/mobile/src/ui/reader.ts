import { AccessibilityInfo, AppState, type HostInstance, Platform } from 'react-native'
import { onceDrawn } from './onceDrawn'

/** The part to go on from; none while it isn't drawn. */
export type Find = () => HostInstance | null | undefined

/**
 * How long a screen reader looks for its own place, in ms, once something has
 * left the page: led anywhere before that, it goes back. That was a sheet or
 * a question of the app, or a screen of another one, which takes its time to
 * go: the photo picker, the camera. TalkBack has needed 0.7 to 1 s for the
 * first and 0.9 to 1.5 s for the second.
 */
const LOOKS = { own: 1300, other: 2000 }
/** For how many frames a part is waited for: a list draws what is new in it a little later. */
const FRAMES = 60

let on = false
let find: Find | null = null
let words = ''
let stop = () => {}
/** Something is over the page: a sheet says so itself, and an Android's windows tell of everything else. */
const over = { sheet: false, window: false }
/** When a screen reader has found its place after the last of that. */
let found = 0

/** Whether a screen reader is on. */
export const readerIsOn = (): boolean => on

/** Whether a screen reader looks for its own place now, and heeds nothing else. */
export const readerLooks = (): boolean => covered() || Date.now() < found

const covered = () => over.sheet || over.window

/**
 * Where a screen reader goes on. By itself it begins at the top of the page
 * again when what it was at has gone: a button that was pressed, say. `said`
 * is what has come of that; null, when nothing is left to go on from. What
 * waits for a sheet to go is the page under it, not a part `inSheet`.
 */
export function leadReader(to: Find | null, said = '', inSheet = false): void {
  find = to
  words = said
  if (inSheet || !covered()) begin(inSheet)
}

function begin(atOnce = false) {
  stop()
  const wait = found - Date.now()
  if (atOnce || wait <= 0) {
    stop = onceDrawn(() => lead(FRAMES))
    return
  }
  const timer = setTimeout(() => lead(FRAMES), wait)
  stop = () => clearTimeout(timer)
}

function lead(frames: number) {
  const part = find?.()
  if (find && !part && frames > 0) {
    const frame = requestAnimationFrame(() => lead(frames - 1))
    stop = () => cancelAnimationFrame(frame)
    return
  }
  const said = words
  find = null
  words = ''
  if (part) AccessibilityInfo.sendAccessibilityEvent(part, 'focus')
  if (said) tellReader(said)
}

/** What a screen reader says beside what the page holds: an outcome that comes and goes, or that isn't in view. */
export function tellReader(said: string): void {
  // After what it is saying now: an iPhone would leave one of the two out.
  AccessibilityInfo.announceForAccessibilityWithOptions(said, { queue: true })
}

/** Something has come over the page, or left it: the app's own, or another one's. */
export function pageCovered(now: boolean, whose: keyof typeof LOOKS = 'own'): void {
  cover('sheet', now, whose)
}

/**
 * A question that follows a menu takes the front from it, and the app's own
 * window hears nothing of that: the menu has gone, and the page isn't free.
 */
function cover(by: keyof typeof over, now: boolean, whose: keyof typeof LOOKS) {
  over[by] = now
  if (covered()) return stop()
  found = Date.now() + LOOKS[whose]
  if (find || words) begin()
}

/**
 * Follows a screen reader as long as the app runs: whether it is on, and what
 * comes over the page. An Android tells of every window that does. A sheet
 * says it itself, and what the iPhone's system has asked or offered is said
 * to have gone where its answer comes.
 */
export function watchReader(): () => void {
  const know = (now: boolean) => {
    on = now
  }
  void AccessibilityInfo.isScreenReaderEnabled().then(know)
  const watching = [AccessibilityInfo.addEventListener('screenReaderChanged', know)]
  if (Platform.OS === 'android') watching.push(...watchWindows())
  return () => {
    over.sheet = false
    over.window = false
    for (const each of watching) each.remove()
  }
}

function watchWindows() {
  let whose: keyof typeof LOOKS = 'own'
  return [
    // Only a screen of another app sends this one to the back.
    AppState.addEventListener('change', (state) => {
      if (state === 'background') whose = 'other'
    }),
    AppState.addEventListener('blur', () => cover('window', true, 'own')),
    AppState.addEventListener('focus', () => {
      cover('window', false, whose)
      whose = 'own'
    }),
  ]
}
