/**
 * Publish one geotagged kind-1 note to the local e2e relay.
 * Usage: node scripts/e2e-relay/seed.mjs <geo5>
 */
import { pathToFileURL } from 'node:url'
import { finalizeEvent, generateSecretKey } from 'nostr-tools/pure'
import { E2E_SEED_CONTENT, RELAY_WS_URL } from './constants.mjs'

function geoTags(geo5) {
  const hash = String(geo5 ?? '')
    .trim()
    .toLowerCase()
  const tags = []
  for (let len = 1; len <= hash.length; len++) tags.push(['g', hash.slice(0, len)])
  return tags
}

function waitForOk(ws, eventId, timeoutMs) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup()
      reject(new Error(`Relay did not OK seed event ${eventId}`))
    }, timeoutMs)
    function onMessage(ev) {
      let msg
      try {
        msg = JSON.parse(String(ev.data))
      } catch {
        return
      }
      if (!Array.isArray(msg) || msg[0] !== 'OK' || msg[1] !== eventId) return
      cleanup()
      if (msg[2] === true) resolve()
      else reject(new Error(`Relay rejected seed event: ${msg[3] ?? 'no reason'}`))
    }
    function onError() {
      cleanup()
      reject(new Error('Seed WebSocket failed'))
    }
    function cleanup() {
      clearTimeout(timer)
      ws.removeEventListener('message', onMessage)
      ws.removeEventListener('error', onError)
    }
    ws.addEventListener('message', onMessage)
    ws.addEventListener('error', onError)
  })
}

export async function seedE2eNote(geo5, wsUrl = RELAY_WS_URL) {
  const event = finalizeEvent(
    {
      kind: 1,
      content: E2E_SEED_CONTENT,
      tags: geoTags(geo5),
      created_at: Math.floor(Date.now() / 1000),
    },
    generateSecretKey(),
  )

  const ws = new WebSocket(wsUrl)
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timeout connecting to ${wsUrl}`)), 10_000)
    ws.addEventListener('open', () => {
      clearTimeout(timer)
      resolve()
    })
    ws.addEventListener('error', () => {
      clearTimeout(timer)
      reject(new Error(`Could not connect to ${wsUrl}`))
    })
  })

  const ok = waitForOk(ws, event.id, 10_000)
  ws.send(JSON.stringify(['EVENT', event]))
  try {
    await ok
  } finally {
    ws.close()
  }
  return event
}

const isCli = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href
if (isCli) {
  const geo5 = process.argv[2]
  if (!geo5) {
    console.error('Usage: node scripts/e2e-relay/seed.mjs <geo5>')
    process.exit(1)
  }
  seedE2eNote(geo5).then(
    (event) => {
      console.log(event.id)
    },
    (err) => {
      console.error(err instanceof Error ? err.message : err)
      process.exit(1)
    },
  )
}
