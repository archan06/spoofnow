import { chromium } from "playwright"
const b = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] })
const p = await b.newPage({ viewport: { width: 1280, height: 820 }, colorScheme: "dark" })
await p.goto("http://localhost:5174/"); await p.waitForTimeout(2500)
const out = process.argv[2]
for (let i = 1; i <= 4; i++) {
  await p.keyboard.press("Tab"); await p.waitForTimeout(150)
  console.log(i, await p.evaluate(() => { const a = document.activeElement; return a?.tagName + " " + (a?.getAttribute("aria-label") ?? a?.textContent?.slice(0, 30)) + " outline=" + getComputedStyle(a).outlineStyle }))
  await p.screenshot({ path: `${out}/focus-${i}.png`, clip: { x: 0, y: 0, width: 400, height: 520 } })
}
await b.close()
