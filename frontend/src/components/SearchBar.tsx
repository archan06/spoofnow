/**
 * Place search. Adapted from the 21st.dev "Command Palette" (ebnsina): same combobox + listbox semantics,
 * aria-activedescendant, wrap-around arrows and ⌘K, but inline at the top of the map and fed by Nominatim
 * (debounced 400 ms; the backend keeps it to 1 request/s). Restyled to the chart tokens.
 */
import { forwardRef, useEffect, useId, useImperativeHandle, useRef, useState, type KeyboardEvent } from "react"
import { Crosshair, LoaderCircle, MapPin } from "lucide-react"
import { api, parseCoords, fmtCoord, type Spot } from "@/api"
import { copy } from "@/copy"
import { cn } from "@/lib/utils"

export interface SearchBarHandle { focus: () => void }

interface Props { placeholder: string; onChoose: (s: Spot) => void }

export const SearchBar = forwardRef<SearchBarHandle, Props>(function SearchBar({ placeholder, onChoose }, ref) {
  const id = useId()
  const input = useRef<HTMLInputElement>(null)
  const [q, setQ] = useState("")
  const [hits, setHits] = useState<Spot[]>([])
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)

  useImperativeHandle(ref, () => ({ focus: () => { input.current?.focus(); input.current?.select() } }))

  useEffect(() => {
    const text = q.trim()
    const coords = parseCoords(text)
    setFailed(false)
    if (coords) { setHits([{ ...coords, name: null }]); setBusy(false); return }
    if (text.length < 2) { setHits([]); setBusy(false); return }
    setBusy(true)
    let stale = false
    const t = window.setTimeout(() => {
      api.search(text)
        .then((r) => { if (!stale) setHits(r) })
        .catch(() => { if (!stale) { setHits([]); setFailed(true) } })
        .finally(() => { if (!stale) setBusy(false) })
    }, 400)
    return () => { stale = true; clearTimeout(t) }
  }, [q])

  useEffect(() => setActive(0), [hits])

  const choose = (s: Spot | undefined) => {
    if (!s) return
    onChoose(s)
    setOpen(false)
    setQ("")
    input.current?.blur()
  }

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return
    const n = hits.length
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault()
      setOpen(true)
      if (n) setActive((a) => (a + (e.key === "ArrowDown" ? 1 : -1) + n) % n)
    } else if (e.key === "Enter" && !e.metaKey) {
      e.preventDefault()
      choose(hits[active])
    } else if (e.key === "Escape") {
      setOpen(false)
      input.current?.blur()
    }
  }

  const showList = open && q.trim().length >= 2
  const optId = (i: number) => `${id}-opt-${i}`

  return (
    <div className="relative w-full">
      <div className="hud flex h-11 items-center gap-2 rounded-sm border border-contour bg-shoal/95 px-3 backdrop-blur-sm focus-within:border-overprint">
        <span className="glow shrink-0 text-body font-bold text-overprint" aria-hidden>›</span>
        <input
          ref={input}
          value={q}
          onChange={(e) => { setQ(e.target.value); setOpen(true) }}
          onFocus={() => setOpen(true)}
          onBlur={() => setOpen(false)}
          onKeyDown={onKeyDown}
          type="text"
          role="combobox"
          aria-label={copy.search.label}
          aria-expanded={showList}
          aria-controls={`${id}-list`}
          aria-autocomplete="list"
          aria-activedescendant={showList && hits[active] ? optId(active) : undefined}
          autoComplete="off"
          spellCheck={false}
          placeholder={placeholder}
          className="h-full min-w-0 flex-1 bg-transparent text-body text-ink outline-none placeholder:text-ink-muted"
          style={{ outline: "none" }}
        />
        {busy ? <LoaderCircle className="size-4 animate-spin text-ink-muted" aria-hidden /> : <kbd className="hidden rounded border border-contour px-1.5 text-small text-ink-muted sm:inline">{copy.shortcuts.search}</kbd>}
      </div>

      {showList && (
        <div className="absolute inset-x-0 top-12 z-20 overflow-hidden rounded-sm border border-contour bg-shoal">
          <div id={`${id}-list`} role="listbox" aria-label={copy.search.label} className="max-h-80 overflow-y-auto py-1">
            {hits.map((h, i) => (
              <div
                key={`${h.lat},${h.lon},${i}`}
                id={optId(i)}
                role="option"
                aria-selected={i === active}
                onPointerMove={() => setActive(i)}
                onPointerDown={(e) => e.preventDefault()}
                onClick={() => choose(h)}
                className={cn("flex cursor-pointer items-start gap-2.5 border-l-2 border-transparent px-3 py-2", i === active && "border-overprint bg-muted")}
              >
                {h.name ? <MapPin className="mt-0.5 size-4 shrink-0 text-ink-muted" aria-hidden /> : <Crosshair className="mt-0.5 size-4 shrink-0 text-ink-muted" aria-hidden />}
                <span className="min-w-0">
                  <span className="block truncate text-body text-ink">{h.name ? h.name.split(",")[0] : copy.search.coordinates}</span>
                  <span className="block truncate text-small text-ink-muted tabular">{h.name ? h.name.split(",").slice(1).join(",").trim() : fmtCoord(h)}</span>
                </span>
              </div>
            ))}
          </div>
          {!busy && !hits.length && <p className="px-3 py-3 text-label text-ink-muted">{failed ? copy.search.failed : copy.search.noResults}</p>}
          <p role="status" className="sr-only">{busy ? copy.search.searching : copy.search.results(hits.length)}</p>
        </div>
      )}
    </div>
  )
})
