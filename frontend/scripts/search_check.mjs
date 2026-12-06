import { chromium } from "playwright"
const b = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] })
const p = await b.newPage({ viewport: { width: 1280, height: 900 } })
await p.goto("http://127.0.0.1:8765/"); await p.waitForTimeout(3000)
for (const q of ["Shibuya Scramble Crossing", "1600 Pennsylvania Avenue NW, Washington", "Eiffel Tower"]) {
  await p.keyboard.press("Meta+k"); await p.keyboard.press("Meta+a"); await p.keyboard.type(q); await p.waitForTimeout(3000)
  const top = await p.locator('[role="option"]').first().innerText().catch(() => "(none)")
  console.log(q, "=>", top.replace(/\n/g, " | ").slice(0, 110))
}
await b.close()
