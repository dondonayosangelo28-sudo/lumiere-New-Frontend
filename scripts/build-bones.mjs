#!/usr/bin/env node
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const cwd = process.cwd()
const port = Number(process.env.BONEYARD_PORT || 4173)
const baseUrl = `http://127.0.0.1:${port}`
const cdpPort = Number(process.env.BONEYARD_CDP_PORT || 9222)
const viteBin = resolve(cwd, 'node_modules/vite/bin/vite.js')
const boneyardBin = resolve(cwd, 'node_modules/boneyard-js/bin/cli.js')

function findSystemBrowser() {
  const candidates =
    process.platform === 'win32'
      ? [
          'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
          'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
          'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
          'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
        ]
      : process.platform === 'darwin'
        ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']
        : ['google-chrome', 'chromium', 'chromium-browser']
  return candidates.find((p) => (p.includes('/') || p.includes('\\') ? existsSync(p) : false)) ?? null
}

async function waitForHttp(url, timeoutMs = 20_000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url)
      if (res.ok) return
    } catch {}
    await new Promise((r) => setTimeout(r, 250))
  }
  throw new Error(`Timed out waiting for ${url}`)
}

function runNode(scriptPath, args) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(process.execPath, [scriptPath, ...args], { cwd, stdio: 'inherit' })
    child.on('exit', (code) => {
      if (code === 0) resolvePromise()
      else rejectPromise(new Error(`${scriptPath} exited with code ${code}`))
    })
    child.on('error', rejectPromise)
  })
}

async function main() {
  const passThrough = process.argv.slice(2)
  console.log('1/3 Building app for Boneyard capture...')
  await runNode(viteBin, ['build'])

  console.log(`2/3 Starting Vite preview on ${baseUrl}...`)
  const preview = spawn(process.execPath, [viteBin, 'preview', '--host', '127.0.0.1', '--port', String(port), '--strictPort'], {
    cwd,
    stdio: 'ignore',
  })

  let browserProc = null
  let tempProfile = null

  try {
    await waitForHttp(baseUrl)

    const boneyardArgs = ['build', baseUrl, '--no-scan', '--force', ...passThrough]
    const sysBrowser = findSystemBrowser()
    const hasCdpFlag = passThrough.includes('--cdp')

    if (!hasCdpFlag && sysBrowser) {
      tempProfile = mkdtempSync(join(tmpdir(), 'lumiere-boneyard-cdp-'))
      browserProc = spawn(
        sysBrowser,
        [
          '--headless=new',
          `--remote-debugging-port=${cdpPort}`,
          `--user-data-dir=${tempProfile}`,
          '--no-first-run',
          '--no-default-browser-check',
        ],
        { stdio: 'ignore' },
      )
      await waitForHttp(`http://127.0.0.1:${cdpPort}/json/version`, 15_000)
      boneyardArgs.push('--cdp', String(cdpPort))
    }

    console.log('3/3 Running boneyard-js build...')
    await runNode(boneyardBin, boneyardArgs)
  } finally {
    if (browserProc) {
      try {
        browserProc.kill()
      } catch {}
    }
    if (preview) {
      try {
        preview.kill()
      } catch {}
    }
    if (tempProfile) {
      try {
        rmSync(resolve(tempProfile), { recursive: true, force: true })
      } catch {}
    }
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err)
    process.exit(1)
  })
