import { useEffect, useState, type ReactNode } from "react"
import QRCode from "qrcode"
import { Bike, Car, Check, Clock, Copy, Footprints, Pause, Pencil, Play, Settings as Gear, Square, Trash2, X } from "lucide-react"
import { api, fmtCoord, type HistoryItem, type LiveState, type Place, type Plan, type RemoteLinks, type Schedule, type Settings, type Spot } from "@/api"
import { copy, errorText } from "@/copy"
import { Button } from "@/components/ui/button"
import { Slider } from "@/components/ui/slider"
import { SegmentedControl } from "@/components/ui/segmented-control"
import { cn } from "@/lib/utils"

export type Mode = "walk" | "cycle" | "drive"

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
  return <p className="px-1 py-6 text-body text-ink-muted">{children}</p>
}

function Toggle({ checked, onChange, children }: { checked: boolean; onChange: (v: boolean) => void; children: ReactNode }) {
  return (
    <label className="flex cursor-pointer items-center gap-2.5 py-1 text-label text-ink">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="size-4 accent-[var(--overprint)]" />
      {children}
    </label>
  )
}

// ---- Location ----
export function LocationPanel(p: {
  selected: Spot | null
  live: LiveState
  busy: boolean
  onChange: () => void
  onRestore: () => void
  onSave: (s: Spot) => void
  onSchedule: (at: number) => void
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
  return (
    <div className="flex flex-col gap-4">
      {shown ? (
        <div>
          <p className="text-small text-ink-muted">{isLive ? copy.location.current : copy.location.selected}</p>
          {shown.name && <h2 className="mt-1 font-heading text-title font-semibold text-ink">{placeTitle(shown)}</h2>}
          {placeSub(shown) && <p className="truncate text-label text-ink-muted">{placeSub(shown)}</p>}
          <p className={cn("mt-3 font-heading text-display font-bold tabular", isLive ? "glow text-overprint" : "text-ink")}>
            {shown.lat.toFixed(5)}, {shown.lon.toFixed(5)}
          </p>
          <div className="mt-3 flex gap-2">
            <Button variant="outline" size="lg" onClick={() => p.onSave(shown)}>{copy.location.save}</Button>
            <Button variant="ghost" size="lg" onClick={copyCoords} aria-label={copy.location.copy}>
              {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
              {copied ? copy.location.copied : copy.location.copy}
            </Button>
          </div>
        </div>
      ) : (
        <Empty>{copy.location.empty}</Empty>
      )}

      <div className="flex flex-col gap-2">
        {p.selected && (
          <Button size="lg" className="glow-box h-11 justify-between px-4 text-body font-bold" disabled={p.busy} onClick={p.onChange}>
            {p.busy ? copy.location.working : copy.location.change}
            <kbd className="text-small font-medium opacity-80">{copy.shortcuts.change}</kbd>
          </Button>
        )}
        {p.selected && <SchedulePicker onSchedule={p.onSchedule} />}
        {p.live.location && (
          <Button variant="ghost" size="lg" className="text-ink" onClick={p.onRestore} disabled={p.busy}>{copy.location.restore}</Button>
        )}
      </div>
    </div>
  )
}

// ---- Schedule ----
export function SchedulePicker({ onSchedule }: { onSchedule: (at: number) => void }) {
  const [open, setOpen] = useState(false)
  const [value, setValue] = useState("")
  const [error, setError] = useState("")
  if (!open)
    return (
      <Button variant="ghost" size="lg" className="text-ink-muted" onClick={() => setOpen(true)}>
        <Clock aria-hidden /> {copy.schedule.open}
      </Button>
    )
  const submit = () => {
    const at = new Date(value).getTime() / 1000
    if (!value || at <= Date.now() / 1000) return setError(copy.schedule.pastTime)
    onSchedule(at)
    setOpen(false)
    setValue("")
    setError("")
  }
  return (
    <div className="flex flex-col gap-1.5 rounded-md border border-contour p-2">
      <label className="text-label text-ink-muted" htmlFor="sn-when">{copy.schedule.label}</label>
      <div className="flex gap-2">
        <input id="sn-when" type="datetime-local" value={value} onChange={(e) => setValue(e.target.value)} aria-invalid={!!error}
          className="h-9 min-w-0 flex-1 rounded-md border border-contour bg-deep px-2 text-label text-ink dark:[color-scheme:dark]" />
        <Button variant="outline" size="lg" onClick={submit}>{copy.schedule.confirm}</Button>
        <Button variant="ghost" size="icon-lg" onClick={() => setOpen(false)} aria-label={copy.saved.cancel}><X aria-hidden /></Button>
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
  jitter: boolean
  setJitter: (v: boolean) => void
  plan: Plan | null
  planning: boolean
  planError: string
  units: Settings["units"]
  live: LiveState
  onStart: () => void
  onPause: () => void
  onResume: () => void
  onStop: () => void
  onSchedule: (at: number) => void
}) {
  const r = p.live.route
  const modes = [
    { value: "walk" as const, label: copy.route.walk, icon: Footprints },
    { value: "cycle" as const, label: copy.route.cycle, icon: Bike },
    { value: "drive" as const, label: copy.route.drive, icon: Car },
  ]
  const total = p.plan?.distance_m ?? 0
  const frac = r ? r.index / Math.max(1, r.total - 1) : 0
  return (
    <div className="flex flex-col gap-4">
      <div>
        <h2 className="mb-1 text-label font-medium text-ink-muted">{copy.route.stops}</h2>
        {p.stops.length === 0 ? (
          <Empty>{copy.route.empty}</Empty>
        ) : (
          <ol className="divide-y divide-contour">
            {p.stops.map((s, i) => (
              <li key={i} className="flex items-center gap-3 py-2">
                <span className="sn-stop shrink-0" aria-hidden>{String.fromCharCode(65 + (i % 26))}</span>
                <span className="min-w-0 flex-1 truncate text-body">{placeTitle(s)}</span>
                <Button variant="ghost" size="icon-sm" disabled={!!r} onClick={() => p.setStops(p.stops.filter((_, j) => j !== i))} aria-label={copy.route.removeStop(placeTitle(s))}>
                  <X aria-hidden />
                </Button>
              </li>
            ))}
          </ol>
        )}
        {p.stops.length === 1 && <p className="text-label text-ink-muted">{copy.route.empty}</p>}
      </div>

      <fieldset disabled={!!r} className="flex flex-col gap-3 disabled:opacity-60">
        <SegmentedControl label={copy.route.mode} options={modes} value={p.mode} onValueChange={p.setMode} fullWidth />
        <div>
          <div className="mb-2 flex items-center justify-between">
            <label id="sn-speed" className="text-label text-ink-muted">{copy.route.speed}</label>
            <output className="text-label font-semibold text-ink tabular" htmlFor="sn-speed">{fmtSpeed(p.speed, p.units)}</output>
          </div>
          <Slider aria-labelledby="sn-speed" min={1} max={150} step={1} value={[p.speed]} onValueChange={(v) => p.setSpeed(Array.isArray(v) ? v[0] : v)} />
        </div>
        <div>
          <Toggle checked={p.loop} onChange={p.setLoop}>{copy.route.loop}</Toggle>
          <Toggle checked={p.jitter} onChange={p.setJitter}>{copy.route.jitter}</Toggle>
        </div>
      </fieldset>

      {p.planning && <p className="text-label text-ink-muted">{copy.route.planning}</p>}
      {p.planError && <p className="text-label text-error">{p.planError}</p>}
      {p.plan && !r && !p.planning && (
        <p className="text-label text-ink tabular">{copy.route.summary(fmtDist(total, p.units), fmtTime(total / (p.speed / 3.6)))}</p>
      )}

      {r ? (
        <div className="flex flex-col gap-2">
          <p className="text-label text-ink tabular">
            {copy.route.progress(fmtDist(total * frac, p.units), fmtDist(total, p.units), fmtTime(Math.max(0, r.total - r.index)))}
          </p>
          <div className="h-1.5 overflow-hidden bg-contour" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(frac * 100)}>
            <div className="glow-box h-full bg-overprint transition-[width] duration-1000 ease-linear motion-reduce:transition-none" style={{ width: `${frac * 100}%` }} />
          </div>
          <div className="mt-1 flex gap-2">
            {r.state === "playing" ? (
              <Button size="lg" variant="outline" className="h-11 flex-1" onClick={p.onPause}><Pause aria-hidden /> {copy.route.pause}</Button>
            ) : (
              <Button size="lg" className="h-11 flex-1" onClick={p.onResume}><Play aria-hidden /> {copy.route.resume}</Button>
            )}
            <Button size="lg" variant="ghost" className="h-11" onClick={p.onStop}><Square aria-hidden /> {copy.route.stop}</Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          <Button size="lg" className="glow-box h-11 justify-between px-4 text-body font-bold" disabled={!p.plan || p.planning} onClick={p.onStart}>
            {copy.route.start}
            <kbd className="text-small font-medium opacity-80">{copy.shortcuts.change}</kbd>
          </Button>
          {p.plan && <SchedulePicker onSchedule={p.onSchedule} />}
          {p.stops.length > 0 && <Button variant="ghost" size="lg" className="text-ink-muted" onClick={() => p.setStops([])}>{copy.route.clear}</Button>}
        </div>
      )}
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
              <input autoFocus value={draft} onChange={(e) => setDraft(e.target.value)} aria-label={copy.saved.renameLabel(pl.name)}
                onKeyDown={(e) => e.key === "Escape" && setEditing(null)}
                className="h-9 min-w-0 flex-1 rounded-md border border-contour bg-deep px-2 text-body text-ink" />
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

// ---- Device status (sidebar foot) ----
export function DeviceStatus({ live, online, onConnect, onSettings }: { live: LiveState; online: boolean; onConnect: () => void; onSettings: () => void }) {
  const d = live.device
  const state = !online ? copy.errors.offline
    : live.phase === "ready" ? copy.device.ready
    : live.phase === "connecting" ? copy.device.connecting
    : live.phase === "found" ? copy.device.found
    : copy.device.disconnectedHint
  const dot = !online || live.error ? "bg-error" : live.phase === "ready" ? "bg-ready" : live.phase === "disconnected" ? "bg-ink-muted" : "bg-warn"
  return (
    <div className="border-t border-contour px-4 py-3">
      <div className="flex items-start gap-3">
        <span className={cn("mt-1.5 size-2.5 shrink-0", dot)} aria-hidden />
        <div className="min-w-0 flex-1" role="status" aria-live="polite">
          <p className="truncate text-label font-semibold text-ink">{d ? d.name : copy.device.disconnected}</p>
          <p className="text-small text-ink-muted">
            {d ? `${copy.device.ios(d.ios)}, ${d.connection === "usb" ? copy.device.usb : copy.device.wifi}. ${state}` : state}
          </p>
          {live.phase === "connecting" && <p className="text-small text-ink-muted">{copy.device.connectingHint}</p>}
        </div>
        <Button variant="ghost" size="icon-lg" onClick={onSettings} aria-label={copy.device.settings}><Gear aria-hidden /></Button>
      </div>
      {live.error && <p className="mt-2 text-small text-error" role="alert">{errorText(live.error.code, live.error.message)}</p>}
      {live.phase === "found" && <Button variant="outline" size="lg" className="mt-2 w-full" onClick={onConnect}>{copy.device.connect}</Button>}
    </div>
  )
}

// ---- Settings ----
export function SettingsPanel({ settings, onChange, onWifi, onClose, canWifi }: { settings: Settings; onChange: (s: Partial<Settings>) => void; onWifi: () => void; onClose: () => void; canWifi: boolean }) {
  return (
    <div className="flex flex-col gap-4">
      <h2 className="font-heading text-title font-semibold">{copy.settings.title}</h2>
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
      <RemoteSection settings={settings} onChange={onChange} />
      <Button size="lg" variant="ghost" onClick={onClose}>{copy.settings.close}</Button>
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
  useEffect(() => {
    if (!link || !settings.remote_enabled) return setQr("")
    QRCode.toString(link.url, { type: "svg", margin: 1, color: { dark: "#05080A", light: "#C6F6D9" } }).then(setQr)
  }, [link?.url, settings.remote_enabled])
  if (!links) return null
  const saveAddr = () => {
    const v = addr.trim()
    if (v && !IPV4.test(v)) return setAddrMsg(copy.settings.phoneAddressBad)
    onChange({ phone_address: v })
    setAddrMsg(copy.settings.phoneAddressSaved)
  }
  return (
    <section className="flex flex-col gap-2 border-t border-contour pt-4">
      <h3 className="text-label font-bold uppercase tracking-wider text-ink-muted">{copy.settings.remote}</h3>
      <Toggle checked={settings.remote_enabled} onChange={(v) => onChange({ remote_enabled: v })}>{copy.settings.remoteToggle}</Toggle>
      {settings.remote_enabled && (links.links.length ? (
        <>
          {links.links.length > 1 && (
            <SegmentedControl label={copy.settings.remote} value={link!.url} onValueChange={setChosen}
              options={links.links.map((l) => ({ value: l.url, label: l.tailscale ? copy.settings.remoteTailscale : copy.settings.remoteHomeWifi }))} />
          )}
          {qr && <div className="w-44 self-center" role="img" aria-label={link!.url} dangerouslySetInnerHTML={{ __html: qr }} />}
          <p className="break-all text-small text-ink tabular select-all">{link!.url}</p>
          <p className="text-small text-ink-muted">{copy.settings.remoteHint}</p>
        </>
      ) : <p className="text-small text-ink-muted">{copy.settings.remoteNoLinks}</p>)}

      <label htmlFor="sn-phone-addr" className="mt-2 text-label text-ink-muted">{copy.settings.phoneAddress}</label>
      <div className="flex gap-2">
        <input id="sn-phone-addr" value={addr} onChange={(e) => { setAddr(e.target.value); setAddrMsg("") }} placeholder="100.x.y.z" inputMode="decimal"
          className="h-9 min-w-0 flex-1 rounded-sm border border-contour bg-deep px-2 text-label text-ink tabular" />
        <Button variant="outline" size="lg" onClick={saveAddr}>{copy.settings.phoneAddressSave}</Button>
      </div>
      {addrMsg && <p className={cn("text-small", addrMsg === copy.settings.phoneAddressBad ? "text-error" : "text-ink")} role="status">{addrMsg}</p>}
      <p className="text-small text-ink-muted">{copy.settings.phoneAddressHint}</p>
    </section>
  )
}
