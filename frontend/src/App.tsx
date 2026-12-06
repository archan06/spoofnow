import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { toast } from "sonner"
import { api, ApiError, fmtCoord, useLiveState, type HistoryItem, type LngLat, type Place, type Plan, type Schedule, type Settings, type Spot } from "@/api"
import { copy, errorText } from "@/copy"
import { MapView, type Arrival } from "@/components/MapView"
import { SearchBar, type SearchBarHandle } from "@/components/SearchBar"
import { DeviceStatus, HistoryPanel, LocationPanel, RoutePanel, SavedPanel, SettingsPanel, type Mode } from "@/components/Panels"
import { SegmentedControl } from "@/components/ui/segmented-control"
import { Toaster } from "@/components/ui/sonner"

type Tab = "location" | "route" | "saved" | "history"
const DEFAULT_SPEED: Record<Mode, number> = { walk: 5, cycle: 15, drive: 50 }
const JITTER_M = 3

const showError = (e: unknown) => {
  const err = e instanceof ApiError ? e : new ApiError("unknown", String(e))
  toast.error(errorText(err.code, err.message))
}

function usePrefersDark() {
  const q = useMemo(() => window.matchMedia("(prefers-color-scheme: dark)"), [])
  const [dark, setDark] = useState(q.matches)
  useEffect(() => {
    const f = (e: MediaQueryListEvent) => setDark(e.matches)
    q.addEventListener("change", f)
    return () => q.removeEventListener("change", f)
  }, [q])
  return dark
}

export default function App() {
  const [live, online] = useLiveState()
  const [settings, setSettings] = useState<Settings>({ restore_on_quit: true, units: "kmh", jitter_m: 0, theme: "dark", remote_enabled: false, phone_address: "", auto_ready: true, lid_awake: "off" })
  const [places, setPlaces] = useState<Place[]>([])
  const [history, setHistory] = useState<HistoryItem[]>([])
  const [schedules, setSchedules] = useState<Schedule[]>([])
  const [tab, setTab] = useState<Tab>("location")
  const [showSettings, setShowSettings] = useState(false)
  const [selected, setSelected] = useState<Spot | null>(null)
  const [arrival, setArrival] = useState<Arrival | null>(null)
  const [focus, setFocus] = useState<{ center: LngLat; key: number } | null>(null)
  const [busy, setBusy] = useState(false)
  const search = useRef<SearchBarHandle>(null)

  // route builder
  const [stops, setStops] = useState<Spot[]>([])
  const [mode, setModeRaw] = useState<Mode>("walk")
  const [speed, setSpeed] = useState(DEFAULT_SPEED.walk)
  const [loop, setLoop] = useState(false)
  const [jitter, setJitter] = useState(false)
  const [plan, setPlan] = useState<Plan | null>(null)
  const [planning, setPlanning] = useState(false)
  const [planError, setPlanError] = useState("")
  const setMode = (m: Mode) => { setModeRaw(m); setSpeed(DEFAULT_SPEED[m]) }

  const prefersDark = usePrefersDark()
  const theme = settings.theme === "system" ? (prefersDark ? "dark" : "light") : settings.theme
  useEffect(() => { document.documentElement.classList.toggle("dark", theme === "dark") }, [theme])

  const refresh = useCallback(async () => {
    try {
      const [p, h, s] = await Promise.all([api.places(), api.history(), api.schedules()])
      setPlaces(p); setHistory(h); setSchedules(s)
    } catch { /* the device status already says the service is offline */ }
  }, [])
  useEffect(() => {
    api.settings().then(setSettings).catch(() => {})
    refresh()
  }, [refresh])
  // schedules fire in the backend; keep the list honest
  useEffect(() => { const t = setInterval(refresh, 15000); return () => clearInterval(t) }, [refresh])

  // open the map where the phone already is
  const centred = useRef(false)
  useEffect(() => {
    if (live.location && !centred.current) {
      centred.current = true
      setFocus({ center: [live.location.lon, live.location.lat], key: Date.now() })
    }
  }, [live.location])

  // tell the user when a route ends on its own
  const hadRoute = useRef(false)
  const stoppedByUser = useRef(false)
  useEffect(() => {
    if (hadRoute.current && !live.route && !stoppedByUser.current) toast.success(copy.route.finished)
    hadRoute.current = !!live.route
    if (!live.route) stoppedByUser.current = false
  }, [live.route])

  // plan the route whenever the stops, mode or loop change
  useEffect(() => {
    setPlan(null); setPlanError("")
    if (stops.length < 2) { setPlanning(false); return }
    const pts: LngLat[] = stops.map((s) => [s.lon, s.lat])
    if (loop) pts.push(pts[0])
    setPlanning(true)
    let stale = false
    const t = setTimeout(() => {
      api.plan(pts, mode)
        .then((p) => { if (!stale) setPlan(p) })
        .catch((e: ApiError) => { if (!stale) setPlanError(errorText(e.code)) })
        .finally(() => { if (!stale) setPlanning(false) })
    }, 300)
    return () => { stale = true; clearTimeout(t) }
  }, [stops, mode, loop])

  // ---- actions ----
  const changeLocation = useCallback(async (spot: Spot | null = selected) => {
    if (!spot || busy) return
    setBusy(true)
    const from: LngLat | null = live.location ? [live.location.lon, live.location.lat] : null
    try {
      await api.setLocation({ lat: spot.lat, lon: spot.lon, name: spot.name ?? null })
      setArrival({ from, to: [spot.lon, spot.lat], key: Date.now() })
      setSelected(null)
      toast.success(copy.location.changed)
      refresh()
    } catch (e) { showError(e) } finally { setBusy(false) }
  }, [selected, busy, live.location, refresh])

  const restore = async () => {
    setBusy(true)
    try {
      stoppedByUser.current = true
      await api.restore()
      toast.success(copy.location.restored, { description: copy.location.restoredHint })
    } catch (e) { showError(e) } finally { setBusy(false) }
  }

  const startRoute = useCallback(async () => {
    if (!plan) return
    try {
      await api.startRoute({ coordinates: plan.coordinates, speed_kmh: speed, loop, jitter_m: jitter ? JITTER_M : 0 })
      toast.success(copy.route.started)
    } catch (e) { showError(e) }
  }, [plan, speed, loop, jitter])

  const stopRoute = async () => {
    stoppedByUser.current = true
    try { await api.stopRoute(); toast.success(copy.route.stopped) } catch (e) { showError(e) }
  }

  const savePlace = async (s: Spot) => {
    try { await api.addPlace({ lat: s.lat, lon: s.lon, name: s.name?.split(",")[0] ?? fmtCoord(s) }); toast.success(copy.location.saved); refresh() } catch (e) { showError(e) }
  }

  const schedule = async (at: number, kind: "location" | "route") => {
    try {
      if (kind === "location" && selected) {
        await api.addSchedule({ at, kind, payload: { lat: selected.lat, lon: selected.lon, name: selected.name ?? null }, label: copy.schedule.location(selected.name?.split(",")[0] ?? fmtCoord(selected)) })
      } else if (kind === "route" && plan) {
        await api.addSchedule({ at, kind, payload: { coordinates: plan.coordinates, speed_kmh: speed, loop, jitter_m: jitter ? JITTER_M : 0 }, label: copy.schedule.route(stops.length) })
      }
      toast.success(copy.schedule.added)
      refresh()
    } catch (e) { showError(e) }
  }

  const choose = (s: Spot) => {
    setFocus({ center: [s.lon, s.lat], key: Date.now() })
    if (tab === "route") setStops((st) => [...st, s])
    else { setSelected(s); if (tab !== "location") setTab("location") }
  }

  const pick = (p: LngLat) => {
    if (live.route) return
    const s = { lon: p[0], lat: p[1], name: null }
    if (tab === "route") setStops((st) => [...st, s])
    else { setSelected(s); setTab("location") }
  }

  // ⌘K search, ⌘↵ the primary action of the open tab
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return
      if (e.key.toLowerCase() === "k") { e.preventDefault(); search.current?.focus() }
      if (e.key === "Enter") {
        e.preventDefault()
        if (tab === "route") { if (!live.route) startRoute() } else changeLocation()
      }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [tab, live.route, startRoute, changeLocation])

  const tabs = useMemo(() => [
    { value: "location" as const, label: copy.tabs.location },
    { value: "route" as const, label: copy.tabs.route },
    { value: "saved" as const, label: copy.tabs.saved },
    { value: "history" as const, label: copy.tabs.history },
  ], [])

  return (
    <div className="scanlines relative h-full w-full overflow-hidden bg-deep">

      <div className="pointer-events-none absolute inset-3 z-10 flex w-[min(360px,calc(100%-24px))] flex-col gap-3 max-[760px]:w-auto">
        <div className="pointer-events-auto">
          <SearchBar ref={search} placeholder={tab === "route" ? copy.search.placeholderRoute : copy.search.placeholder} onChoose={choose} />
        </div>

        <aside aria-label={copy.app.name} className="hud pointer-events-auto flex min-h-0 flex-col rounded-sm border border-contour bg-shoal/95 backdrop-blur-sm max-[760px]:mt-auto max-[760px]:mb-6 max-[760px]:max-h-[55%]">
          {showSettings ? (
            <div className="min-h-0 flex-1 overflow-y-auto p-4">
              <SettingsPanel
                settings={settings}
                canWifi={live.device?.connection === "usb"}
                onChange={async (c) => { setSettings((s) => ({ ...s, ...c })); try { setSettings(await api.updateSettings(c)) } catch (e) { showError(e) } }}
                onWifi={async () => { try { await api.wifi(); toast.success(copy.settings.wifiOn) } catch (e) { showError(e) } }}
                onClose={() => setShowSettings(false)}
              />
            </div>
          ) : (
            <>
              <div className="p-3 pb-0">
                <SegmentedControl label={copy.tabs.label} options={tabs} value={tab} onValueChange={setTab} fullWidth />
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto p-4">
                {tab === "location" && (
                  <LocationPanel selected={selected} live={live} busy={busy} onChange={() => changeLocation()} onRestore={restore} onSave={savePlace} onSchedule={(at) => schedule(at, "location")} />
                )}
                {tab === "route" && (
                  <RoutePanel
                    stops={stops} setStops={setStops} mode={mode} setMode={setMode} speed={speed} setSpeed={setSpeed}
                    loop={loop} setLoop={setLoop} jitter={jitter} setJitter={setJitter}
                    plan={plan} planning={planning} planError={planError} units={settings.units} live={live}
                    onStart={startRoute} onStop={stopRoute}
                    onPause={() => api.pauseRoute().catch(showError)} onResume={() => api.resumeRoute().catch(showError)}
                    onSchedule={(at) => schedule(at, "route")}
                  />
                )}
                {tab === "saved" && (
                  <SavedPanel
                    places={places}
                    onGo={(p) => changeLocation(p)}
                    onRename={async (p, name) => { try { await api.renamePlace(p.id, name); refresh() } catch (e) { showError(e) } }}
                    onDelete={async (p) => { try { await api.deletePlace(p.id); toast.success(copy.saved.deleted); refresh() } catch (e) { showError(e) } }}
                  />
                )}
                {tab === "history" && (
                  <HistoryPanel
                    history={history}
                    schedules={schedules}
                    onPick={(h) => { setSelected({ lat: h.lat, lon: h.lon, name: h.name }); setFocus({ center: [h.lon, h.lat], key: Date.now() }); setTab("location") }}
                    onClear={async () => { try { await api.clearHistory(); toast.success(copy.history.cleared); refresh() } catch (e) { showError(e) } }}
                    onCancelSchedule={async (s) => { try { await api.deleteSchedule(s.id); refresh() } catch (e) { showError(e) } }}
                  />
                )}
              </div>
            </>
          )}
          <DeviceStatus live={live} online={online} onConnect={() => api.connect().catch(showError)} onSettings={() => setShowSettings((v) => !v)} />
        </aside>
      </div>
      {/* after the sidebar in the DOM so Tab reaches search and panels first */}
      <MapView
        theme={theme}
        selected={tab === "location" ? selected : null}
        simulated={live.location}
        arrival={arrival}
        routeLine={live.route?.coordinates ?? (tab === "route" ? plan?.coordinates ?? null : null)}
        routePlaying={!!live.route}
        stops={tab === "route" || live.route ? stops : []}
        focus={focus}
        onPick={pick}
      />
      <Toaster />
    </div>
  )
}
