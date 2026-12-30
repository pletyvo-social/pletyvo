import { describe, expect, it } from 'vitest'
import { appWords } from './app'
import { languages, resources } from './index'

/** Every text with its key. */
function* texts(value: unknown, key = ''): Generator<[key: string, text: string]> {
  if (typeof value === 'string') yield [key, value]
  else if (value && typeof value === 'object') for (const [name, inner] of Object.entries(value)) yield* texts(inner, key ? `${key}.${name}` : name)
}
/** Plural forms as one key: Ukrainian has more of them. */
const keys = (words: unknown) => new Set([...texts(words)].map(([key]) => key.replace(/_(one|few|many|other)$/, '')))

describe('the words of the phone app', () => {
  it.each(languages)('say nothing about a browser (%s)', (language) => {
    const said = [...texts(appWords[language].translation)].filter(([, text]) => /brows|\btabs?\b|браузер|вкладк|Ctrl|⌘/i.test(text))
    expect(said).toEqual([])
  })

  it('are the same ones in both languages', () => {
    expect(keys(appWords.uk.translation)).toEqual(keys(appWords.en.translation))
  })

  it("are the web app's where the phone has none of its own", () => {
    for (const language of languages) {
      expect(appWords[language].translation.auth).toEqual(resources[language].translation.auth)
      expect(appWords[language].translation.profileEdit.links).toBe(resources[language].translation.profileEdit.links)
    }
  })

  it("leave the web app's as they are", () => {
    expect(resources.uk.translation.settings.notifications.device.label).toContain('браузері')
    expect(resources.uk.translation.install).toBeDefined()
  })

  it('are of the same kind as those they stand for: a text for a text, with the same names in it', () => {
    const names = (text: string) => [...text.matchAll(/\{\{(\w+)\}\}/g)].map(([, name]) => name).sort()
    for (const language of languages) {
      const web = new Map(texts(resources[language].translation))
      for (const [key, text] of texts(appWords[language].translation)) {
        if (key.startsWith('phone.')) continue
        expect(web.has(key), key).toBe(true)
        expect(names(text), key).toEqual(names(web.get(key)!))
      }
    }
  })
})
