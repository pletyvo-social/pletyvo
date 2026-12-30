#!/usr/bin/env node
/*
 * Runs the tests of packages/e2ee and of device-tests/ inside the app, on
 * the simulator or emulator that is running:
 *
 *   node scripts/device-tests.mjs ios|android
 *   node scripts/device-tests.mjs ios|android parts    # no tests: a page with every basic part, to look at
 *
 * What they check depends on the phone's own JavaScript engine, crypto and
 * storage, which Jest on a computer doesn't have. The app is a release
 * build with another starting file (device-tests/index.js), so the app that
 * people get holds nothing of the tests. README.md says what must be
 * installed.
 */
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createServer } from 'node:http'
import path from 'node:path'
import { known } from '../device-tests/known.ts'
import { answerAsServer } from './device-backend.mjs'

const APP = 'social.pletyvo.app'
const PORT = 4777
/** Longest silence of the app, a crash among other reasons. The slowest test takes a few seconds. */
const SILENCE_MS = 60_000
const HINT = 'If it never said anything, delete ios/ or android/: made without PLETYVO_PLAIN_HTTP=1, it may not talk to this computer.'

const root = path.resolve(import.meta.dirname, '..')
const parts = process.argv[3] === 'parts'
const environment = {
  ...process.env,
  CI: '1',
  EXPO_NO_TELEMETRY: '1',
  // The app reports to this computer.
  PLETYVO_PLAIN_HTTP: '1',
  ENTRY_FILE: parts ? 'device-tests/parts.js' : 'device-tests/index.js',
}

function run(command, args, folder = '.', output = 'inherit') {
  const { status, stdout, error } = spawnSync(command, args, {
    cwd: path.join(root, folder),
    env: environment,
    stdio: ['ignore', output, 'inherit'],
    encoding: 'utf8',
  })
  if (error || status !== 0) throw new Error(`${command} ${args[0]}: ${error?.message ?? `ended with ${status}`}`)
  return stdout
}

const prebuild = (platform) => run('pnpm', ['exec', 'expo', 'prebuild', '--platform', platform, '--no-install'])

const phones = {
  ios() {
    if (!existsSync(path.join(root, 'ios/Pods'))) {
      prebuild('ios')
      run('pod', ['install'], 'ios')
    }
    const { devices } = JSON.parse(run('xcrun', ['simctl', 'list', 'devices', 'booted', '--json'], '.', 'pipe'))
    const [phone] = Object.values(devices).flat()
    if (!phone) throw new Error('No simulator is running')
    const built = 'build/ios'
    run('xcodebuild', [
      ...['-workspace', 'ios/Pletyvo.xcworkspace', '-scheme', 'Pletyvo', '-configuration', 'Release'],
      ...['-sdk', 'iphonesimulator', '-destination', `id=${phone.udid}`, '-derivedDataPath', built],
      ...['ONLY_ACTIVE_ARCH=YES', '-quiet', 'build'],
    ])
    return () => {
      run('xcrun', ['simctl', 'install', phone.udid, `${built}/Build/Products/Release-iphonesimulator/Pletyvo.app`])
      run('xcrun', ['simctl', 'launch', '--terminate-running-process', phone.udid, APP])
    }
  },

  android() {
    if (!existsSync(path.join(root, 'android'))) prebuild('android')
    const processor = run('adb', ['shell', 'getprop', 'ro.product.cpu.abi'], '.', 'pipe').trim()
    run('./gradlew', ['assembleRelease', `-PreactNativeArchitectures=${processor}`, '--quiet'], 'android')
    return () => {
      run('adb', ['reverse', `tcp:${PORT}`, `tcp:${PORT}`])
      run('adb', ['install', '-r', 'android/app/build/outputs/apk/release/app-release.apk'])
      run('adb', ['shell', 'am', 'start', '-S', '-n', `${APP}/.MainActivity`])
    }
  },
}

/** Starts the app and collects what it reports, until it is done. */
function results(start) {
  return new Promise((resolve, reject) => {
    const failed = new Map()
    let last = 'its start'
    const server = createServer(async (request, response) => {
      if (request.url !== '/') return void (await answerAsServer(request, response))
      let body = ''
      for await (const part of request) body += part
      response.end()
      const report = JSON.parse(body)
      if (report.test) {
        last = report.test
        if (report.error) failed.set(report.test, report.error)
      }
      if (report.broke) end(() => reject(new Error(report.broke)))
      else if (report.done) end(() => resolve({ failed, tests: report.done, speed: report.speed }))
      else timer.refresh()
    })
    const timer = setTimeout(() => end(() => reject(new Error(`The app said nothing after ${last}. ${HINT}`))), SILENCE_MS)
    const end = (then) => {
      clearTimeout(timer)
      server.close()
      server.closeAllConnections()
      then()
    }
    server.once('error', reject)
    server.listen(PORT, '127.0.0.1', () => {
      try {
        start()
      } catch (error) {
        end(() => reject(error))
      }
    })
  })
}

const phone = phones[process.argv[2]]
if (!phone) {
  console.error('Usage: node scripts/device-tests.mjs ios|android [parts]')
  process.exit(2)
}
const start = phone()
if (parts) {
  start()
  process.exit()
}

const { failed, tests, speed } = await results(start)
const wrong = [
  ...[...failed].filter(([name]) => !known.includes(name)).map(([name, error]) => `Failed: ${name}\n  ${error}`),
  ...known.filter((name) => !failed.has(name)).map((name) => `Passes now, so take it out of known.ts: ${name}`),
]
console.log(`${tests} tests, ${tests - failed.size} passed, ${failed.size} failed, ${known.length} of them known`)
console.table(speed)
if (wrong.length > 0) {
  console.error(wrong.join('\n'))
  process.exitCode = 1
}
