import { describe, expect, it } from 'vitest'
import { insertAtCaret } from './insertAtCaret'

const field = (value: string, start: number, end = start) => {
  const area = document.createElement('textarea')
  area.value = value
  area.setSelectionRange(start, end)
  return area
}

describe('insertAtCaret', () => {
  it('inserts at the caret and puts the caret after it', () => {
    const area = field('Hi there', 2)
    expect(insertAtCaret(area, ' 👋')).toBe('Hi 👋 there')
    expect(area.selectionStart).toBe(2 + ' 👋'.length)
    expect(area.selectionEnd).toBe(area.selectionStart)
  })

  it('replaces the selected text', () => {
    expect(insertAtCaret(field('I am sad', 5, 8), '😢')).toBe('I am 😢')
  })

  it('refuses what would go past the limit, and changes nothing', () => {
    const area = field('abcd', 4)
    expect(insertAtCaret(area, '🔥', 5)).toBeNull()
    expect(area.value).toBe('abcd')
    expect(insertAtCaret(field('abc', 3), '🔥', 5)).toBe('abc🔥')
  })
})
