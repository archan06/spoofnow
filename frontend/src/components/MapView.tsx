import { useEffect, useRef } from "react"
import * as maplibregl from "maplibre-gl"
import "maplibre-gl/dist/maplibre-gl.css"
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url"
import type { Feature } from "geojson"
import type { LngLat, Spot } from "@/api"
import { applyPalette, buildStyle, palettes } from "@/mapStyle"
import { copy } from "@/copy"

// Vite emits the worker as an asset only when it is imported explicitly
maplibregl.setWorkerUrl(workerUrl)

const PIN = "M0,96 C-10,76 -40,46 -40,0 A40,40 0 1 1 40,0 C40,46 10,76 0,96 Z"
const pinSvg = (fill: string, stroke: string, hole: string) =>
  `<svg viewBox="-44 -44 88 144" aria-hidden="true"><path d="${PIN}" fill="${fill}" stroke="${stroke}" stroke-width="7"/><circle r="15" fill="${hole}"/></svg>`

export interface Arrival { from: LngLat | null; to: LngLat; key: number }

interface Props {
  theme: "dark" | "light"
  selected: Spot | null
  simulated: Spot | null
  arrival: Arrival | null
  routeLine: LngLat[] | null
  routePlaying: boolean
  stops: Spot[]
  focus: { center: LngLat; key: number } | null
  onPick: (p: LngLat) => void
}

const reduced = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches
const ll = (s: Spot): LngLat => [s.lon, s.lat]

/** A gentle curve from a to b, bowed sideways by a quarter of its length. */
function arcPoints(a: LngLat, b: LngLat, n = 64): LngLat[] {
  const [mx, my] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]]
  const c: LngLat = [mx - dy * 0.25, my + dx * 0.25]
  return Array.from({ length: n + 1 }, (_, i) => {
    const t = i / n, u = 1 - t
    return [u * u * a[0] + 2 * u * t * c[0] + t * t * b[0], u * u * a[1] + 2 * u * t * c[1] + t * t * b[1]] as LngLat
  })
}

const line = (coords: LngLat[]): Feature => ({ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: coords } })
const EMPTY = line([])

export function MapView({ theme, selected, simulated, arrival, routeLine, routePlaying, stops, focus, onPick }: Props) {
  const box = useRef<HTMLDivElement>(null)
  const mapRef = useRef<maplibregl.Map | null>(null)
  const ready = useRef<Promise<void> | null>(null)
  const pick = useRef(onPick)
  pick.current = onPick
  const simMarker = useRef<maplibregl.Marker | null>(null)
  const selMarker = useRef<maplibregl.Marker | null>(null)
  const stopMarkers = useRef<maplibregl.Marker[]>([])

  // create the map once
  useEffect(() => {
    const map = new maplibregl.Map({
      container: box.current!,
      style: buildStyle(palettes[theme]),
      center: [-73.9855, 40.758],
      zoom: 12,
      attributionControl: { compact: true, customAttribution: "© OpenMapTiles © OpenStreetMap contributors" },
    })
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "bottom-right")
    map.getCanvas().setAttribute("aria-label", copy.map.label)
    map.on("click", (e) => pick.current([e.lngLat.lng, e.lngLat.lat]))
    ready.current = new Promise((resolve) =>
      map.on("load", () => {
        map.addSource("route", { type: "geojson", data: EMPTY })
        map.addSource("arc", { type: "geojson", data: EMPTY })
        map.addLayer({ id: "route-line", type: "line", source: "route", layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": "#93A7A9", "line-width": 3, "line-dasharray": [1.5, 1.5] } })
        map.addLayer({ id: "arc-line", type: "line", source: "arc", layout: { "line-cap": "round" }, paint: { "line-color": "#E0479E", "line-width": 2.5, "line-dasharray": [0.2, 2.4] } })
        resolve()
      }),
    )
    // simulated (magenta) pin with its three ripple rings
    const el = document.createElement("div")
    el.className = "sn-pin"
    el.innerHTML = pinSvg("var(--overprint)", "var(--overprint)", "var(--deep)") + '<span class="sn-ring"></span><span class="sn-ring"></span><span class="sn-ring"></span>'
    simMarker.current = new maplibregl.Marker({ element: el, anchor: "bottom" })
    // selected (hollow ink) pin: picked but not sent to the phone yet
    const sel = document.createElement("div")
    sel.className = "sn-pin"
    sel.innerHTML = pinSvg("transparent", "var(--ink)", "var(--ink)")
    selMarker.current = new maplibregl.Marker({ element: sel, anchor: "bottom" })
    mapRef.current = map
    const resize = new ResizeObserver(() => map.resize())
    resize.observe(box.current!)
    return () => { resize.disconnect(); map.remove() }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const map = mapRef.current
    ready.current?.then(() => {
      if (!map) return
      applyPalette(map, palettes[theme])
      map.setPaintProperty("route-line", "line-color", routePlaying ? getComputedStyle(document.documentElement).getPropertyValue("--overprint").trim() : palettes[theme].label)
      map.setPaintProperty("arc-line", "line-color", getComputedStyle(document.documentElement).getPropertyValue("--overprint").trim())
    })
  }, [theme, routePlaying])

  // a moving pin has left the arc behind
  useEffect(() => {
    const map = mapRef.current
    if (routePlaying && map) ready.current?.then(() => (map.getSource("arc") as maplibregl.GeoJSONSource).setData(EMPTY))
  }, [routePlaying])

  // the simulated pin follows the phone's location (route ticks move it without ceremony)
  useEffect(() => {
    const m = simMarker.current, map = mapRef.current
    if (!m || !map) return
    if (simulated) m.setLngLat(ll(simulated)).addTo(map)
    else {
      m.remove()
      ready.current?.then(() => (map.getSource("arc") as maplibregl.GeoJSONSource | undefined)?.setData(EMPTY))
    }
  }, [simulated])

  useEffect(() => {
    const m = selMarker.current, map = mapRef.current
    if (!m || !map) return
    const same = selected && simulated && Math.abs(selected.lat - simulated.lat) < 1e-7 && Math.abs(selected.lon - simulated.lon) < 1e-7
    if (selected && !same) m.setLngLat(ll(selected)).addTo(map)
    else m.remove()
  }, [selected, simulated])

  useEffect(() => {
    if (focus) mapRef.current?.flyTo({ center: focus.center, zoom: Math.max(mapRef.current.getZoom(), 14), duration: reduced() ? 0 : 700 })
  }, [focus])

  // route line + lettered stops
  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    ready.current?.then(() => (map.getSource("route") as maplibregl.GeoJSONSource).setData(routeLine ? line(routeLine) : EMPTY))
  }, [routeLine])

  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    stopMarkers.current.forEach((m) => m.remove())
    stopMarkers.current = stops.map((s, i) => {
      const el = document.createElement("div")
      el.className = "sn-stop"
      el.textContent = String.fromCharCode(65 + (i % 26))
      return new maplibregl.Marker({ element: el }).setLngLat(ll(s)).addTo(map)
    })
  }, [stops])

  // the change-location moment: fly, draw the arc from the last spot, drop the pin, ripple
  useEffect(() => {
    const map = mapRef.current
    if (!map || !arrival) return
    let raf = 0
    const timers: number[] = []
    ready.current?.then(() => {
      const src = map.getSource("arc") as maplibregl.GeoJSONSource
      const pts = arrival.from ? arcPoints(arrival.from, arrival.to) : []
      const pinEl = simMarker.current!.getElement()
      const drop = () => { pinEl.classList.remove("drop"); void pinEl.offsetWidth; pinEl.classList.add("drop") }
      const zoom = Math.max(map.getZoom(), 13)
      if (reduced()) {
        map.jumpTo({ center: arrival.to, zoom })
        src.setData(line(pts))
        return
      }
      map.flyTo({ center: arrival.to, zoom, duration: 900 })
      const start = performance.now() + 300
      const step = (now: number) => {
        const t = Math.min(1, Math.max(0, (now - start) / 500))
        src.setData(line(pts.slice(0, Math.max(2, Math.ceil(t * pts.length)))))
        if (t < 1) raf = requestAnimationFrame(step)
      }
      if (pts.length) raf = requestAnimationFrame(step)
      timers.push(window.setTimeout(drop, 900))
    })
    return () => { cancelAnimationFrame(raf); timers.forEach(clearTimeout) }
  }, [arrival])

  // maplibre's own CSS makes its container position:relative, so it needs a positioned wrapper to fill the window
  return (
    <div className="absolute inset-0">
      <div ref={box} className="h-full w-full" />
    </div>
  )
}
