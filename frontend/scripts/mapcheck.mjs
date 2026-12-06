// Screenshot the running app at a URL and list console errors. Usage: node scripts/mapcheck.mjs <url> <png>
import { chromium } from "playwright"
const [url, png] = process.argv.slice(2)
const b = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] })
const p = await b.newPage({ viewport: { width: 1280, height: 820 }, colorScheme: "dark" })
const errs = []; p.on("console", m => m.type() === "error" && errs.push(m.text())); p.on("pageerror", e => errs.push(String(e)))
await p.goto(url); await p.waitForTimeout(8000); await p.screenshot({ path: png })
console.log(JSON.stringify({ errors: errs.slice(0, 5), mapbox: await p.evaluate(() => !!document.querySelector(".mapboxgl-map")) }))
await b.close()
