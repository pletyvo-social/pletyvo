import { type RefObject, useEffect, useRef } from 'react'
import { AppState, Platform, type TextInputInstance } from 'react-native'
import { KeyboardController } from 'react-native-keyboard-controller'
import { onceDrawn } from './onceDrawn'
import { leadReader, readerLooks } from './reader'

/**
 * Puts the cursor into a field that has just come, if it was wanted then: in
 * place of React Native's `autoFocus`, and two frames later. Before that an
 * Android may have no place for the field yet. It would throw the page to its
 * top to show it, or open no keyboard.
 */
export function useCursorAtStart(field: RefObject<TextInputInstance | null>, wanted: boolean) {
  const begins = useRef(wanted)
  useEffect(() => {
    if (!begins.current) return
    let stop = () => {}
    const cancel = onceDrawn(() => {
      field.current?.focus()
      // A screen reader goes along with the cursor, unless it looks for its own place just then.
      if (readerLooks()) leadReader(() => field.current)
      if (Platform.OS === 'android') stop = keyboardOnceInFront()
    })
    return () => {
      cancel()
      stop()
    }
  }, [field])
}

/**
 * An Android opens the keyboard only for the window that is in front, and a
 * sheet that is closing still is. What the app's window says next tells which
 * of them was: that it comes to the front now, or that it leaves it.
 */
function keyboardOnceInFront(): () => void {
  const comes = AppState.addEventListener('focus', () => {
    stop()
    KeyboardController.setFocusTo('current')
  })
  const leaves = AppState.addEventListener('blur', () => stop())
  const stop = () => {
    comes.remove()
    leaves.remove()
  }
  return stop
}
