// PNG -> WebP with Chromium's encoder. Usage: node scripts/towebp.mjs <in.png> <out.webp> [quality]
import { chromium } from "playwright"
import { readFileSync, writeFileSync } from "node:fs"
const [inp, out, q = "0.82"] = process.argv.slice(2)
const b = await chromium.launch(); const p = await b.newPage()
const data = await p.evaluate(async ([png, q]) => {
  const img = new Image(); img.src = "data:image/png;base64," + png; await img.decode()
  const c = document.createElement("canvas"); c.width = img.width; c.height = img.height
  c.getContext("2d").drawImage(img, 0, 0); return c.toDataURL("image/webp", Number(q)).split(",")[1]
}, [readFileSync(inp).toString("base64"), q])
writeFileSync(out, Buffer.from(data, "base64")); await b.close()
