import { useEffect, useId, useRef, useState, type ReactNode } from "react"
import { createPortal } from "react-dom"
import QRCode from "qrcode"
import { Bike, Car, Check, ChevronDown, Clock, Copy, Footprints, Info, Pause, Pencil, Play, Plus, Square, Trash2, X } from "lucide-react"
import { toast } from "sonner"
import { api, ApiError, fmtCoord, modelName, type HistoryItem, type LiveState, type Place, type Plan, type RemoteLinks, type RouteState, type Schedule, type Settings, type Spot, type TailscaleDevice } from "@/api"
import { copy, errorText } from "@/copy"
import { stopKind, stopLabel } from "@/components/MapView"
import { Button } from "@/components/ui/button"
import { Loader } from "@/components/ui/loader"
import { Slider } from "@/components/ui/slider"
import { SegmentedControl } from "@/components/ui/segmented-control"
import { cn } from "@/lib/utils"

export type Mode = "walk" | "cycle" | "drive"
export type EndAction = "stay" | "reset"

// ---- formatting ----
const KM_PER_MI = 1.609344
export const fmtSpeed = (kmh: number, units: Settings["units"]) => (units === "mph" ? `${Math.round(kmh / KM_PER_MI)} ${copy.settings.mph}` : `${Math.round(kmh)} ${copy.settings.kmh}`)
export const fmtDist = (m: number, units: Settings["units"]) => {
  const v = units === "mph" ? m / 1609.344 : m / 1000
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${units === "mph" ? "mi" : "km"}`
}
export const fmtTime = (s: number) => {
  const min = Math.max(1, Math.round(s / 60))
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${min % 60} min`
}
const fmtWhen = (t: number) => new Date(t * 1000).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })
const placeTitle = (s: Spot) => s.name?.split(",")[0] ?? fmtCoord(s)
const placeSub = (s: Spot) => (s.name ? s.name.split(",").slice(1).join(",").trim() : "")

function Empty({ children }: { children: ReactNode }) {
  return <p className="py-4 text-body text-ink-muted">{children}</p>
}

/** ⓘ with its explanation as a tooltip and as the accessible name. */
/** ⓘ that shows its text on hover or click. The app's web view doesn't show `title` tooltips, and the panel clips
 * overflow (and its blur makes `fixed` relative to it), so the bubble goes to <body> via a portal. */
function Hint({ text }: { text: string }) {
  const [at, setAt] = useState<{ left: number; top: number } | null>(null)
  const show = (el: HTMLElement) => {
    const r = el.getBoundingClientRect()
    setAt({ left: Math.min(Math.max(r.left + r.width / 2 - 120, 8), window.innerWidth - 248), top: r.bottom + 6 })
  }
  return (
    <>
      <button type="button" aria-label={text} aria-expanded={!!at} className="cursor-help text-ink-muted hover:text-ink"
        onClick={(e) => { e.preventDefault(); if (at) setAt(null); else show(e.currentTarget) }}
        onMouseEnter={(e) => show(e.currentTarget)} onMouseLeave={() => setAt(null)} onBlur={() => setAt(null)}>
        <Info className="size-4" aria-hidden />
      </button>
      {at && createPortal(
        <div role="tooltip" style={at} className="glass pointer-events-none fixed z-50 w-60 rounded-xl px-3 py-2 text-label text-ink">{text}</div>,
        document.body)}
    </>
  )
}

/** A label row with a switch on the right; the whole row toggles it. */
function Toggle({ checked, onChange, children, hint }: { checked: boolean; onChange: (v: boolean) => void; children: ReactNode; hint?: string }) {
  const id = useId()  // htmlFor: without it the row's click goes to its first button (the ⓘ), not the switch
  return (
    <label htmlFor={id} className="flex cursor-pointer items-center gap-2 py-1 text-body">
      <span className={hint ? "text-ink-muted" : "text-ink"}>{children}</span>
      {hint && <Hint text={hint} />}
      <span className="relative ml-auto inline-flex shrink-0">
        <input id={id} type="checkbox" role="switch" checked={checked} onChange={(e) => onChange(e.target.checked)} className="peer sr-only" />
        <span className="h-6 w-10 rounded-full bg-ink/20 transition-colors peer-checked:bg-overprint peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-overprint" />
        <span className="absolute top-1 left-1 size-4 rounded-full bg-white shadow transition-transform peer-checked:translate-x-4 motion-reduce:transition-none" />
      </span>
    </label>
  )
}

// ---- Location ----
export function LocationPanel(p: {
  selected: Spot | null
  live: LiveState
  busy: boolean
  onRestore: () => void
  onSave: (s: Spot) => void
}) {
  const [copied, setCopied] = useState(false)
  const shown = p.selected ?? p.live.location
  const isLive = !p.selected && !!p.live.location
  const copyCoords = () => {
    if (!shown) return
    navigator.clipboard.writeText(`${shown.lat.toFixed(6)}, ${shown.lon.toFixed(6)}`)
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }
  if (!shown) return <div className="px-4 pb-3"><Empty>{copy.location.empty}</Empty></div>
  return (
    <div className="flex flex-col gap-3 px-4 pt-1 pb-4">
      <div>
        <p className={cn("text-label", isLive ? "text-overprint" : "text-ink-muted")}>{isLive ? copy.location.current : copy.location.selected}</p>
        {shown.name && <h3 className="mt-1 text-title font-medium text-ink">{placeTitle(shown)}</h3>}
        {placeSub(shown) && <p className="truncate text-label text-ink-muted">{placeSub(shown)}</p>}
        <p className="mt-2 text-body text-ink tabular">{shown.lat.toFixed(5)}, {shown.lon.toFixed(5)}</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" size="lg" className="rounded-full px-4" onClick={() => p.onSave(shown)}>{copy.location.save}</Button>
        <Button variant="ghost" size="lg" className="rounded-full px-4" onClick={copyCoords} aria-label={copy.location.copy}>
          {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
          {copied ? copy.location.copied : copy.location.copy}
        </Button>
      </div>
      {p.live.location && (
        <Button variant="ghost" size="lg" className="justify-start rounded-full px-4 text-ink-muted" onClick={p.onRestore} disabled={p.busy}>{copy.location.restore}</Button>
      )}
    </div>
  )
}

// ---- Schedule (lives in the bottom button's ▾ menu) ----
export function SchedulePicker({ onSchedule, onClose }: { onSchedule: (at: number) => void; onClose: () => void }) {
  const [value, setValue] = useState("")
  const [error, setError] = useState("")
  const submit = () => {
    const at = new Date(value).getTime() / 1000
    if (!value || at <= Date.now() / 1000) return setError(copy.schedule.pastTime)
    onSchedule(at)
    onClose()
  }
  return (
    <div className="flex flex-col gap-2">
      <label className="text-label text-ink-muted" htmlFor="sn-when">{copy.schedule.open}</label>
      <div className="flex gap-2">
        <input id="sn-when" type="datetime-local" value={value} onChange={(e) => setValue(e.target.value)} aria-invalid={!!error} autoFocus
          className="h-9 min-w-0 flex-1 rounded-md border border-contour bg-deep/60 px-2 text-label text-ink dark:[color-scheme:dark]" />
        <Button variant="outline" size="lg" className="rounded-full" onClick={submit}>{copy.schedule.confirm}</Button>
        <Button variant="ghost" size="icon-lg" className="rounded-full" onClick={onClose} aria-label={copy.saved.cancel}><X aria-hidden /></Button>
      </div>
      {error && <p className="text-small text-error">{error}</p>}
    </div>
  )
}

// ---- Route ----
export function RoutePanel(p: {
  stops: Spot[]
  setStops: (s: Spot[]) => void
  mode: Mode
  setMode: (m: Mode) => void
  speed: number
  setSpeed: (k: number) => void
  loop: boolean
  setLoop: (v: boolean) => void
  realistic: boolean
  setRealistic: (v: boolean) => void
  jitter: boolean
  setJitter: (v: boolean) => void
  endAction: EndAction
  setEndAction: (v: EndAction) => void
  plan: Plan | null
  planning: boolean
  planError: string
  units: Settings["units"]
  live: LiveState
  onAddStop: () => void
  places: Place[]
  onAddPlace: (s: Spot) => void
}) {
  const r = p.live.route
  const n = p.stops.length
  const modes = [
    { value: "walk" as const, label: copy.route.walk, icon: Footprints, iconOnly: true },
    { value: "cycle" as const, label: copy.route.cycle, icon: Bike, iconOnly: true },
    { value: "drive" as const, label: copy.route.drive, icon: Car, iconOnly: true },
  ]
  // the plan's time is a simulated trip at its own speed; scale it to the slider
  const tripS = !p.plan ? 0 : p.realistic ? p.plan.duration_s : p.plan.fixed_s * (p.plan.speed_kmh / p.speed)
  const trip = p.planning ? copy.route.planning : p.plan
    ? copy.route.tripValue(fmtTime(tripS), fmtDist(p.plan.distance_m, p.units)) + (p.plan.lights ? "" : ` · ${copy.route.noLights}`) : "–"
  return (
    <div className="flex flex-col">
      <ol className="flex flex-col px-4 pb-2">
        {p.stops.map((s, i) => (
          <li key={i} className="group relative flex items-center gap-3 py-1.5">
            {i < n - 1 && <span className="trip-ramp-v absolute top-[32px] -bottom-[10px] left-[10px] w-0.5 rounded-full opacity-60" aria-hidden />}
            <span className="sn-stop shrink-0" data-kind={stopKind(i, n)} aria-hidden>{stopLabel(i, n)}</span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-body font-medium text-ink">{placeTitle(s)}</span>
              <span className="block text-label text-ink-muted">{copy.route.stopRole(i, n)}</span>
            </span>
            {!r && (
              <Button variant="ghost" size="icon-sm" className="rounded-full opacity-0 group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100"
                onClick={() => p.setStops(p.stops.filter((_, j) => j !== i))} aria-label={copy.route.removeStop(placeTitle(s))}>
                <X aria-hidden />
              </Button>
            )}
          </li>
        ))}
        <li>
          <button type="button" disabled={!!r} onClick={p.onAddStop}
            className="flex w-full cursor-pointer items-center gap-3 py-1.5 text-left text-body text-ink-muted hover:text-ink disabled:cursor-default disabled:opacity-50">
            <span className="grid size-[22px] place-items-center rounded-full border border-dashed border-ink-muted"><Plus className="size-3.5" aria-hidden /></span>
            {n === 0 ? copy.route.addFirst : copy.route.addStop}
          </button>
        </li>
      </ol>
      {!r && p.places.length > 0 && (
        <div className="px-4 pb-3">
          <p className="mb-1.5 text-label text-ink-muted">{n === 0 ? copy.route.startFromSaved : copy.route.addFromSaved}</p>
          <div className="flex max-h-[104px] flex-wrap gap-1.5 overflow-y-auto overscroll-contain">
            {p.places.map((pl) => (
              <button key={pl.id} type="button" onClick={() => p.onAddPlace({ lat: pl.lat, lon: pl.lon, name: pl.name })}
                aria-label={copy.route.addSaved(pl.name)}
                className="h-8 max-w-[180px] shrink-0 cursor-pointer truncate rounded-full border border-contour px-3 text-label [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:px-4 text-ink transition-[background-color,transform] duration-100 ease-out hover:bg-ink/8 active:scale-[.97] active:bg-ink/12">
                {pl.name}
              </button>
            ))}
          </div>
        </div>
      )}
      {n < 2 && <p className="px-4 pb-3 text-label text-ink-muted">{copy.route.empty}</p>}

      <fieldset disabled={!!r} className="flex flex-col gap-3.5 border-t border-contour px-4 py-4 disabled:opacity-60">
        <div>
          <div className="mb-3 flex items-center gap-2">
            <span id="sn-speed" className="text-body text-ink-muted">{copy.route.speed}</span>
            <SegmentedControl label={copy.route.mode} options={modes} value={p.mode} onValueChange={p.setMode} className="p-0.5" />
            <Hint text={copy.route.speedHint} />
            <output className="ml-auto text-body font-medium text-ink tabular" htmlFor="sn-speed">{p.realistic ? copy.route.speedLimits : fmtSpeed(p.speed, p.units)}</output>
          </div>
          <Slider disabled={p.realistic} aria-labelledby="sn-speed" min={1} max={p.mode === "walk" ? 20 : p.mode === "cycle" ? 50 : 160} step={1} value={[p.speed]} onValueChange={(v) => p.setSpeed(Array.isArray(v) ? v[0] : v)} />
        </div>
        <Toggle checked={p.realistic} onChange={p.setRealistic} hint={copy.route.realisticHint}>{copy.route.realistic}</Toggle>
        <Toggle checked={p.loop} onChange={p.setLoop} hint={copy.route.roundTripHint}>{copy.route.roundTrip}</Toggle>
        <Toggle checked={p.jitter} onChange={p.setJitter} hint={copy.route.driftHint}>{copy.route.drift}</Toggle>
        <div className="flex items-center gap-2">
          <span className="text-body text-ink-muted">{copy.route.atEnd}</span>
          <Hint text={copy.route.atEndHint} />
          <SegmentedControl label={copy.route.atEnd} className="ml-auto" value={p.endAction} onValueChange={p.setEndAction}
            options={[{ value: "stay", label: copy.route.stay }, { value: "reset", label: copy.route.reset }]} />
        </div>
        <div className="flex items-center justify-between gap-3 text-body">
          <span className="text-ink-muted">{copy.route.trip}</span>
          <span className={cn("font-medium tabular", p.planError ? "text-error" : "text-ink")}>{p.planError || trip}</span>
        </div>
      </fieldset>
    </div>
  )
}

// ---- The dock's main action: a solid mint pill, with a ▾ menu for scheduling ----
export function ActionPill({ label, disabled, onClick, menu }: { label: string; disabled?: boolean; onClick: () => void; menu: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false)
  const tone = disabled ? "bg-ink/10 text-ink-muted" : "bg-overprint text-on-overprint"
  return (
    <div className="relative">
      {open && <div className="glass absolute bottom-[58px] left-1/2 w-[min(340px,calc(100vw-32px))] -translate-x-1/2 rounded-2xl p-4">{menu(() => setOpen(false))}</div>}
      <div className={cn("flex h-[38px] items-center rounded-full", tone)}>
        <button type="button" disabled={disabled} onClick={onClick}
          className="h-full cursor-pointer rounded-l-full pr-3 pl-5 text-body font-semibold whitespace-nowrap hover:brightness-110 disabled:cursor-default">
          {label}
        </button>
        <span className="h-4 w-px bg-current opacity-25" aria-hidden />
        <button type="button" disabled={disabled} onClick={() => setOpen((o) => !o)} aria-label={copy.route.more} aria-expanded={open}
          className="h-full cursor-pointer rounded-r-full pr-3.5 pl-2 hover:brightness-110 disabled:cursor-default">
          <ChevronDown className={cn("size-4 transition-transform", open && "rotate-180")} aria-hidden />
        </button>
      </div>
    </div>
  )
}

/** In the dock while a route plays: pause/resume, live speed (or "Stopped"), progress, time left, stop. */
export function PlaybackBar({ r, units, onPause, onResume, onStop }: { r: RouteState; units: Settings["units"]; onPause: () => void; onResume: () => void; onStop: () => void }) {
  const frac = r.index / Math.max(1, r.total - 1)
  const playing = r.state === "playing"
  return (
    <div className="flex h-[38px] w-[min(380px,calc(100vw-200px))] items-center gap-3">
      <button type="button" className="grid size-[38px] shrink-0 cursor-pointer place-items-center rounded-full bg-overprint text-on-overprint hover:brightness-110"
        onClick={playing ? onPause : onResume} aria-label={playing ? copy.route.pause : copy.route.resume}>
        {playing ? <Pause className="size-4" aria-hidden /> : <Play className="size-4" aria-hidden />}
      </button>
      <p className={cn("w-[72px] shrink-0 text-body font-semibold tabular", r.stopped ? "text-warn" : "text-ink")} role="status" aria-live="polite">
        {r.stopped ? copy.route.stoppedNow : fmtSpeed(r.now_kmh, units)}
      </p>
      <div className="min-w-0 flex-1">
        <div className="h-1 overflow-hidden rounded-full bg-ink/15" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(frac * 100)}>
          <div className="trip-ramp h-full rounded-full transition-[width] duration-1000 ease-linear motion-reduce:transition-none" style={{ width: `${frac * 100}%` }} />
        </div>
        <p className="mt-0.5 text-small text-ink-muted tabular">{copy.route.left(fmtTime(Math.max(0, r.total - 1 - r.index)))}</p>
      </div>
      <button type="button" className="map-btn shrink-0" onClick={onStop} aria-label={copy.route.stop}><Square className="size-4" aria-hidden /></button>
    </div>
  )
}

// ---- Saved ----
export function SavedPanel({ places, onGo, onRename, onDelete }: { places: Place[]; onGo: (p: Place) => void; onRename: (p: Place, name: string) => void; onDelete: (p: Place) => void }) {
  const [editing, setEditing] = useState<number | null>(null)
  const [draft, setDraft] = useState("")
  if (!places.length) return <Empty>{copy.saved.empty}</Empty>
  return (
    <ul className="divide-y divide-contour">
      {places.map((pl) => (
        <li key={pl.id} className="flex items-center gap-1 py-1.5">
          {editing === pl.id ? (
            <form className="flex flex-1 gap-1.5" onSubmit={(e) => { e.preventDefault(); if (draft.trim()) onRename(pl, draft.trim()); setEditing(null) }}>
              <input autoFocus value={draft} maxLength={120} onChange={(e) => setDraft(e.target.value)} aria-label={copy.saved.renameLabel(pl.name)}
                onKeyDown={(e) => e.key === "Escape" && setEditing(null)}
                className="h-9 min-w-0 flex-1 rounded-md border border-contour bg-deep/60 px-2 text-body text-ink" />
              <Button type="submit" variant="outline" size="lg">{copy.saved.save}</Button>
            </form>
          ) : (
            <>
              <button type="button" onClick={() => onGo(pl)} aria-label={copy.saved.goThere(pl.name)} className="min-w-0 flex-1 cursor-pointer rounded-md px-1 py-1 text-left hover:bg-muted">
                <span className="block truncate text-body text-ink">{pl.name}</span>
                <span className="block text-small text-ink-muted tabular">{fmtCoord(pl)}</span>
              </button>
              <Button variant="ghost" size="icon-lg" onClick={() => { setEditing(pl.id); setDraft(pl.name) }} aria-label={`${copy.saved.rename} ${pl.name}`}><Pencil aria-hidden /></Button>
              <Button variant="ghost" size="icon-lg" onClick={() => onDelete(pl)} aria-label={`${copy.saved.delete} ${pl.name}`}><Trash2 aria-hidden /></Button>
            </>
          )}
        </li>
      ))}
    </ul>
  )
}

// ---- History ----
export function HistoryPanel({ history, schedules, onPick, onClear, onCancelSchedule }: { history: HistoryItem[]; schedules: Schedule[]; onPick: (h: Spot) => void; onClear: () => void; onCancelSchedule: (s: Schedule) => void }) {
  return (
    <div className="flex flex-col gap-4">
      {schedules.length > 0 && (
        <section>
          <h2 className="mb-1 text-label font-medium text-ink-muted">{copy.history.scheduled}</h2>
          <ul className="divide-y divide-contour">
            {schedules.map((s) => (
              <li key={s.id} className="flex items-center gap-2 py-1.5">
                <Clock className="size-4 shrink-0 text-ink-muted" aria-hidden />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-body text-ink">{s.label}</span>
                  <span className="block text-small text-ink-muted tabular">{fmtWhen(s.at)}</span>
                </span>
                <Button variant="ghost" size="icon-lg" onClick={() => onCancelSchedule(s)} aria-label={copy.schedule.remove}><X aria-hidden /></Button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {history.length === 0 ? (
        <Empty>{copy.history.empty}</Empty>
      ) : (
        <section>
          <ul className="divide-y divide-contour">
            {history.map((h) => (
              <li key={h.id}>
                <button type="button" onClick={() => onPick(h)} aria-label={copy.history.reuse(placeTitle(h))} className="w-full cursor-pointer rounded-md px-1 py-2 text-left hover:bg-muted">
                  <span className="block truncate text-body text-ink">{placeTitle(h)}</span>
                  <span className="block text-small text-ink-muted tabular">{fmtWhen(h.at)}</span>
                </button>
              </li>
            ))}
          </ul>
          <Button variant="ghost" size="lg" className="mt-2 text-ink-muted" onClick={onClear}>{copy.history.clear}</Button>
        </section>
      )}
    </div>
  )
}

// Model and whether the phone allows Wi-Fi connections, under its name in the device lists
function DeviceSub({ k }: { k: LiveState["known"][number] }) {
  const [text, color] = k.wifi_allowed === true ? [copy.device.wifiAllowed, "text-ready"]
    : k.wifi_allowed === false ? [copy.device.wifiNotAllowed, "text-warn"] : [copy.device.wifiUnknown, "text-ink-muted"]
  return (
    <span className="block truncate text-small text-ink-muted">
      {k.model && `${modelName(k.model)} · `}<span className={color}>{text}</span>
    </span>
  )
}

// Right-click a phone in a device list -> Rename. The name is only kept in SpoofNow; the model line stays.
function useRename() {
  const [menu, setMenu] = useState<{ udid: string; x: number; y: number } | null>(null)
  const [editing, setEditing] = useState<string | null>(null)
  useEffect(() => {
    if (!menu) return
    const close = () => setMenu(null)
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close()
    window.addEventListener("click", close)
    window.addEventListener("keydown", onKey)
    window.addEventListener("blur", close)
    return () => { window.removeEventListener("click", close); window.removeEventListener("keydown", onKey); window.removeEventListener("blur", close) }
  }, [menu])
  return {
    editing,
    open: (udid: string) => (e: React.MouseEvent) => { e.preventDefault(); setMenu({ udid, x: e.clientX, y: e.clientY }) },
    menu: menu && createPortal(
      <div role="menu" className="glass fixed z-50 min-w-32 rounded-lg p-1" style={{ left: menu.x, top: menu.y }}>
        <button type="button" role="menuitem" autoFocus onClick={() => { setEditing(menu.udid); setMenu(null) }}
          className="w-full cursor-pointer rounded-md px-3 py-1.5 text-left text-body text-ink hover:bg-muted focus-visible:bg-muted focus-visible:outline-none">
          {copy.device.rename}
        </button>
      </div>, document.body),
    field: (k: LiveState["known"][number]) => <RenameField k={k} onDone={() => setEditing(null)} />,
  }
}

function RenameField({ k, onDone }: { k: LiveState["known"][number]; onDone: () => void }) {
  const done = useRef(false) // Enter or Esc ends it; the blur that may follow must not save again
  const save = (name: string) => {
    if (done.current) return
    done.current = true
    if (name.trim() !== k.name) api.renameDevice(k.udid, name).catch((e: ApiError) => toast.error(errorText(e.code, e.message)))
    onDone()
  }
  return (
    <form className="px-1 py-1" onSubmit={(e) => { e.preventDefault(); save(new FormData(e.currentTarget).get("name") as string) }}>
      <input name="name" defaultValue={k.name} autoFocus maxLength={60} aria-label={copy.device.renameLabel(k.name)} title={copy.device.renameHint}
        onFocus={(e) => e.currentTarget.select()} onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), done.current = true, onDone())}
        onBlur={(e) => save(e.currentTarget.value)}
        className="h-8 w-full rounded-md border border-contour bg-deep/60 px-2 text-body text-ink" />
      <DeviceSub k={k} />
    </form>
  )
}

// ---- Device (top-left pill; details open below it, and on their own when something needs the user) ----
export function DevicePill({ live, online, onConnect, onUse, onDisconnect }: { live: LiveState; online: boolean; onConnect: () => void; onUse: (udid: string) => void; onDisconnect: () => void }) {
  const [open, setOpen] = useState(false)
  const rename = useRename()
  const d = online ? live.device : null // offline: the last state is stale, don't show its phone or actions
  const waitingName = online && live.waiting && live.known.find((k) => k.udid === live.waiting)?.name
  const busy = online && (live.phase === "connecting" || !!waitingName)
  const linkLabel = live.link === "tailscale" ? copy.device.tailscale : live.link === "wifi" || d?.connection === "wifi" ? copy.device.wifi : copy.device.usb
  const state = !online ? copy.errors.offline
    : live.held ? copy.device.held
    : waitingName ? copy.device.connectingTo(waitingName)
    : live.phase === "ready" ? copy.device.ready
    : live.phase === "connecting" ? copy.device.connecting
    : live.phase === "found" ? copy.device.found
    : copy.device.disconnectedHint
  const dot = !online || live.error ? "bg-error" : live.phase === "ready" ? "bg-ready" : live.phase === "disconnected" ? "bg-ink-muted" : "bg-warn"
  const needsUser = !online || !!live.error || live.phase === "found" || busy
  // it opens by itself when something needs the user; closing it (outside tap, Escape) holds until that changes
  const situation = `${online}|${live.error?.code}|${live.phase}|${busy}`
  const [dismissed, setDismissed] = useState<string | null>(null)
  const shown = open || (needsUser && dismissed !== situation)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!shown) return
    const close = () => { setOpen(false); setDismissed(situation) }
    const onDown = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) close() }
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") close() }
    document.addEventListener("pointerdown", onDown)
    document.addEventListener("keydown", onKey)
    return () => { document.removeEventListener("pointerdown", onDown); document.removeEventListener("keydown", onKey) }
  }, [shown, situation])
  return (
    <div className="relative" ref={box}>
      <button type="button" onClick={() => { if (shown) { setOpen(false); setDismissed(situation) } else setOpen(true) }} aria-expanded={shown}
        className="flex h-11 cursor-pointer items-center gap-2 rounded-l-full pr-3 pl-4 text-label font-medium text-ink hover:bg-ink/5">
        {busy ? <Loader size={14} label={copy.device.connectingShort} className="text-warn" />
          : <span className={cn("size-2 shrink-0 rounded-full", dot, live.phase === "ready" && "shadow-[0_0_0_3px_color-mix(in_oklab,var(--ready)_25%,transparent)]")} aria-hidden />}
        <span className="max-w-[120px] truncate max-[760px]:sr-only">{d ? d.name : waitingName || copy.device.none}</span>
        {busy && <span className="text-ink-muted max-[760px]:sr-only">{copy.device.connectingShort}…</span>}
        {d && !busy && <span className="rounded-full bg-ink/10 px-2 py-0.5 text-small text-ink-muted">{linkLabel}</span>}
        <ChevronDown className={cn("size-3.5 text-ink-muted transition-transform", shown && "rotate-180")} aria-hidden />
      </button>
      {shown && (
        <div className="glass absolute top-[52px] left-0 z-20 w-72 rounded-2xl p-4 max-[760px]:top-[100px] max-[760px]:w-[calc(100vw-24px)]" role="status" aria-live="polite">
          <p className="flex items-center gap-2 truncate text-body font-medium text-ink">{busy && <Loader size={16} label={copy.device.connectingShort} className="text-warn" />}{d ? d.name : waitingName || copy.device.disconnected}</p>
          <p className="text-label text-ink-muted">{d ? `${copy.device.ios(d.ios)}, ${linkLabel}. ${state}` : state}</p>
          {live.phase === "connecting" && <p className="text-label text-ink-muted">{copy.device.connectingHint}</p>}
          {online && live.error && <p className="mt-2 text-label text-error" role="alert">{live.error.code === "schedule_failed" ? live.error.message : errorText(live.error.code, live.error.message)}</p>}
          {online && live.phase === "found" && <Button variant="outline" size="lg" className="mt-3 w-full rounded-full" onClick={onConnect}>{copy.device.connect}</Button>}
          {online && live.held && <Button variant="outline" size="lg" className="mt-3 w-full rounded-full" onClick={onConnect}>{copy.device.reconnect}</Button>}
          {(d || busy) && <Button variant="ghost" size="lg" className="mt-2 w-full rounded-full text-ink-muted" onClick={() => { onDisconnect(); setOpen(false) }}>{copy.device.disconnect}</Button>}
          {online && live.known.length > 0 && (
            <section className="mt-3 border-t border-contour pt-3">
              <h3 className="mb-1 text-small font-medium text-ink-muted">{copy.device.known}</h3>
              <ul>
                {live.known.map((k) => {
                  const current = k.udid === d?.udid || k.udid === live.waiting
                  if (rename.editing === k.udid) return <li key={k.udid}>{rename.field(k)}</li>
                  return (
                    <li key={k.udid} onContextMenu={rename.open(k.udid)}>
                      <button type="button" disabled={current} onClick={() => { onUse(k.udid); setOpen(false) }} aria-label={current ? undefined : copy.device.switchTo(k.name)}
                        className="flex w-full cursor-pointer items-center gap-2 rounded-md px-1 py-1.5 text-left hover:bg-muted disabled:cursor-default disabled:hover:bg-transparent">
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-body text-ink">{k.name}</span>
                          <DeviceSub k={k} />
                        </span>
                        {current && (d && !busy ? <span className="text-small text-ready">{copy.device.current}</span> : <Loader size={14} label={copy.device.connectingShort} className="text-warn" />)}
                      </button>
                    </li>
                  )
                })}
              </ul>
              {rename.menu}
            </section>
          )}
        </div>
      )}
    </div>
  )
}

// ---- Settings ----
export function SettingsPanel({ settings, onChange, onWifi, canWifi, known, current, onForget }: { settings: Settings; onChange: (s: Partial<Settings>) => void; onWifi: () => void; canWifi: boolean; known: LiveState["known"]; current?: string; onForget: (udid: string) => void }) {
  const rename = useRename()
  return (
    <div className="flex flex-col gap-4 px-4 pb-4">
      <Toggle checked={settings.restore_on_quit} onChange={(v) => onChange({ restore_on_quit: v })}>{copy.settings.restoreOnQuit}</Toggle>
      <Toggle checked={settings.auto_ready} onChange={(v) => onChange({ auto_ready: v })}>{copy.settings.autoReady}</Toggle>
      <div className="flex flex-col gap-1.5">
        <span className="text-label text-ink-muted">{copy.settings.lidAwake}</span>
        <SegmentedControl label={copy.settings.lidAwake} value={settings.lid_awake} onValueChange={(v) => onChange({ lid_awake: v })} fullWidth
          options={[{ value: "off", label: copy.settings.lidOff }, { value: "spoofed", label: copy.settings.lidSpoofed }, { value: "open", label: copy.settings.lidOpen }]} />
        <p className="text-small text-ink-muted">{copy.settings.lidHint}</p>
      </div>
      <div className="flex flex-col gap-1.5">
        <span className="text-label text-ink-muted">{copy.settings.units}</span>
        <SegmentedControl label={copy.settings.units} value={settings.units} onValueChange={(v) => onChange({ units: v })}
          options={[{ value: "kmh", label: copy.settings.kmh }, { value: "mph", label: copy.settings.mph }]} />
      </div>
      <div className="flex flex-col gap-1.5">
        <span className="text-label text-ink-muted">{copy.settings.theme}</span>
        <SegmentedControl label={copy.settings.theme} value={settings.theme} onValueChange={(v) => onChange({ theme: v })}
          options={[{ value: "dark", label: copy.settings.dark }, { value: "light", label: copy.settings.light }, { value: "system", label: copy.settings.system }]} />
      </div>
      <div className="flex flex-col gap-1.5">
        <Button variant="outline" size="lg" disabled={!canWifi} onClick={onWifi}>{copy.settings.wifi}</Button>
        <p className="text-small text-ink-muted">{copy.settings.wifiHint}</p>
      </div>
      <section className="flex flex-col gap-1 border-t border-contour pt-4">
        <h3 className="text-label font-medium text-ink-muted">{copy.device.known}</h3>
        {known.length === 0 ? <p className="text-small text-ink-muted">{copy.device.noOld}</p> : (
          <ul className="divide-y divide-contour">
            {known.map((k) => rename.editing === k.udid ? <li key={k.udid} className="py-1.5">{rename.field(k)}</li> : (
              <li key={k.udid} className="flex items-center gap-2 py-1.5" onContextMenu={rename.open(k.udid)}>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-body text-ink">{k.name}</span>
                  <DeviceSub k={k} />
                </span>
                {settings.default_udid === k.udid
                  ? <Button variant="ghost" size="lg" className="text-ready" onClick={() => onChange({ default_udid: null })} aria-label={copy.device.isDefaultLabel(k.name)}>{copy.device.isDefault}</Button>
                  : <Button variant="ghost" size="lg" onClick={() => onChange({ default_udid: k.udid })} aria-label={copy.device.makeDefaultLabel(k.name)}>{copy.device.makeDefault}</Button>}
                {k.udid === current
                  ? <span className="px-2 text-small text-ink-muted">{copy.device.connectedNow}</span>
                  : <Button variant="ghost" size="lg" onClick={() => onForget(k.udid)} aria-label={copy.device.forgetLabel(k.name)}>{copy.device.forget}</Button>}
              </li>
            ))}
          </ul>
        )}
        {known.length > 0 && <p className="text-small text-ink-muted">{copy.device.defaultHint}</p>}
        {rename.menu}
      </section>
      <RemoteSection settings={settings} onChange={onChange} />
    </div>
  )
}

// ---- Phone remote + Tailscale address (shown on the Mac only: /api/remote refuses other devices) ----
const IPV4 = /^(\d{1,3})(\.\d{1,3}){3}$/

function RemoteSection({ settings, onChange }: { settings: Settings; onChange: (s: Partial<Settings>) => void }) {
  const [links, setLinks] = useState<RemoteLinks | null>(null)
  const [chosen, setChosen] = useState<string | null>(null)
  const [qr, setQr] = useState("")
  const [addr, setAddr] = useState(settings.phone_address)
  const [addrMsg, setAddrMsg] = useState("")
  useEffect(() => { api.remoteLinks().then(setLinks).catch(() => setLinks(null)) }, [settings.remote_enabled])
  const link = links?.links.find((l) => l.url === chosen) ?? links?.links.find((l) => !l.tailscale) ?? links?.links[0]
  const qrUrl = settings.remote_enabled ? link?.url : undefined
  useEffect(() => {
    if (!qrUrl) return
    let stale = false // a slower render for an older link must not overwrite the current code
    QRCode.toString(qrUrl, { type: "svg", margin: 1, color: { dark: "#05080A", light: "#C6F6D9" } }).then((s) => { if (!stale) setQr(s) })
    return () => { stale = true }
  }, [qrUrl])
  if (!links) return null
  const saveAddr = () => {
    const v = addr.trim()
    if (v && !IPV4.test(v)) return setAddrMsg(copy.settings.phoneAddressBad)
    onChange({ phone_address: v })
    setAddrMsg(copy.settings.phoneAddressSaved)
  }
  return (
    <section className="flex flex-col gap-2 border-t border-contour pt-4">
      <h3 className="text-label font-medium text-ink-muted">{copy.settings.remote}</h3>
      <Toggle checked={settings.remote_enabled} onChange={(v) => onChange({ remote_enabled: v })}>{copy.settings.remoteToggle}</Toggle>
      {settings.remote_enabled && (links.links.length ? (
        <>
          {links.links.length > 1 && (
            <SegmentedControl label={copy.settings.remote} value={link!.url} onValueChange={setChosen}
              options={links.links.map((l) => ({ value: l.url, label: l.tailscale ? copy.settings.remoteTailscale : copy.settings.remoteHomeWifi }))} />
          )}
          {qrUrl && qr && <div className="w-44 self-center" role="img" aria-label={qrUrl} dangerouslySetInnerHTML={{ __html: qr }} />}
          <p className="break-all text-small text-ink tabular select-all">{link!.url}</p>
          <p className="text-small text-ink-muted">{copy.settings.remoteHint}</p>
        </>
      ) : <p className="text-small text-ink-muted">{copy.settings.remoteNoLinks}</p>)}

      <label htmlFor="sn-phone-addr" className="mt-2 text-label text-ink-muted">{copy.settings.phoneAddress}</label>
      <div className="flex gap-2">
        <input id="sn-phone-addr" value={addr} onChange={(e) => { setAddr(e.target.value); setAddrMsg("") }} placeholder="100.x.y.z" inputMode="decimal"
          className="h-9 min-w-0 flex-1 rounded-md border border-contour bg-deep/60 px-2 text-label text-ink tabular" />
        <Button variant="outline" size="lg" onClick={saveAddr}>{copy.settings.phoneAddressSave}</Button>
      </div>
      {addrMsg && <p className={cn("text-small", addrMsg === copy.settings.phoneAddressBad ? "text-error" : "text-ink")} role="status">{addrMsg}</p>}
      <p className="text-small text-ink-muted">{copy.settings.phoneAddressHint}</p>
      <TailscaleDevices current={settings.phone_address} onUse={(ip) => { setAddr(ip); setAddrMsg(""); onChange({ phone_address: ip }) }} />
    </section>
  )
}

// ---- Devices on this Mac's tailnet; pick the phone to fill in its address ----
function TailscaleDevices({ current, onUse }: { current: string; onUse: (ip: string) => void }) {
  const [ts, setTs] = useState<{ running: boolean; devices: TailscaleDevice[] } | null>(null)
  useEffect(() => {
    const load = () => api.tailscale().then(setTs).catch(() => setTs(null))
    load()
    const t = window.setInterval(load, 10000) // online/offline changes while Settings is open
    return () => clearInterval(t)
  }, [])
  if (!ts) return null
  return (
    <div className="mt-2 flex flex-col gap-1">
      <h4 className="text-label font-medium text-ink-muted">{copy.settings.tsDevices}</h4>
      {!ts.running ? <p className="text-small text-ink-muted">{copy.settings.tsOff}</p>
        : ts.devices.length === 0 ? <p className="text-small text-ink-muted">{copy.settings.tsNone}</p> : (
        <ul className="divide-y divide-contour">
          {ts.devices.map((t) => (
            <li key={t.ip ?? t.name} className="flex items-center gap-2 py-1.5">
              <span className={cn("size-2 shrink-0 rounded-full", t.online ? "bg-ready" : "bg-ink-muted")} aria-label={t.online ? copy.settings.tsOnline : copy.settings.tsOffline} role="img" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-body text-ink">{t.name}</span>
                <span className="block truncate text-small text-ink-muted tabular">{[t.os, t.ip, t.online ? copy.settings.tsOnline : copy.settings.tsOffline].filter(Boolean).join(" · ")}</span>
              </span>
              {t.ip && (t.ip === current.trim()
                ? <span className="text-small text-ready">{copy.settings.tsUsing}</span>
                : t.os === "iOS" && <Button variant="ghost" size="lg" onClick={() => onUse(t.ip!)} aria-label={copy.settings.tsUseLabel(t.name)}>{copy.settings.tsUse}</Button>)}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
