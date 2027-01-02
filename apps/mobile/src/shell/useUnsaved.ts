import { keepUnsaved } from '@pletyvo/core/unsaved'
import { usePreventRemove } from 'expo-router'
import { useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ask } from '../ui/ask'

/** The forms with changes, in whatever tab they are: signing out would lose them too. */
const changedForms = new Set<string>()
keepUnsaved(() => changedForms.size > 0)

/**
 * For a page with a form: while it has changes, leaving it asks first, by the
 * arrow in the bar as by the system's own ways back. Once they are saved, call
 * the answer before the page is left. `phone.{asks}` has the question: it is
 * another one where something is on its way, not written.
 */
export function useUnsaved(changed: boolean, asks: 'unsaved' | 'adding' = 'unsaved'): () => void {
  const { t } = useTranslation()
  const form = useId()
  const [saved, setSaved] = useState(false)
  const asking = useRef(false)
  const kept = changed && !saved

  useEffect(() => {
    if (!kept) return
    changedForms.add(form)
    return () => void changedForms.delete(form)
  }, [form, kept])

  const letGo = usePreventRemove(kept, ({ repeat }) => {
    if (asking.current) return
    asking.current = true
    const question = { title: t(`phone.${asks}.title`), body: t(`phone.${asks}.body`) }
    void ask({ ...question, confirm: t(`phone.${asks}.leave`), cancel: t(`phone.${asks}.stay`) }).then((leave) => {
      asking.current = false
      if (!leave) return
      setSaved(true)
      repeat()
    })
  })
  return () => {
    setSaved(true)
    letGo()
  }
}
