// Render brand/concepts/*.svg as a comparison sheet. Usage: node scripts/sheet.mjs <png>
import { chromium } from "playwright"
import { readFileSync, readdirSync } from "node:fs"
import { resolve } from "node:path"
const dir = resolve("../brand/concepts")
const font = resolve("node_modules/@fontsource/jetbrains-mono/files/jetbrains-mono-latin-700-normal.woff2")
const names = { "1": "Lock-on", "2": "Prompt pin", "3": "Glitch pin", "4": "Ghost jump", "5": "Wire globe", "6": "S monogram" }
const tiles = readdirSync(dir).filter(f => f.endsWith(".svg")).sort().map(f => {
  const svg = readFileSync(`${dir}/${f}`, "utf8")
  return `<figure><div class="big">${svg}</div><div class="row"><div class="small">${svg}</div><figcaption>${f[0]}. ${names[f[0]]}</figcaption></div></figure>`
}).join("")
const b = await chromium.launch()
const p = await b.newPage({ viewport: { width: 1320, height: 960 } })
await p.setContent(`<style>
@font-face { font-family: "JetBrains Mono"; font-weight: 700; src: url(data:font/woff2;base64,${readFileSync(font).toString("base64")}) }
body { margin: 0; background: #11161A; font: 700 18px "JetBrains Mono"; color: #C6F6D9 }
main { display: grid; grid-template-columns: repeat(3, 1fr); gap: 28px; padding: 32px }
.big svg { width: 100%; display: block } .small svg { width: 64px; height: 64px; display: block }
.row { display: flex; align-items: center; gap: 14px; margin-top: 6px } figure { margin: 0 }
</style><main>${tiles}</main>`)
await p.waitForTimeout(600)
await p.screenshot({ path: process.argv[2], fullPage: true })
await b.close()
