import { chromium } from "playwright"
const b = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] })
const p = await b.newPage({ viewport: { width: 1280, height: 820 } })
const errs = []; p.on("console", m => m.type()!=="debug" && errs.push(m.type()+": "+m.text())); p.on("pageerror", e => errs.push(String(e)))
p.on("requestfailed", r => errs.push("FAILED " + r.url() + " " + r.failure()?.errorText))
await p.goto("http://localhost:5174/"); await p.waitForTimeout(6000)
console.log(errs.slice(0,12).join("\n"))
console.log(await p.evaluate(() => { const c=document.querySelector("canvas"); const d=document.querySelector(".maplibregl-map"); return JSON.stringify({canvas: c && [c.width,c.height,c.style.cssText], map: d && d.getBoundingClientRect()}) }))
await b.close()
