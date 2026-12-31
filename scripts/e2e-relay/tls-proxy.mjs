/**
 * TLS terminator for the local e2e relay: wss/https :7443 → ws/http :7777.
 * Usage: node scripts/e2e-relay/tls-proxy.mjs
 */
import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { RELAY_WS_HOST, RELAY_WS_PORT, RELAY_WSS_PORT } from './constants.mjs'

const runtimeDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '.runtime')
const key = fs.readFileSync(path.join(runtimeDir, 'key.pem'))
const cert = fs.readFileSync(path.join(runtimeDir, 'cert.pem'))

function proxyHttp(req, res) {
  const proxy = http.request(
    {
      hostname: RELAY_WS_HOST,
      port: RELAY_WS_PORT,
      path: req.url,
      method: req.method,
      headers: { ...req.headers, host: `${RELAY_WS_HOST}:${RELAY_WS_PORT}` },
    },
    (pres) => {
      res.writeHead(pres.statusCode ?? 502, pres.headers)
      pres.pipe(res)
    },
  )
  proxy.on('error', () => {
    if (!res.headersSent) res.writeHead(502)
    res.end()
  })
  req.pipe(proxy)
}

function proxyUpgrade(req, socket, head) {
  const backend = net.connect(RELAY_WS_PORT, RELAY_WS_HOST, () => {
    const lines = [`${req.method} ${req.url} HTTP/1.1`]
    for (const [name, value] of Object.entries(req.headers)) {
      if (value == null) continue
      if (name.toLowerCase() === 'host') {
        lines.push(`Host: ${RELAY_WS_HOST}:${RELAY_WS_PORT}`)
        continue
      }
      lines.push(`${name}: ${Array.isArray(value) ? value.join(', ') : value}`)
    }
    backend.write(`${lines.join('\r\n')}\r\n\r\n`)
    if (head?.length) backend.write(head)
    socket.pipe(backend)
    backend.pipe(socket)
  })
  const closeBoth = () => {
    socket.destroy()
    backend.destroy()
  }
  backend.on('error', closeBoth)
  socket.on('error', closeBoth)
}

const server = https.createServer({ key, cert }, proxyHttp)
server.on('upgrade', proxyUpgrade)
server.listen(RELAY_WSS_PORT, RELAY_WS_HOST)
