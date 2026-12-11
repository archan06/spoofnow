import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react"
import type * as maplibregl from "maplibre-gl"
import "maplibre-gl/dist/maplibre-gl.css"
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url"
import "mapbox-gl/dist/mapbox-gl.css"
import type { Feature } from "geojson"
import { MAPBOX_TOKEN, type LngLat, type Spot } from "@/api"
import { applyPalette, buildStyle, palettes, recolorMapbox } from "@/mapStyle"
import { copy } from "@/copy"

// Mapbox when a token is set at build time (frontend/.env.local: VITE_MAPBOX_TOKEN=pk...), else MapLibre + OpenFreeMap.
// The two share the API this file uses, so one code path drives either. Only one may load: MapLibre tags the
// built-in Set/Error classes for its worker serializer, which then breaks Mapbox's ("reading 'omit'").
type GL = typeof maplibregl
async function loadGL(): Promise<GL> {
  if (MAPBOX_TOKEN) {
    const mapboxgl = (await import("mapbox-gl")).default
    mapboxgl.accessToken = MAPBOX_TOKEN
    return mapboxgl as unknown as GL
  }
  const maplibre = await import("maplibre-gl")
  maplibre.setWorkerUrl(workerUrl)  // Vite emits the worker as an asset only when it is imported explicitly
  return maplibre
}

/** Location dot with a soft halo. Solid = simulated, dashed ring = picked but not sent. */
const dot = (color: string, dashed = false) =>
  `<svg viewBox="-22 -22 44 44" aria-hidden="true">` +
  (dashed
    ? `<circle r="10" fill="none" stroke="${color}" stroke-width="2" stroke-dasharray="4 3"/><circle r="3" fill="${color}"/>`
    : `<circle r="16" fill="${color}" opacity=".18"/><circle r="8" fill="${color}" stroke="#fff" stroke-width="3"/>`) +
  `</svg>`

/** Mapbox 3D: terrain, extruded buildings and a starfield sky (the "sn-" prefix keeps recolorMapbox off them). */
function add3D(map: maplibregl.Map, theme: "dark" | "light") {
  const m = map as any
  m.addSource("sn-dem", { type: "raster-dem", url: "mapbox://mapbox.mapbox-terrain-dem-v1", tileSize: 512, maxzoom: 14 })
  m.setTerrain({ source: "sn-dem", exaggeration: 1.3 })
  const firstLabel = m.getStyle().layers.find((l: any) => l.type === "symbol" && l.layout?.["text-field"])?.id
  m.addLayer({
    id: "sn-buildings-3d", type: "fill-extrusion", source: "composite", "source-layer": "building",
    filter: ["==", ["get", "extrude"], "true"], minzoom: 13,
    paint: {
      "fill-extrusion-height": ["get", "height"], "fill-extrusion-base": ["get", "min_height"],
      "fill-extrusion-opacity": 0.6,  // see-through enough that the route behind a tower still shows "fill-extrusion-vertical-gradient": true,
    },
  }, firstLabel)
  style3D(map, theme)
}

function style3D(map: maplibregl.Map, theme: "dark" | "light") {
  const m = map as any
  const dark = theme === "dark"
  if (m.getLayer("sn-buildings-3d")) m.setPaintProperty("sn-buildings-3d", "fill-extrusion-color", dark ? "#2A2C30" : "#E1E3E7")
  m.setFog(dark
    ? { color: "#1B1C1F", "high-color": "#232528", "horizon-blend": 0.08, "space-color": "#121315", "star-intensity": 0.15 }
    : { color: "#F2F3F5", "high-color": "#DDE0E5", "horizon-blend": 0.1, "space-color": "#ECEDEF", "star-intensity": 0 })
}

export interface Arrival { from: LngLat | null; to: LngLat; key: number }
export interface MapHandle { zoomIn: () => void; zoomOut: () => void; fit: (coords: LngLat[]) => void; center: () => LngLat | null }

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

/** Stop badges read S, 2, 3 … E, like the panel list. */
export const stopLabel = (i: number, n: number) => (i === 0 ? "S" : i === n - 1 ? "E" : String(i + 1))
export const stopKind = (i: number, n: number) => (i === 0 ? "start" : i === n - 1 ? "end" : "via")
const RAMP = ["interpolate", ["linear"], ["line-progress"], 0, "#6FE3A8", 1, "#E57AA8"] as any

export const MapView = forwardRef<MapHandle, Props>(function MapView({ theme, selected, simulated, arrival, routeLine, routePlaying, stops, focus, onPick }, ref) {
  const box = useRef<HTMLDivElement>(null)
  const mapRef = useRef<maplibregl.Map | null>(null)
  const ready = useRef<Promise<void> | null>(null)
  const pick = useRef(onPick)
  pick.current = onPick
  const simMarker = useRef<maplibregl.Marker | null>(null)
  const selMarker = useRef<maplibregl.Marker | null>(null)
  const stopMarkers = useRef<maplibregl.Marker[]>([])
  const glRef = useRef<GL | null>(null)
  const [mapReady, setMapReady] = useState(false)  // the effects below re-run once the library has loaded

  useImperativeHandle(ref, () => ({
    zoomIn: () => mapRef.current?.zoomIn(),
    center: () => { const c = mapRef.current?.getCenter(); return c ? [c.lng, c.lat] : null },
    zoomOut: () => mapRef.current?.zoomOut(),
    fit: (coords) => {
      const map = mapRef.current, gl = glRef.current
      if (!map || !gl || !coords.length) return
      const b = coords.reduce((bb, c) => bb.extend(c), new gl.LngLatBounds(coords[0], coords[0]))
      map.fitBounds(b, { padding: { top: 120, bottom: 120, left: 80, right: 400 }, duration: reduced() ? 0 : 800 })
    },
  }), [])

  // create the map once
  useEffect(() => {
    let cancelled = false
    let cleanup = () => {}
    loadGL().then((gl) => {
    if (cancelled) return
    glRef.current = gl
    const map = new gl.Map({
      container: box.current!,
      style: MAPBOX_TOKEN ? ("mapbox://styles/mapbox/dark-v11" as any) : buildStyle(palettes[theme]),
      center: [-73.9855, 40.758],
      zoom: 15,
      pitch: 55,  // 3D by default; the compass button resets to flat top-down
      bearing: -17,
      attributionControl: false,
    })
    map.addControl(new gl.AttributionControl({ compact: true, customAttribution: MAPBOX_TOKEN ? undefined : "© OpenMapTiles © OpenStreetMap contributors" }), "bottom-right")
    map.getCanvas().setAttribute("aria-label", copy.map.label)
    map.on("click", (e) => pick.current([e.lngLat.lng, e.lngLat.lat]))
    ready.current = new Promise((resolve) =>
      map.on("load", () => {
        if (MAPBOX_TOKEN) {
          recolorMapbox(map, palettes[theme])
          add3D(map, theme)
        }
        map.addSource("route", { type: "geojson", data: EMPTY, lineMetrics: true })  // lineMetrics: needed for the gradient
        map.addSource("arc", { type: "geojson", data: EMPTY })
        map.addLayer({ id: "sn-route", type: "line", source: "route", layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-gradient": RAMP, "line-width": 4.5 } })
        map.addLayer({ id: "sn-arc", type: "line", source: "arc", layout: { "line-cap": "round" }, paint: { "line-color": "#6FE3A8", "line-width": 2, "line-dasharray": [0.6, 2] } })
        resolve()
      }),
    )
    // simulated reticle with its three ripple rings
    const el = document.createElement("div")
    el.className = "sn-pin"
    el.innerHTML = dot("var(--overprint)") + '<span class="sn-ring"></span><span class="sn-ring"></span><span class="sn-ring"></span>'
    simMarker.current = new gl.Marker({ element: el, anchor: "center" })
    // picked but not sent to the phone yet
    const sel = document.createElement("div")
    sel.className = "sn-pin"
    sel.innerHTML = dot("var(--ink)", true)
    selMarker.current = new gl.Marker({ element: sel, anchor: "center" })
    mapRef.current = map
    const resize = new ResizeObserver(() => map.resize())
    resize.observe(box.current!)
    cleanup = () => { resize.disconnect(); map.remove() }
    setMapReady(true)
    })
    return () => { cancelled = true; cleanup() }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const map = mapRef.current
    ready.current?.then(() => {
      if (!map) return
      if (MAPBOX_TOKEN) {
        recolorMapbox(map, palettes[theme])
        style3D(map, theme)
      } else applyPalette(map, palettes[theme])
      map.setPaintProperty("sn-route", "line-opacity", routePlaying ? 1 : 0.85)
      map.setPaintProperty("sn-arc", "line-color", getComputedStyle(document.documentElement).getPropertyValue("--overprint").trim())
    })
  }, [theme, routePlaying, mapReady])

  // a moving pin has left the arc behind
  useEffect(() => {
    const map = mapRef.current
    if (routePlaying && map) ready.current?.then(() => (map.getSource("arc") as maplibregl.GeoJSONSource).setData(EMPTY))
  }, [routePlaying])

  // the simulated pin follows the phone's location (route ticks move it without ceremony)
  useEffect(() => {
    const m = simMarker.current, map = mapRef.current
    if (!m || !map) return
    if (simulated) {
      m.setLngLat(ll(simulated))
      if (!m.getElement().isConnected) m.addTo(map)  // re-adding restarts the CSS animations on every update
    }
    else {
      m.remove()
      ready.current?.then(() => (map.getSource("arc") as maplibregl.GeoJSONSource | undefined)?.setData(EMPTY))
    }
  }, [simulated, mapReady])

  useEffect(() => {
    const m = selMarker.current, map = mapRef.current
    if (!m || !map) return
    const same = selected && simulated && Math.abs(selected.lat - simulated.lat) < 1e-7 && Math.abs(selected.lon - simulated.lon) < 1e-7
    if (selected && !same) m.setLngLat(ll(selected)).addTo(map)
    else m.remove()
  }, [selected, simulated, mapReady])

  useEffect(() => {
    if (focus) mapRef.current?.flyTo({ center: focus.center, zoom: Math.max(mapRef.current.getZoom(), 14), duration: reduced() ? 0 : 700 })
  }, [focus, mapReady])

  // route line + lettered stops
  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    ready.current?.then(() => (map.getSource("route") as maplibregl.GeoJSONSource).setData(routeLine ? line(routeLine) : EMPTY))
  }, [routeLine, mapReady])

  useEffect(() => {
    const map = mapRef.current, gl = glRef.current
    if (!map || !gl) return
    stopMarkers.current.forEach((m) => m.remove())
    stopMarkers.current = stops.map((s, i) => {
      const el = document.createElement("div")
      el.className = "sn-stop"
      el.textContent = stopLabel(i, stops.length)
      el.dataset.kind = stopKind(i, stops.length)
      return new gl.Marker({ element: el }).setLngLat(ll(s)).addTo(map)
    })
  }, [stops, mapReady])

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
      const drop = () => {
        pinEl.classList.remove("drop"); void pinEl.offsetWidth; pinEl.classList.add("drop")
        timers.push(window.setTimeout(() => pinEl.classList.remove("drop"), 1100))  // lock-on plays once
      }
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
})
