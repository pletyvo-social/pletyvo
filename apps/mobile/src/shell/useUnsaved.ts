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
 * the answer before the page is left.
 */
export function useUnsaved(changed: boolean): () => void {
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
    const question = { title: t('phone.unsaved.title'), body: t('phone.unsaved.body') }
    void ask({ ...question, confirm: t('phone.unsaved.leave'), cancel: t('phone.unsaved.stay') }).then((leave) => {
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
