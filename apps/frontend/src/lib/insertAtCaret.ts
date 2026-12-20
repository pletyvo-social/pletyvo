/**
 * Puts `text` where the caret is in `field`, over the selected text if
 * any, and the caret after it: the field's new value. Null, and nothing
 * changed, when the value would be longer than `maxLength` (counted as
 * the field counts, in UTF-16 units).
 */
export function insertAtCaret(field: HTMLTextAreaElement | HTMLInputElement, text: string, maxLength?: number): string | null {
  const start = field.selectionStart ?? field.value.length
  const end = field.selectionEnd ?? start
  const value = field.value.slice(0, start) + text + field.value.slice(end)
  if (maxLength !== undefined && value.length > maxLength) return null
  field.value = value
  const caret = start + text.length
  field.setSelectionRange(caret, caret)
  return value
}
