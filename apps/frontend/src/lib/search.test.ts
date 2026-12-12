import { describe, expect, it } from 'vitest'
import { addressOf, searchPaths } from './search'

describe('addressOf', () => {
  it('reads @name@server, with or without the first @', () => {
    expect(addressOf('@olena@hromada.org.ua')).toEqual({ name: 'olena', host: 'hromada.org.ua' })
    expect(addressOf(' olena@Hromada.Org.UA ')).toEqual({ name: 'olena', host: 'hromada.org.ua' })
    expect(addressOf('@dev@localhost:3000')).toEqual({ name: 'dev', host: 'localhost:3000' })
  })

  it('leaves names, half-typed servers and other text alone', () => {
    for (const text of ['olena', '@olena', 'olena@', '@olena@hromada', 'кіноклуб у четвер', '@a@b@c.org']) {
      expect(addressOf(text)).toBeNull()
    }
  })
})

describe('searchPaths', () => {
  it('puts the text in the query string', () => {
    expect(searchPaths.people(' Олена & Ко ')).toBe('/search/people?q=%D0%9E%D0%BB%D0%B5%D0%BD%D0%B0%20%26%20%D0%9A%D0%BE')
    expect(searchPaths.groups('книги')).toBe('/groups?query=%D0%BA%D0%BD%D0%B8%D0%B3%D0%B8')
  })
})
