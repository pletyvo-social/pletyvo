// The app's starting file for scripts/device-tests.mjs, in place of ../index.js.
import '../src/device/crypto'
import '../src/device/intl'
import '../src/device/platform'
import { registerRootComponent } from 'expo'
import { DeviceTests } from './run'

registerRootComponent(DeviceTests)
