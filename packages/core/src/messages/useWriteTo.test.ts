import { ApiError } from '@pletyvo/api-client/api'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { askedServer, type AskedServer } from '../test/askedServer'
import { useWriteTo } from './useWriteTo'

let server: AskedServer
vi.mock('@pletyvo/api-client/api', async (original) => ({
  ...(await original<typeof import('@pletyvo/api-client/api')>()),
  api: (path: string, options?: object) => server.api(path, options),
}))

let root: Root
let to: ReturnType<typeof useWriteTo>
const open = vi.fn()

beforeEach(() => {
  open.mockReset()
  server = askedServer()
  root = createRoot(document.createElement('div'))
  act(() => root.render(createElement(() => ((to = useWriteTo('@taras@b.example', { remote: true, open })), null))))
})
afterEach(() => act(() => root.unmount()))

it('opens the conversation with them, new or not', async () => {
  await act(async () => void to.write())
  expect(to.busy).toBe(true)
  expect(server.asked).toEqual(['POST /conversations {"handle":"@taras@b.example"}'])
  await server.answer('POST /conversations', { id: 'c1' })
  expect(open).toHaveBeenCalledWith('/messages/c1')
  expect(to.busy).toBe(false)
})

it('goes to where messages are turned on, if they aren’t yet', async () => {
  await act(async () => void to.write())
  await server.fail('POST /conversations', new ApiError(409, 'E2EE_SETUP_REQUIRED', 'Turn them on'))
  expect(open).toHaveBeenCalledWith('/messages')
  expect(to.error).toBe('')
})

it('says why not, in the words of messages, and when the own profile is hidden from their server', async () => {
  await act(async () => void to.write())
  await server.fail('POST /conversations', new ApiError(409, 'E2EE_NOT_AVAILABLE', 'No'))
  expect(to.error).toBe("This person hasn't turned messages on yet, or their server doesn't support them.")
  expect(to.hidden).toBe(false)
  await act(async () => void to.write())
  expect(to.error).toBe('')
  await server.fail('POST /conversations', new ApiError(403, 'MESSAGES_PROFILE_NOT_FEDERATED', 'No'))
  expect(to.hidden).toBe(true)
  expect(open).not.toHaveBeenCalled()
})
