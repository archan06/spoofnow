import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { toast } from "sonner"
import { api, ApiError, fmtCoord, useLiveState, type HistoryItem, type LngLat, type Place, type Plan, type Schedule, type Settings, type Spot } from "@/api"
import { copy, errorText } from "@/copy"
import { MapView, type Arrival, type MapHandle } from "@/components/MapView"
import { SearchBar, type SearchBarHandle } from "@/components/SearchBar"
import { LocateFixed, Minus, Plus, Settings as Gear } from "lucide-react"
import { ActionPill, DevicePill, HistoryPanel, LocationPanel, PlaybackBar, RoutePanel, SavedPanel, SchedulePicker, SettingsPanel, type EndAction, type Mode } from "@/components/Panels"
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
  const map = useRef<MapHandle>(null)

  // route builder
  const [stops, setStops] = useState<Spot[]>([])
  const [mode, setModeRaw] = useState<Mode>("walk")
  const [speed, setSpeed] = useState(DEFAULT_SPEED.walk)
  const [loop, setLoop] = useState(false)
  const [jitter, setJitter] = useState(false)
  const [endAction, setEndAction] = useState<EndAction>("stay")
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
    if (hadRoute.current && !live.route && !stoppedByUser.current) {
      // shortcut: "At the end: Reset" runs here, so it only applies while the app is open (not to scheduled routes after a quit)
      if (endAction === "reset") api.restore().then(() => toast.success(copy.route.finished, { description: copy.location.restored })).catch(showError)
      else toast.success(copy.route.finished)
    }
    hadRoute.current = !!live.route
    if (!live.route) stoppedByUser.current = false
  }, [live.route, endAction])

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
        .then((p) => { if (!stale) { setPlan(p); if (mode === "drive") setSpeed(p.speed_kmh) } })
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

  const routeBody = useCallback((p: Plan) => ({
    coordinates: p.coordinates, speed_kmh: speed, loop, jitter_m: jitter ? JITTER_M : 0, mode, road_kmh: p.road_kmh,
  }), [speed, loop, jitter, mode])

  const startRoute = useCallback(async () => {
    if (!plan) return
    try {
      await api.startRoute(routeBody(plan))
      toast.success(copy.route.started)
    } catch (e) { showError(e) }
  }, [plan, routeBody])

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
        await api.addSchedule({ at, kind, payload: routeBody(plan), label: copy.schedule.route(stops.length) })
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


  const isRoute = tab === "route"
  const panelTitle = showSettings ? copy.settings.title : isRoute ? copy.route.title : tab === "saved" ? copy.tabs.saved : tab === "history" ? copy.tabs.history : copy.location.title
  const pill = "h-9 cursor-pointer rounded-full px-4 text-body text-ink-muted hover:text-ink"
  const pillOn = "h-9 cursor-pointer rounded-full border border-contour bg-ink/5 px-4 text-body text-ink hover:bg-ink/10"

  return (
    <div className="relative h-full w-full overflow-hidden bg-deep">
      <MapView
        ref={map}
        theme={theme}
        selected={tab === "location" ? selected : null}
        simulated={live.location}
        arrival={arrival}
        routeLine={live.route?.coordinates ?? (isRoute ? plan?.coordinates ?? null : null)}
        routePlaying={!!live.route}
        stops={isRoute || live.route ? stops : []}
        focus={focus}
        onPick={pick}
      />

      {/* top bar: device, search, mode */}
      <div className="pointer-events-none absolute inset-x-4 top-4 z-10 flex items-start gap-3 max-[760px]:inset-x-3 max-[760px]:flex-wrap">
        <div className="pointer-events-auto"><DevicePill live={live} online={online} onConnect={() => api.connect().catch(showError)} /></div>
        <div className="pointer-events-auto mx-auto w-full max-w-[600px] min-w-0 max-[760px]:order-last max-[760px]:max-w-none max-[760px]:basis-full">
          <SearchBar ref={search} placeholder={isRoute ? copy.search.placeholderRoute : copy.search.placeholder} onChoose={choose} />
        </div>
        <div className="glass pointer-events-auto ml-auto rounded-full">
          <SegmentedControl label={copy.tabs.label} value={isRoute ? "route" : "static"} className="h-12 border-0 bg-transparent p-1.5 [&_button]:h-9 [&_button]:px-5 [&_button]:text-body"
            onValueChange={(v) => { setShowSettings(false); setTab(v === "route" ? "route" : "location") }}
            options={[{ value: "static", label: copy.tabs.static }, { value: "route", label: copy.tabs.route }]} />
        </div>
      </div>

      {/* right panel */}
      <aside aria-label={panelTitle}
        className="glass absolute top-[84px] right-4 z-10 flex max-h-[calc(100%-180px)] w-[380px] flex-col overflow-hidden rounded-3xl max-[760px]:inset-x-3 max-[760px]:top-auto max-[760px]:bottom-[92px] max-[760px]:max-h-[45%] max-[760px]:w-auto">
        <header className="flex items-center gap-1 border-b border-contour py-3 pr-3 pl-5">
          <h2 className="mr-auto text-title font-semibold text-ink">{panelTitle}</h2>
          {showSettings ? (
            <button type="button" className={pillOn} onClick={() => setShowSettings(false)}>{copy.settings.close}</button>
          ) : isRoute ? (
            <>
              {stops.length > 0 && !live.route && <button type="button" className={pill} onClick={() => setStops([])}>{copy.route.clear}</button>}
              <button type="button" className={pillOn} disabled={!plan && !live.route} onClick={() => map.current?.fit(live.route?.coordinates ?? plan?.coordinates ?? [])}>{copy.route.preview}</button>
            </>
          ) : tab === "location" ? (
            <>
              <button type="button" className={pill} onClick={() => setTab("saved")}>{copy.tabs.saved}</button>
              <button type="button" className={pill} onClick={() => setTab("history")}>{copy.tabs.history}</button>
            </>
          ) : (
            <button type="button" className={pillOn} onClick={() => setTab("location")}>{copy.tabs.back}</button>
          )}
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto pt-3">
          {showSettings ? (
            <SettingsPanel
              settings={settings}
              canWifi={live.device?.connection === "usb"}
              onChange={async (c) => { setSettings((s) => ({ ...s, ...c })); try { setSettings(await api.updateSettings(c)) } catch (e) { showError(e) } }}
              onWifi={async () => { try { await api.wifi(); toast.success(copy.settings.wifiOn) } catch (e) { showError(e) } }}
            />
          ) : isRoute ? (
            <RoutePanel
              stops={stops} setStops={setStops} mode={mode} setMode={setMode} speed={speed} setSpeed={setSpeed}
              loop={loop} setLoop={setLoop} jitter={jitter} setJitter={setJitter} endAction={endAction} setEndAction={setEndAction}
              plan={plan} planning={planning} planError={planError} units={settings.units} live={live}
              onAddStop={() => search.current?.focus()}
            />
          ) : tab === "location" ? (
            <LocationPanel selected={selected} live={live} busy={busy} onRestore={restore} onSave={savePlace} />
          ) : (
            <div className="px-5 pb-4">
              {tab === "saved" ? (
                <SavedPanel
                  places={places}
                  onGo={(p) => changeLocation(p)}
                  onRename={async (p, name) => { try { await api.renamePlace(p.id, name); refresh() } catch (e) { showError(e) } }}
                  onDelete={async (p) => { try { await api.deletePlace(p.id); toast.success(copy.saved.deleted); refresh() } catch (e) { showError(e) } }}
                />
              ) : (
                <HistoryPanel
                  history={history}
                  schedules={schedules}
                  onPick={(h) => { setSelected({ lat: h.lat, lon: h.lon, name: h.name }); setFocus({ center: [h.lon, h.lat], key: Date.now() }); setTab("location") }}
                  onClear={async () => { try { await api.clearHistory(); toast.success(copy.history.cleared); refresh() } catch (e) { showError(e) } }}
                  onCancelSchedule={async (s) => { try { await api.deleteSchedule(s.id); refresh() } catch (e) { showError(e) } }}
                />
              )}
            </div>
          )}
        </div>
      </aside>

      {/* left: map controls, settings */}
      <div className="glass absolute top-1/2 left-4 z-10 flex -translate-y-1/2 flex-col gap-1 rounded-full p-1 max-[760px]:hidden">
        <button type="button" className="map-btn" onClick={() => map.current?.zoomIn()} aria-label={copy.map.zoomIn}><Plus className="size-5" aria-hidden /></button>
        <button type="button" className="map-btn" onClick={() => map.current?.zoomOut()} aria-label={copy.map.zoomOut}><Minus className="size-5" aria-hidden /></button>
        <button type="button" className="map-btn disabled:cursor-default disabled:opacity-40" disabled={!live.location} aria-label={copy.map.locate}
          onClick={() => live.location && setFocus({ center: [live.location.lon, live.location.lat], key: Date.now() })}><LocateFixed className="size-5" aria-hidden /></button>
      </div>
      <button type="button" className="glass map-btn absolute bottom-12 left-4 z-10 size-12 max-[760px]:bottom-[34px]" aria-label={copy.device.settings} aria-pressed={showSettings}
        onClick={() => setShowSettings((v) => !v)}><Gear className="size-5" aria-hidden /></button>

      {/* bottom centre: the one main action */}
      <div className="absolute bottom-5 left-1/2 z-10 -translate-x-1/2">
        {live.route ? (
          <PlaybackBar r={live.route} units={settings.units} onStop={stopRoute}
            onPause={() => api.pauseRoute().catch(showError)} onResume={() => api.resumeRoute().catch(showError)} />
        ) : isRoute ? (
          <ActionPill label={copy.route.start} disabled={!plan || planning} onClick={startRoute}
            menu={(close) => <SchedulePicker onSchedule={(at) => schedule(at, "route")} onClose={close} />} />
        ) : selected && tab === "location" ? (
          <ActionPill label={busy ? copy.location.working : copy.location.change} disabled={busy} onClick={() => changeLocation()}
            menu={(close) => <SchedulePicker onSchedule={(at) => schedule(at, "location")} onClose={close} />} />
        ) : null}
      </div>
      <Toaster />
    </div>
  )
}
