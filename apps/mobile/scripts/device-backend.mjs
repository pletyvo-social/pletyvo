import { createHash } from 'node:crypto'
import { setTimeout as pause } from 'node:timers/promises'

/*
 * The part of a server in device-tests/device.test.ts: takes files, and
 * says what it got; keeps a live stream open, and says whether it is.
 */

let open = 0

const about = (type, bytes) => ({ type, size: bytes.length, hash: createHash('sha256').update(bytes).digest('hex') })

async function bytesOf(request) {
  const parts = []
  for await (const part of request) parts.push(part)
  return Buffer.concat(parts)
}

/** Lets the sender go on at `rate` bytes a millisecond: on this computer a file would else be sent in one go. */
async function* slowly(request, rate) {
  for await (const part of request) {
    await pause(part.length / rate)
    yield part
  }
}

const answers = {
  async '/file'(request) {
    return about(request.headers['content-type'], await bytesOf(slowly(request, 20_000)))
  },

  async '/form'(request) {
    const headers = { 'content-type': request.headers['content-type'] }
    const form = await new Response(await bytesOf(request), { headers }).formData()
    const { file, ...texts } = Object.fromEntries(form)
    return { ...texts, name: file.name, file: about(file.type, Buffer.from(await file.arrayBuffer())) }
  },

  /** Takes a file so slowly that the app can stop it. */
  async '/slow'(request) {
    await bytesOf(slowly(request, 1000))
  },

  '/api/v1/streams': () => ({ open }),

  async '/api/v1/notifications/stream'(request, response) {
    open++
    request.socket.once('close', () => open--)
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    for (let said = 1; !request.socket.destroyed; said++) {
      response.write(`event: notification\ndata: ${said} Привіт\n\n`)
      await pause(200)
    }
  },
}

export async function answerAsServer(request, response) {
  const answer = answers[request.url]
  if (!answer) return void response.writeHead(404).end()
  try {
    const body = await answer(request, response)
    if (!response.headersSent) response.setHeader('content-type', 'application/json').end(JSON.stringify(body ?? {}))
  } catch {
    // The app stopped it.
    response.destroy()
  }
}
