import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { toast } from "sonner"
import { api, ApiError, fmtCoord, searchNear, useLiveState, type HistoryItem, type LngLat, type Place, type Plan, type Schedule, type Settings, type Spot } from "@/api"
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
  const [settings, setSettings] = useState<Settings>({ restore_on_quit: true, units: "kmh", jitter_m: 0, theme: "dark", remote_enabled: false, phone_address: "", auto_ready: true, lid_awake: "off", default_udid: null })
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
  const [realistic, setRealistic] = useState(true)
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

  // tell the user when a route ends on its own ("At the end: Reset" itself runs in the backend, so it also
  // applies to scheduled routes and with the app's window closed)
  const seenEnd = useRef<number | null>(null)
  const hadRoute = useRef(false)
  useEffect(() => {
    const end = live.route_end
    if (end && end.at !== seenEnd.current) {
      if (seenEnd.current !== null || hadRoute.current) {
        if (end.reason === "finished") toast.success(copy.route.finished, end.reset ? { description: copy.location.restored } : undefined)
      }
      seenEnd.current = end.at
    } else if (hadRoute.current && !live.route && !end && online) {
      toast(copy.route.lost) // the background service restarted mid-route
    }
    hadRoute.current = !!live.route
  }, [live.route, live.route_end, online])

  // the playing route's line, fetched once per route (the live state only carries its id)
  const [fetchedLine, setFetchedLine] = useState<{ id: string; coordinates: LngLat[] } | null>(null)
  const lineId = live.route?.line_id
  const playingLine = fetchedLine && fetchedLine.id === lineId ? fetchedLine.coordinates : null
  useEffect(() => {
    if (!lineId) return
    let stale = false
    api.routeLine().then((l) => { if (!stale && l) setFetchedLine(l) }).catch(() => {})
    return () => { stale = true }
  }, [lineId])

  useEffect(() => searchNear(() => map.current?.center() ?? null), [])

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
      await api.restore()
      toast.success(copy.location.restored, { description: copy.location.restoredHint })
    } catch (e) { showError(e) } finally { setBusy(false) }
  }

  const routeBody = useCallback((p: Plan) => ({
    coordinates: p.coordinates, speed_kmh: realistic ? p.speed_kmh : speed, loop, jitter_m: jitter ? JITTER_M : 0, mode,
    road_kmh: realistic ? p.road_kmh : null, lights: p.lights, end_action: endAction,
  }), [speed, loop, jitter, mode, realistic, endAction])

  const startRoute = useCallback(async () => {
    if (!plan) return
    try {
      await api.startRoute(routeBody(plan))
      toast.success(copy.route.started)
    } catch (e) { showError(e) }
  }, [plan, routeBody])

  const stopRoute = async () => {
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

  // the backend plans at most 25 stops; Round trip adds the first one again at the end
  const maxStops = loop ? 24 : 25
  const addStop = (s: Spot) => {
    if (stops.length >= maxStops) { toast.error(copy.route.tooMany(maxStops)); return }
    setStops((st) => [...st, s])
  }

  const choose = (s: Spot) => {
    setFocus({ center: [s.lon, s.lat], key: Date.now() })
    if (tab === "route") addStop(s)
    else { setSelected(s); if (tab !== "location") setTab("location") }
  }

  const pick = (p: LngLat) => {
    if (live.route) return
    const s = { lon: p[0], lat: p[1], name: null }
    if (tab === "route") addStop(s)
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
  const pill = "h-8 cursor-pointer rounded-full px-3 text-label text-ink-muted hover:text-ink"
  const pillOn = "h-8 cursor-pointer rounded-full bg-ink/8 px-3.5 text-label font-medium text-ink hover:bg-ink/12 disabled:opacity-50"

  return (
    <div className="relative h-full w-full overflow-hidden bg-deep">
      <MapView
        ref={map}
        theme={theme}
        selected={tab === "location" ? selected : null}
        simulated={live.location}
        arrival={arrival}
        routeLine={live.route ? playingLine : isRoute ? plan?.coordinates ?? null : null}
        routePlaying={!!live.route}
        stops={isRoute || live.route ? stops : []}
        focus={focus}
        onPick={pick}
      />

      {/* top: one command bar in the middle (device · search · mode) */}
      <div className="glass absolute top-[calc(env(safe-area-inset-top,0px)+16px)] left-1/2 z-10 flex w-[min(720px,calc(100%-32px))] -translate-x-1/2 items-center rounded-full max-[760px]:top-[calc(env(safe-area-inset-top,0px)+8px)] max-[760px]:w-[calc(100%-24px)] max-[760px]:flex-wrap max-[760px]:rounded-[22px]">
        <DevicePill live={live} online={online} onConnect={() => api.connect().catch(showError)} onUse={(udid) => api.useDevice(udid).catch(showError)} onDisconnect={() => api.disconnect().catch(showError)} />
        <span className="h-5 w-px bg-contour" aria-hidden />
        <div className="min-w-0 flex-1">
          <SearchBar ref={search} placeholder={isRoute ? copy.search.placeholderRoute : copy.search.placeholder} onChoose={choose} />
        </div>
        <SegmentedControl label={copy.tabs.label} value={isRoute ? "route" : "static"} className="mr-1 border-0 bg-ink/5 p-0.5 [&_button]:h-8 [&_button]:px-3.5 max-[760px]:mx-1 max-[760px]:mb-1 max-[760px]:flex max-[760px]:w-full max-[760px]:[&_button]:h-9 max-[760px]:[&_button]:flex-1"
          onValueChange={(v) => { setShowSettings(false); setTab(v === "route" ? "route" : "location") }}
          options={[{ value: "static", label: copy.tabs.static }, { value: "route", label: copy.tabs.route }]} />
      </div>

      {/* right panel */}
      <aside aria-label={panelTitle}
        className="glass absolute top-[76px] right-6 z-10 flex max-h-[calc(100%-160px)] w-[330px] flex-col overflow-hidden rounded-[22px] max-[760px]:inset-x-3 max-[760px]:top-auto max-[760px]:bottom-[calc(env(safe-area-inset-bottom,0px)+96px)] max-[760px]:max-h-[45%] max-[760px]:rounded-[20px] max-[760px]:w-auto">
        <header className="flex items-center gap-1 border-b border-contour py-2.5 pr-2.5 pl-4">
          <h2 className="mr-auto text-title font-semibold tracking-tight text-ink">{panelTitle}</h2>
          {showSettings ? (
            <button type="button" className={pillOn} onClick={() => setShowSettings(false)}>{copy.settings.close}</button>
          ) : isRoute ? (
            <>
              {stops.length > 0 && !live.route && <button type="button" className={pill} onClick={() => setStops([])}>{copy.route.clear}</button>}
              <button type="button" className={pillOn} disabled={!plan && !live.route} onClick={() => map.current?.fit((live.route ? playingLine : plan?.coordinates) ?? [])}>{copy.route.preview}</button>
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
        <div className="min-h-0 flex-1 overflow-y-auto pt-2.5">
          {showSettings ? (
            <SettingsPanel
              settings={settings}
              canWifi={live.device?.connection === "usb"}
              known={live.known} current={live.device?.udid}
              onForget={(udid) => api.forgetDevice(udid).catch(showError)}
              onChange={async (c) => { setSettings((s) => ({ ...s, ...c })); try { setSettings(await api.updateSettings(c)) } catch (e) { showError(e) } }}
              onWifi={async () => { try { await api.wifi(); toast.success(copy.settings.wifiOn) } catch (e) { showError(e) } }}
            />
          ) : isRoute ? (
            <RoutePanel
              stops={stops} setStops={setStops} mode={mode} setMode={setMode} speed={speed} setSpeed={setSpeed}
              loop={loop} setLoop={setLoop} realistic={realistic} setRealistic={setRealistic} jitter={jitter} setJitter={setJitter} endAction={endAction} setEndAction={setEndAction}
              plan={plan} planning={planning} planError={planError} units={settings.units} live={live}
              onAddStop={() => search.current?.focus()}
              places={places} onAddPlace={choose}
            />
          ) : tab === "location" ? (
            <LocationPanel selected={selected} live={live} busy={busy} onRestore={restore} onSave={savePlace} />
          ) : (
            <div className="px-4 pb-3">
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

      {/* bottom: one dock in the middle (settings · locate · zoom | the main action or playback) */}
      <div className="glass absolute bottom-[calc(env(safe-area-inset-bottom,0px)+20px)] left-1/2 z-10 flex -translate-x-1/2 items-center gap-0.5 rounded-full p-1 max-[760px]:bottom-[calc(env(safe-area-inset-bottom,0px)+34px)]">
        <button type="button" className="map-btn" aria-label={copy.device.settings} aria-pressed={showSettings} onClick={() => setShowSettings((v) => !v)}><Gear className="size-4" aria-hidden /></button>
        <button type="button" className="map-btn" disabled={!live.location} aria-label={copy.map.locate}
          onClick={() => live.location && setFocus({ center: [live.location.lon, live.location.lat], key: Date.now() })}><LocateFixed className="size-4" aria-hidden /></button>
        <button type="button" className="map-btn max-[760px]:hidden" onClick={() => map.current?.zoomOut()} aria-label={copy.map.zoomOut}><Minus className="size-4" aria-hidden /></button>
        <button type="button" className="map-btn max-[760px]:hidden" onClick={() => map.current?.zoomIn()} aria-label={copy.map.zoomIn}><Plus className="size-4" aria-hidden /></button>
        {(live.route || isRoute || (selected && tab === "location")) && <span className="mx-1.5 h-5 w-px bg-contour" aria-hidden />}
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
