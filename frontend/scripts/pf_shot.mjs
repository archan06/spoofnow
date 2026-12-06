import { chromium } from "playwright"
const out = process.argv[2]
const b = await chromium.launch()
for (const scheme of ["light", "dark"]) {
  const p = await b.newPage({ viewport: { width: 1280, height: 900 }, colorScheme: scheme })
  const errs = []; p.on("pageerror", e => errs.push(String(e))); p.on("requestfailed", r => errs.push("FAILED " + r.url()))
  await p.goto("http://localhost:8899/"); await p.waitForTimeout(800)
  const el = p.locator("#spoofnow"); await el.scrollIntoViewIfNeeded(); await p.waitForTimeout(1500)
  await el.screenshot({ path: `${out}/pf-${scheme}.png` })
  console.log(scheme, JSON.stringify(errs.filter(e => !e.includes("nflillion"))))
}
await b.close()
