import { chromium } from "playwright"
const b = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] })
const p = await b.newPage({ viewport: { width: 1280, height: 900 }, colorScheme: "dark" })
await p.goto("http://localhost:5174/"); await p.waitForTimeout(2500)
await p.getByRole("button", { name: "Settings" }).click(); await p.waitForTimeout(400)
await p.locator("aside").screenshot({ path: process.argv[2], clip: undefined })
await b.close()
