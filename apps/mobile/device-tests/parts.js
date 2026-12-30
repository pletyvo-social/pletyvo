// The app's starting file to look at its basic parts, in place of ../index.js: node scripts/device-tests.mjs ios parts
import '../src/device/crypto'
import '../src/device/intl'
import '../src/device/platform'
import { registerRootComponent } from 'expo'
import { Parts } from './Parts'

registerRootComponent(Parts)
