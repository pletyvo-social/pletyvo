import { useEffect, useState } from 'react'
import { ScrollView, StyleSheet, Text } from 'react-native'
import { measure } from './speed'
import { tests } from './vitest'

/** Where scripts/device-tests.mjs listens; an emulator reaches it through `adb reverse`. */
const SCRIPT = 'http://127.0.0.1:4777'

// Loading a test file adds its tests to `tests`.
for (const files of [
  require.context('../../../packages/e2ee/src', false, /\.test\.ts$/),
  require.context('.', false, /\.test\.ts$/),
])
  files.keys().forEach(files)

const say = (report: object) => fetch(SCRIPT, { method: 'POST', body: JSON.stringify(report) })

async function runAll(show: (text: string) => void) {
  for (const [index, { name, run }] of tests.entries()) {
    show(`${index + 1} / ${tests.length}\n${name}`)
    let error: string | undefined
    try {
      await run()
    } catch (thrown) {
      const cause = thrown instanceof Error ? thrown.cause : undefined
      error = cause ? `${String(thrown)} (${String(cause)})` : String(thrown)
    }
    await say({ test: name, error })
  }
  show('Measuring')
  await say({ done: tests.length, speed: await measure() })
  show('Done')
}

export function DeviceTests() {
  const [text, setText] = useState('')
  useEffect(() => {
    runAll(setText).catch((thrown: unknown) => {
      setText(String(thrown))
      void say({ broke: String(thrown) })
    })
  }, [])
  return (
    <ScrollView contentContainerStyle={styles.page}>
      <Text>{text}</Text>
    </ScrollView>
  )
}

const styles = StyleSheet.create({ page: { padding: 60 } })
