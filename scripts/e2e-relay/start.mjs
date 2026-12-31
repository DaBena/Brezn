/**
 * Start nostr-rs-relay in Docker and a local TLS proxy for Playwright.
 * Requires Docker and OpenSSL. CI sets this up before `npm run test:e2e:preview`.
 */
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import https from 'node:https'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  RELAY_CONTAINER_NAME,
  RELAY_IMAGE,
  RELAY_WS_HOST,
  RELAY_WS_PORT,
  RELAY_WSS_PORT,
} from './constants.mjs'

const scriptDir = path.dirname(fileURLToPath(import.meta.url))
const runtimeDir = path.join(scriptDir, '.runtime')
const configPath = path.join(scriptDir, 'config.toml')
const proxyPidPath = path.join(runtimeDir, 'tls-proxy.pid')

function run(command, args, opts = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', ...opts })
  if (result.error) throw result.error
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout || '').trim()
    throw new Error(`${command} ${args.join(' ')} failed${detail ? `: ${detail}` : ''}`)
  }
  return result
}

function dockerAvailable() {
  const result = spawnSync('docker', ['version'], { encoding: 'utf8' })
  return !result.error && result.status === 0
}

function waitForTcp(port, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  return new Promise((resolve, reject) => {
    const tryOnce = () => {
      const socket = net.connect({ host: RELAY_WS_HOST, port }, () => {
        socket.end()
        resolve()
      })
      socket.on('error', () => {
        socket.destroy()
        if (Date.now() >= deadline) {
          reject(new Error(`Port ${port} did not open within ${timeoutMs}ms`))
          return
        }
        setTimeout(tryOnce, 200)
      })
    }
    tryOnce()
  })
}

function waitForNip11(timeoutMs) {
  const deadline = Date.now() + timeoutMs
  const ca = fs.readFileSync(path.join(runtimeDir, 'cert.pem'))
  return new Promise((resolve, reject) => {
    const tryOnce = () => {
      const req = https.get(
        {
          hostname: RELAY_WS_HOST,
          port: RELAY_WSS_PORT,
          path: '/',
          headers: { Accept: 'application/nostr+json' },
          ca,
        },
        (res) => {
          const chunks = []
          res.on('data', (chunk) => chunks.push(chunk))
          res.on('end', () => {
            try {
              const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
              if (body && typeof body === 'object') {
                resolve(body)
                return
              }
            } catch {
              /* retry */
            }
            retry()
          })
        },
      )
      req.on('error', retry)
    }
    const retry = () => {
      if (Date.now() >= deadline) {
        reject(
          new Error(`NIP-11 on https://${RELAY_WS_HOST}:${RELAY_WSS_PORT} did not become ready`),
        )
        return
      }
      setTimeout(tryOnce, 250)
    }
    tryOnce()
  })
}

function ensureCerts() {
  fs.mkdirSync(runtimeDir, { recursive: true })
  const keyPath = path.join(runtimeDir, 'key.pem')
  const certPath = path.join(runtimeDir, 'cert.pem')
  if (fs.existsSync(keyPath) && fs.existsSync(certPath)) return
  run('openssl', [
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-sha256',
    '-days',
    '2',
    '-nodes',
    '-keyout',
    keyPath,
    '-out',
    certPath,
    '-subj',
    '/CN=127.0.0.1',
    '-addext',
    'subjectAltName=IP:127.0.0.1,DNS:localhost',
  ])
}

function stopExisting() {
  spawnSync('docker', ['rm', '-f', RELAY_CONTAINER_NAME], { encoding: 'utf8' })
  if (!fs.existsSync(proxyPidPath)) return
  const pid = Number(fs.readFileSync(proxyPidPath, 'utf8').trim())
  if (Number.isInteger(pid) && pid > 0) {
    try {
      process.kill(pid)
    } catch {
      /* already gone */
    }
  }
  fs.rmSync(proxyPidPath, { force: true })
}

async function main() {
  if (!dockerAvailable()) {
    throw new Error('Docker is required to start the local e2e relay.')
  }
  stopExisting()
  ensureCerts()

  run('docker', [
    'run',
    '-d',
    '--name',
    RELAY_CONTAINER_NAME,
    '-p',
    `${RELAY_WS_HOST}:${RELAY_WS_PORT}:8080`,
    '-v',
    `${configPath}:/usr/src/app/config.toml:ro`,
    RELAY_IMAGE,
  ])

  await waitForTcp(RELAY_WS_PORT, 30_000)

  const proxy = spawn(process.execPath, [path.join(scriptDir, 'tls-proxy.mjs')], {
    detached: true,
    stdio: 'ignore',
  })
  proxy.unref()
  fs.writeFileSync(proxyPidPath, String(proxy.pid))

  await waitForTcp(RELAY_WSS_PORT, 15_000)
  await waitForNip11(15_000)
  console.log(`E2E relay ready at wss://${RELAY_WS_HOST}:${RELAY_WSS_PORT}`)
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err)
  process.exit(1)
})
