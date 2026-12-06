// UI screenshots against the dev server (API must run with SPOOFNOW_FAKE_DEVICE=1). Usage: node scripts/shots.mjs <outdir>
import { chromium } from "playwright"
const out = process.argv[2] ?? "shots"
const url = "http://localhost:5174/"
const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] })
const page = await browser.newPage({ viewport: { width: 1280, height: 820 }, colorScheme: "dark" })
const errors = []
page.on("console", (m) => m.type() === "error" && errors.push(m.text()))
page.on("pageerror", (e) => errors.push(String(e)))
const shot = (n) => page.screenshot({ path: `${out}/${n}.png` })
const wait = (ms) => page.waitForTimeout(ms)

await page.goto(url); await wait(2500); await shot("01-empty")
await page.keyboard.press("Meta+k"); await page.keyboard.type("Shibuya Crossing"); await wait(2500); await shot("02-search")
await page.keyboard.press("Enter"); await wait(1200); await shot("03-selected")
await page.keyboard.press("Meta+Enter"); await wait(450); await shot("04-arrival-mid"); await wait(1400); await shot("05-arrived")
await page.getByRole("radio", { name: "Route" }).click()
await page.mouse.click(700, 380); await page.mouse.click(820, 470); await wait(2500); await shot("06-route-planned")
await page.getByRole("button", { name: /Start route/ }).click(); await wait(3500); await shot("07-route-playing")
await page.getByRole("button", { name: /Pause/ }).click(); await wait(500); await page.getByRole("button", { name: /Stop route/ }).click(); await wait(400)
await page.getByRole("button", { name: "Settings" }).click(); await wait(300); await shot("08-settings")
await page.getByRole("radio", { name: "Light" }).click(); await wait(800); await page.getByRole("button", { name: "Done" }).click()
await page.getByRole("radio", { name: "Saved" }).click(); await wait(500); await shot("09-light-saved")
await page.getByRole("button", { name: "Settings" }).click(); await page.getByRole("radio", { name: "Dark" }).click(); await page.getByRole("button", { name: "Done" }).click()
await page.getByRole("radio", { name: "History" }).click(); await wait(300); await shot("10-history")
await page.setViewportSize({ width: 720, height: 560 }); await wait(800); await shot("11-small")
await page.setViewportSize({ width: 1280, height: 820 }); await page.getByRole("radio", { name: "Location" }).click()
await page.keyboard.press("Tab"); await page.keyboard.press("Tab"); await wait(200); await shot("12-focus")
console.log(JSON.stringify(errors, null, 1))
await browser.close()
