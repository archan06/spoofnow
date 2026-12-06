// 1440x900 portfolio screenshot of the built app (backend serves frontend/dist). Usage: node scripts/portfolio_shot.mjs <png>
import { chromium } from "playwright"
const b = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] })
const p = await b.newPage({ viewport: { width: 1440, height: 900 }, colorScheme: "dark" })
await p.goto("http://127.0.0.1:8765/"); await p.waitForTimeout(4000)
await p.request.post("http://127.0.0.1:8765/api/location/clear").catch(() => {})
await p.keyboard.press("Meta+k"); await p.keyboard.type("Shibuya Scramble Crossing"); await p.waitForTimeout(2500)
await p.keyboard.press("Enter"); await p.waitForTimeout(1500)
await p.keyboard.press("Meta+Enter"); await p.waitForTimeout(6000)
await p.screenshot({ path: process.argv[2] })
await b.close()
