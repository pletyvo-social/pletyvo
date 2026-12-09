import { type FormEvent, type ReactNode, useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from './Button'
import styles from './Composer.module.css'

type Props = {
  label: string
  placeholder: string
  onSubmit: (text: string) => void
  /** Extra controls shown left of the publish button (attachments, visibility…) */
  tools?: ReactNode
  submitLabel?: string
  rows?: number
}

export function Composer({ label, placeholder, onSubmit, tools, submitLabel, rows = 2 }: Props) {
  const { t } = useTranslation()
  const id = useId()
  const [text, setText] = useState('')

  function submit(e: FormEvent) {
    e.preventDefault()
    const value = text.trim()
    if (!value) return
    onSubmit(value)
    setText('')
  }

  return (
    <form className={styles.form} onSubmit={submit}>
      <label htmlFor={id} className="visually-hidden">
        {label}
      </label>
      <textarea
        id={id}
        rows={rows}
        className={styles.input}
        placeholder={placeholder}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) submit(e)
        }}
      />
      <div className={styles.bar}>
        {tools}
        <Button type="submit" size="sm" className={styles.submit} disabled={!text.trim()}>
          {submitLabel ?? t('post.publish')}
        </Button>
      </div>
    </form>
  )
}
