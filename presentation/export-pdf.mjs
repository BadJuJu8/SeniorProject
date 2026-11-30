// Export the deck to a single PDF (all slides, 1920x1080, all fragments shown).
// Usage: node export-pdf.mjs [outfile.pdf]
import { createServer } from 'vite'
import { chromium } from 'playwright'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const root = here
const PORT = 5198
const BASE = `http://127.0.0.1:${PORT}`
const out = resolve(here, process.argv[2] ?? 'midpoint-presentation.pdf')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const server = await createServer({ root, server: { port: PORT, host: '127.0.0.1', strictPort: true }, logLevel: 'error' })
await server.listen()
const browser = await chromium.launch()
try {
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } })
  await page.goto(`${BASE}/?print`)
  await page.waitForSelector('.print-page')
  await page.evaluate(() => document.fonts.ready)
  await sleep(1200)
  const pages = await page.$$eval('.print-page', (els) => els.length)
  await page.emulateMedia({ media: 'print' })
  await page.pdf({
    path: out,
    width: '1920px',
    height: '1080px',
    printBackground: true,
    margin: { top: 0, right: 0, bottom: 0, left: 0 },
    preferCSSPageSize: true,
  })
  console.log(`wrote ${pages}-page PDF to ${out}`)
} finally {
  await browser.close()
  await server.close()
}
