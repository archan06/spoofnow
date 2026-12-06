// Render the chosen icon at several sizes plus the wordmark. Usage: node scripts/brandcheck.mjs <png>
import { chromium } from "playwright"
import { readFileSync } from "node:fs"
const icon = readFileSync("../brand/icon.svg", "utf8"), word = readFileSync("../brand/wordmark.svg", "utf8")
const font = readFileSync("node_modules/@fontsource/jetbrains-mono/files/jetbrains-mono-latin-700-normal.woff2").toString("base64")
const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: 900, height: 420 } })
await p.setContent(`<style>@font-face{font-family:"JetBrains Mono";font-weight:700;src:url(data:font/woff2;base64,${font})}
body{margin:0;background:#11161A;display:flex;flex-direction:column;gap:24px;padding:28px}.r{display:flex;align-items:end;gap:24px}</style>
<div class="r">${[256, 128, 64, 32, 16].map(s => `<div style="width:${s}px;height:${s}px">${icon.replace("<svg ", `<svg width="${s}" height="${s}" `)}</div>`).join("")}</div>
<div style="width:520px">${word.replace("<svg ", '<svg width="520" ')}</div>`)
await p.waitForTimeout(400); await p.screenshot({ path: process.argv[2] }); await b.close()
