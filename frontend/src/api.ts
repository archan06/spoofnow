import { useEffect, useState } from "react"

export type LngLat = [number, number] // [lon, lat], the MapLibre order
export interface Spot { lat: number; lon: number; name?: string | null }
export interface Place extends Spot { id: number; name: string; created: number }
export interface HistoryItem extends Spot { id: number; at: number }
export interface Schedule { id: number; at: number; kind: "location" | "route"; payload: any; label: string | null }
export interface Settings { restore_on_quit: boolean; units: "kmh" | "mph"; jitter_m: number; theme: "dark" | "light" | "system"; remote_enabled: boolean; phone_address: string; auto_ready: boolean; lid_awake: "off" | "spoofed" | "open"; default_udid: string | null }
export interface RemoteLinks { enabled: boolean; port: number; links: { ip: string; tailscale: boolean; url: string }[] }

/** Set at build time in frontend/.env.local; turns on the Mapbox map and Mapbox address search. */
export const MAPBOX_TOKEN = import.meta.env.VITE_MAPBOX_TOKEN as string | undefined

// results near the map come first (the app registers the map centre)
let near: () => LngLat | null = () => null
export function searchNear(fn: () => LngLat | null) { near = fn }
const nearParam = () => { const c = near(); return c ? `&near=${c[0].toFixed(3)},${c[1].toFixed(3)}` : "" }
const nominatimSearch = (q: string) => call<SearchHit[]>("GET", `/search?q=${encodeURIComponent(q)}&lang=${encodeURIComponent(navigator.language)}${nearParam()}`)

/** Mapbox geocoding knows exact street addresses; Nominatim knows landmarks ("Shibuya Crossing") that Mapbox's
 *  geocoder doesn't. Ask both, and lead with Mapbox when the query has a number (house number, postcode). */
async function searchPlaces(q: string): Promise<SearchHit[]> {
  if (!MAPBOX_TOKEN) return nominatimSearch(q)
  const [mb, nom] = await Promise.allSettled([mapboxSearch(q), nominatimSearch(q)])
  const a = mb.status === "fulfilled" ? mb.value : [], b = nom.status === "fulfilled" ? nom.value : []
  if (!a.length && !b.length && mb.status === "rejected") throw mb.reason
  const [first, second] = /\d/.test(q) ? [a, b] : [b, a]
  return [...first.slice(0, 4), ...second.slice(0, 3)]
}

/** Mapbox geocoding: good at exact street addresses (house numbers), unlike Nominatim. */
async function mapboxSearch(q: string): Promise<SearchHit[]> {
  const url = new URL("https://api.mapbox.com/search/geocode/v6/forward")
  url.search = new URLSearchParams({ q, access_token: MAPBOX_TOKEN!, limit: "6", autocomplete: "true", proximity: near() ? `${near()![0]},${near()![1]}` : "ip", language: navigator.language.split("-")[0] }).toString()
  const res = await fetch(url).catch(() => null)
  if (!res?.ok) throw new ApiError("search_failed", res?.statusText ?? "fetch failed")
  const data = await res.json()
  return (data.features ?? []).map((f: any) => {
    const p = f.properties
    return { name: p.full_address ?? [p.name, p.place_formatted].filter(Boolean).join(", "), lat: p.coordinates.latitude, lon: p.coordinates.longitude }
  })
}
export interface Device { udid: string; name: string; model: string | null; ios: string; connection: "usb" | "wifi" }
export interface RouteState { state: "playing" | "paused"; index: number; total: number; speed_kmh: number; loop: boolean; mode: string; line_id: string; now_kmh: number; stopped: boolean }
export interface LiveState {
  phase: "disconnected" | "found" | "connecting" | "ready"
  device: Device | null
  error: { code: string; message: string } | null
  location: Spot | null
  route: RouteState | null
  route_end: { reason: "finished" | "stopped"; reset: boolean; at: number } | null // how the last route ended
  known: { udid: string; name: string; model: string | null; wifi_allowed?: boolean | null }[] // phones connected before, most recent first
  link: "usb" | "wifi" | "tailscale" | null // how the current phone is reached
  held: boolean // Disconnect pressed: no phone is picked up until Connect or a pick from the list
  waiting: string | null // udid of a phone picked from the list that hasn't shown up yet
}
export interface TailscaleDevice { name: string; os: string | null; ip: string | null; online: boolean }
export interface RouteStart { coordinates: LngLat[]; speed_kmh: number; loop: boolean; jitter_m: number; mode: string; road_kmh: number[] | null; lights: number[] | null; end_action: "stay" | "reset" }
export interface Plan { coordinates: LngLat[]; distance_m: number; duration_s: number; fixed_s: number; speed_kmh: number; road_kmh: number[] | null; lights: number[] | null }
export interface SearchHit { name: string; lat: number; lon: number }

export class ApiError extends Error {
  code: string
  constructor(code: string, message: string) { super(message); this.code = code }
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  } catch {
    throw new ApiError("offline", "fetch failed")
  }
  const data = await res.json().catch(() => null)
  if (!res.ok) {
    const err = data?.detail && typeof data.detail === "object" && !Array.isArray(data.detail) ? data.detail : data
    throw new ApiError(err?.code ?? (res.status === 422 ? "invalid" : "unknown"), err?.message ?? res.statusText)
  }
  return data as T
}

export const api = {
  connect: () => call<LiveState>("POST", "/device/connect"),
  wifi: () => call("POST", "/device/wifi"),
  disconnect: () => call<LiveState>("POST", "/device/disconnect"),
  tailscale: () => call<{ running: boolean; devices: TailscaleDevice[] }>("GET", "/tailscale"),
  useDevice: (udid: string) => call<LiveState>("POST", "/device/use", { udid }),
  renameDevice: (udid: string, name: string) => call<LiveState>("PATCH", `/devices/${encodeURIComponent(udid)}`, { name }),
  forgetDevice: (udid: string) => call<LiveState>("DELETE", `/devices/${encodeURIComponent(udid)}`),
  setLocation: (s: Spot) => call<LiveState>("POST", "/location", s),
  restore: () => call<LiveState>("POST", "/location/clear"),
  search: searchPlaces,
  remoteLinks: () => call<RemoteLinks>("GET", "/remote"),
  plan: (stops: LngLat[], mode: string) => call<Plan>("POST", "/route/plan", { stops, mode }),
  startRoute: (b: RouteStart) => call<LiveState>("POST", "/route/start", b),
  routeLine: () => call<{ id: string; coordinates: LngLat[] } | null>("GET", "/route/line"),
  pauseRoute: () => call<LiveState>("POST", "/route/pause"),
  resumeRoute: () => call<LiveState>("POST", "/route/resume"),
  stopRoute: () => call<LiveState>("POST", "/route/stop"),
  places: () => call<Place[]>("GET", "/places"),
  addPlace: (s: Spot) => call<{ id: number }>("POST", "/places", s),
  renamePlace: (id: number, name: string) => call("PATCH", `/places/${id}`, { name }),
  deletePlace: (id: number) => call("DELETE", `/places/${id}`),
  history: () => call<HistoryItem[]>("GET", "/history"),
  clearHistory: () => call("DELETE", "/history"),
  settings: () => call<Settings>("GET", "/settings"),
  updateSettings: (s: Partial<Settings>) => call<Settings>("PATCH", "/settings", s),
  schedules: () => call<Schedule[]>("GET", "/schedules"),
  addSchedule: (s: Omit<Schedule, "id">) => call<{ id: number }>("POST", "/schedules", s),
  deleteSchedule: (id: number) => call("DELETE", `/schedules/${id}`),
}

const EMPTY: LiveState = { phase: "disconnected", device: null, error: null, location: null, route: null, known: [], link: null, held: false, waiting: null, route_end: null }

/** Live backend state over the WebSocket; reconnects every 2 s if the socket drops. */
export function useLiveState(): [LiveState, boolean] {
  const [state, setState] = useState<LiveState>(EMPTY)
  const [online, setOnline] = useState(true)
  useEffect(() => {
    let ws: WebSocket | null = null
    let timer: number | undefined
    let closed = false
    const open = () => {
      ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/ws`)
      ws.onopen = () => setOnline(true)
      ws.onmessage = (e) => setState(JSON.parse(e.data))
      ws.onclose = () => {
        setOnline(false)
        if (!closed) timer = window.setTimeout(open, 2000)
      }
    }
    open()
    return () => { closed = true; clearTimeout(timer); ws?.close() }
  }, [])
  return [state, online]
}

/** "48.8584, 2.2945" or "48.8584 2.2945" -> Spot, else null. */
export function parseCoords(text: string): Spot | null {
  const m = text.trim().match(/^(-?\d+(?:\.\d+)?)\s*[,\s]\s*(-?\d+(?:\.\d+)?)$/)
  if (!m) return null
  const lat = Number(m[1]), lon = Number(m[2])
  return Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? { lat, lon } : null
}

// shortcut: only iPhone 13 to 16 are named; newer models show their raw id ("iPhone18,1") until added here.
const MODELS: Record<string, string> = {
  "iPhone14,2": "iPhone 13 Pro", "iPhone14,3": "iPhone 13 Pro Max", "iPhone14,4": "iPhone 13 mini", "iPhone14,5": "iPhone 13",
  "iPhone14,6": "iPhone SE", "iPhone14,7": "iPhone 14", "iPhone14,8": "iPhone 14 Plus", "iPhone15,2": "iPhone 14 Pro",
  "iPhone15,3": "iPhone 14 Pro Max", "iPhone15,4": "iPhone 15", "iPhone15,5": "iPhone 15 Plus", "iPhone16,1": "iPhone 15 Pro",
  "iPhone16,2": "iPhone 15 Pro Max", "iPhone17,1": "iPhone 16 Pro", "iPhone17,2": "iPhone 16 Pro Max", "iPhone17,3": "iPhone 16",
  "iPhone17,4": "iPhone 16 Plus", "iPhone17,5": "iPhone 16e", "iPhone18,1": "iPhone 17 Pro", "iPhone18,2": "iPhone 17 Pro Max", "iPhone18,3": "iPhone 17", "iPhone18,4": "iPhone Air",
}
export const modelName = (id: string | null) => (id ? MODELS[id] ?? id : "")

export const fmtCoord = (s: Spot) => `${s.lat.toFixed(5)}, ${s.lon.toFixed(5)}`
