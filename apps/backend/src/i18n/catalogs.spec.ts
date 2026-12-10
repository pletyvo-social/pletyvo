import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { LOCALES } from './locales.js';

type Catalog = { [key: string]: string | Catalog };

const PLURAL_CATEGORIES = new Set([
  'zero',
  'one',
  'two',
  'few',
  'many',
  'other',
]);

function load(locale: string): Record<string, Catalog> {
  const dir = join(import.meta.dirname, locale);
  return Object.fromEntries(
    readdirSync(dir)
      .filter((file) => file.endsWith('.json'))
      .map((file) => [
        file.replace(/\.json$/, ''),
        JSON.parse(readFileSync(join(dir, file), 'utf8')) as Catalog,
      ]),
  );
}

function isPlural(value: Catalog): boolean {
  const keys = Object.keys(value);
  return (
    keys.includes('other') && keys.every((key) => PLURAL_CATEGORIES.has(key))
  );
}

/** `{ errors: { http: { notFound: '...' } } }` → `{ 'errors.http.notFound': '...' }`; plurals stay objects. */
function flatten(catalog: Catalog, prefix = ''): Map<string, string | Catalog> {
  const out = new Map<string, string | Catalog>();
  for (const [key, value] of Object.entries(catalog)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (typeof value === 'string' || isPlural(value)) out.set(path, value);
    else for (const [k, v] of flatten(value, path)) out.set(k, v);
  }
  return out;
}

const placeholders = (message: string | Catalog): string[] =>
  [
    ...new Set(
      (typeof message === 'string'
        ? [message]
        : Object.values(message as Record<string, string>)
      ).flatMap((text) =>
        [...text.matchAll(/(?<!\{)\{(\w+)\}(?!\})/g)].map((m) => m[1]),
      ),
    ),
  ].sort();

const catalogs = Object.fromEntries(
  LOCALES.map((locale) => [locale, flatten(load(locale))]),
);
const [reference, ...others] = LOCALES;

describe('i18n catalogs', () => {
  it.each(others)(`%s has exactly the keys of ${reference}`, (locale) => {
    expect([...catalogs[locale].keys()].sort()).toEqual(
      [...catalogs[reference].keys()].sort(),
    );
  });

  it.each(others)(`%s uses the same placeholders as ${reference}`, (locale) => {
    for (const [key, message] of catalogs[reference]) {
      expect({
        key,
        placeholders: placeholders(catalogs[locale].get(key) ?? ''),
      }).toEqual({
        key,
        placeholders: placeholders(message),
      });
    }
  });

  it.each(LOCALES)(
    '%s plural messages have every form the language needs',
    (locale) => {
      const needed = new Intl.PluralRules(locale).resolvedOptions()
        .pluralCategories;
      for (const [key, message] of catalogs[locale]) {
        if (typeof message === 'string') continue;
        expect({ key, forms: Object.keys(message).sort() }).toEqual({
          key,
          forms: [...needed].sort(),
        });
      }
    },
  );

  it.each(LOCALES)('%s has no empty messages', (locale) => {
    for (const [key, message] of catalogs[locale]) {
      if (typeof message === 'string')
        expect({ key, message }).not.toEqual({ key, message: '' });
    }
  });
});
