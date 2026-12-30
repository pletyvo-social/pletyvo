import { execFileSync } from 'node:child_process'

/** Updates past the stores, crash reports, statistics, and Google's Firebase, under any name. */
const REPORTS =
  /^(expo-(updates|insights|observe|tracking-transparency|notifications)|@sentry\/.*|.*(firebase|crashlytics|analytics|amplitude|posthog|mixpanel|bugsnag|datadog).*)$/

/** Every package the app is built from. The parts of its parts too. */
function parts(): string[] {
  const list = execFileSync('pnpm', ['list', '--prod', '--depth', 'Infinity', '--parseable'], {
    cwd: __dirname,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
  const names = list.split('\n').map((line) => /node_modules\/((?:@[^/]+\/)?[^/]+)$/.exec(line.trim())?.[1])
  return [...new Set(names.filter((name) => name !== undefined))]
}

test('holds nothing that reports to anyone', () => {
  const all = parts()
  // Read at all, and with the parts of the parts.
  expect(all).toEqual(expect.arrayContaining(['expo', 'react-native', 'expo-modules-core']))
  expect(all.filter((name) => REPORTS.test(name))).toEqual([])
}, 60_000)
