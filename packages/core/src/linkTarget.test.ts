import { describe, expect, it } from 'vitest'
import { linkTarget } from './linkTarget'

describe('linkTarget', () => {
  it('opens an address that says where it goes', () => {
    for (const [text, href, host] of [
      ['https://example.org/a?b=1', 'https://example.org/a?b=1', 'example.org'],
      ['example.org', 'https://example.org/', 'example.org'],
      ['www.example.org/a', 'https://example.org/a', 'example.org'],
      ['https://Example.ORG', 'https://example.org', 'example.org'],
      ['http://localhost:5111/p/1', 'http://localhost:5111/p/1', 'localhost:5111'],
      ['тут', 'https://example.org/a', 'example.org'],
      ['Плетиво 2.0', 'https://example.org/a', 'example.org'],
    ])
      expect(linkTarget(text, href), text).toEqual({ address: new URL(href).href, host, ask: false })
  })

  it('shows where a link goes when its text names another site', () => {
    for (const text of [
      'https://bank.example',
      'bank.example',
      'www.bank.example/login',
      'Вхід: bank.example',
      'https://bank.example@evil.example/',
      'https://evil.example.bank.example/',
      'bank.укр',
    ])
      expect(linkTarget(text, 'https://evil.example/login'), text).toEqual({
        address: 'https://evil.example/login',
        host: 'evil.example',
        ask: true,
      })
  })

  it('shows where an address goes that begins with the name of another site', () => {
    const href = 'https://bank.example:secret@evil.example/login'
    expect(linkTarget(href, href)).toEqual({ address: 'https://evil.example/login', host: 'evil.example', ask: true })
  })

  it('shows look-alike letters in an address as xn--', () => {
    // Cyrillic letters in a Latin name.
    for (const href of ['https://b\u0430nk.example/a', 'https://\u0430\u0440\u0440\u04CF\u0435.example/a']) {
      const target = linkTarget(href, href)
      expect(target?.ask, href).toBe(true)
      expect(target?.host, href).toMatch(/^xn--[a-z0-9-]+\.example$/)
      expect(target?.address, href).toBe(`https://${target?.host}/a`)
    }
    expect(linkTarget('тут', 'https://b\u0430nk.example/a')?.ask).toBe(true)
    expect(linkTarget('https://пpиват.укр', 'https://пpиват.укр')?.ask).toBe(true)
  })

  it('leaves a name wholly in its own alphabet alone', () => {
    expect(linkTarget('https://кордон.укр/a', 'https://кордон.укр/a')).toEqual({
      address: 'https://xn--d1alkcbk.xn--j1amh/a',
      host: 'xn--d1alkcbk.xn--j1amh',
      ask: false,
    })
  })

  it('asks when marks turn the text round', () => {
    expect(linkTarget('\u202Eelpmaxe.live\u202C', 'https://evil.example')?.ask).toBe(true)
    expect(linkTarget('bank\u200B.example', 'https://evil.example')?.ask).toBe(true)
  })

  it('is nothing for an address no browser opens', () => {
    for (const href of ['https://', 'https://[', 'javascript:alert(1)', 'tel:+380', 'pletyvo://me', '/me'])
      expect(linkTarget('x', href), href).toBeNull()
  })
})
