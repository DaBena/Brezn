/**
 * Stop the local e2e relay container and TLS proxy. Safe to run twice.
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { RELAY_CONTAINER_NAME } from './constants.mjs'

const runtimeDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '.runtime')
const proxyPidPath = path.join(runtimeDir, 'tls-proxy.pid')

spawnSync('docker', ['rm', '-f', RELAY_CONTAINER_NAME], { encoding: 'utf8' })

if (fs.existsSync(proxyPidPath)) {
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
