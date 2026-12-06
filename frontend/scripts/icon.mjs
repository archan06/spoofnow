// Render brand/icon.svg to a 1024px PNG with a transparent background. Usage: node scripts/icon.mjs <svg> <png>
import { chromium } from "playwright"
import { readFileSync } from "node:fs"
const [svg, png] = process.argv.slice(2)
const b = await chromium.launch()
const p = await b.newPage({ viewport: { width: 1024, height: 1024 } })
await p.setContent(`<style>html,body{margin:0;background:transparent}</style>${readFileSync(svg, "utf8").replace("<svg ", '<svg width="1024" height="1024" ')}`)
await p.screenshot({ path: png, omitBackground: true })
await b.close()
