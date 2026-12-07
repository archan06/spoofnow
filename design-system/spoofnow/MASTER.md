# SpoofNow design system (MASTER)

> **Revision 4 (2026-12-07, Alex: "add your own spin, slightly smaller, more centered").** Everything gathers in the
> middle: one glass **command bar** top-centre (device dot + name · search · Static/Route), one glass **dock**
> bottom-centre (settings · locate · zoom − + | main action, which turns into playback). Panel on the right, 330 px,
> 22 px radius. Font **Sora**, type one step smaller (body 13.5). Signature: a trip reads **mint → pink** (start badge
> mint, end badge pink, route line `line-gradient`, stop timeline, progress bar). Main action is a solid mint pill.
> Map roads quieter teal (`#58C7A4` major, `#2C5A50` minor) so the trip line is the brightest thing. Rev 3 is history.

> **Revision 3 (2026-12-07, Alex sent a reference screenshot).** Replaces the terminal look. Soft dark map app:
> Poppins; graphite chrome (`#17181B` page, `#232528` panels, hairline `#393C42`, text `#F2F3F5` / muted `#9A9EA6`);
> frosted floating panels (`.glass`), pills everywhere. Map: graphite land, **mint roads** (`#7CEBB5` major, `#3E9C74`
> minor), **pink route** `#E57AA8`; the phone is a mint dot with a white rim. Layout: device pill top-left, search
> centred, Static/Route toggle top-right, panel on the right (Saved/History in the Static panel header), round zoom +
> locate buttons mid-left, settings bottom-left, one main action pill bottom-centre ("Start route ▾" with scheduling
> in the ▾ menu), which becomes the playback bar (live speed / "Stopped", time left) while a route plays.
> Rev 2 below is history.

> **Revision 2 (2026-12-05, Alex asked for "hacker vibes" + Mapbox).** The chart identity below is superseded by a
> terminal/HUD look: JetBrains Mono everywhere; dark = phosphor green `#3DFF8F` on `#05080A` (panels `#0A1216`,
> hairlines `#16352A`, text `#C6F6D9` / muted `#5E9C7C`), cyan `#5CE1FF` for link status, amber/red for warn/error;
> light = green-on-paper printout (`#00894A` on `#E6EFE9`). Same rule as before: the accent means *simulated* only.
> Additions: scanline overlay, 72 px HUD grid over the map, corner ticks on panels, uppercase tracked tabs, `›` prompt in
> search, glow on live coordinates and the primary button. The pin is a targeting reticle; the bold moment is now a
> lock-on (reticle spins in from 2.2x, square rings ripple) at the end of the arc. Map: Mapbox `dark-v11` recoloured
> layer by layer when `VITE_MAPBOX_TOKEN` is set, else OpenFreeMap with the same palette. Logo recoloured to match.
> The original direction is kept below for reference.

Started from UI UX Pro Max (`search.py "desktop utility map GPS location tool dark" --design-system`; raw output kept in
`generator-output.md`), then revised. See "What changed" below.

## Identity: the nautical chart
Paper charts print the things you navigate by (routes, buoys, warnings) as a **magenta overprint** on top of
the base map. SpoofNow does the same: the base map and chrome are quiet chart colours, and **magenta means
"simulated"**: the fake pin, the route, and the one button that makes it happen. Your real position is never magenta.

**The bold element: the change-location moment.** When the location changes, the map flies to the spot, a thin
magenta arc is drawn from where the phone was to where it is now, the pin drops onto the end of it, and three
contour rings ripple out once. Nothing else in the app animates for show.

## Colours
| Name | Dark (default) | Light | Use |
|---|---|---|---|
| Deep sounding | `#0E1A1F` | `#E6ECEB` (chart paper) | app background, water on the map |
| Shoal | `#15252B` | `#F7F8F5` | sidebar, land on the map |
| Contour | `#2B4148` | `#C5D0CF` | hairlines, borders, roads |
| Chart ink | `#DCE6E4` / muted `#93A7A9` | `#13252B` / muted `#4D6166` | text |
| Overprint magenta | `#E0479E` (text on it: `#0E1A1F`) | `#B8237A` (text on it: `#FFFFFF`) | simulated pin, route, primary action, focus ring |

Functional only (never decorative): ready `#5BBF95` / `#1F7A55`, warning `#E8A33D` / `#8A5A00`, error `#F07A6E` / `#B3261E`.
Contrast: ink on deep sounding 13:1; muted 6.6:1; magenta on deep sounding 4.7:1; white on light magenta 6.2:1.

## Type
**Barlow** (body, UI) and **Barlow Semi Condensed** (place names, headings). Barlow is drawn from the
signs on California highways, so it reads as wayfinding, not as a "tech" font. One family, two widths, bundled locally.
Coordinates use Barlow with **tabular figures**, not a monospace font.

| Step | Size / line | Font, weight | Used for |
|---|---|---|---|
| Display | 28 / 32 | Semi Condensed 600, tabular | current coordinates |
| Title | 20 / 26 | Semi Condensed 600 | selected place name |
| Body | 15 / 22 | Barlow 400 | lists, descriptions |
| Label | 13 / 18 | Barlow 500 | field labels, tabs, buttons (sentence case) |
| Small | 12 / 16 | Barlow 400, tabular | secondary coordinates, timestamps |

## Wireframes
Main screen (Location tab):
```
+-----------------------------------------------------------------------------------+
| [ Search places or paste coordinates           ⌘K ]                               |
|+---------------------------+                                                      |
|| Location  Route  Saved  History                                                  |
||---------------------------|                  map (full window, chart style)      |
|| Shibuya Crossing          |                                                      |
|| Tokyo, Japan              |                         ◉  magenta pin               |
||                           |                        ╱                             |
|| 35.65952, 139.70050       |                      ╱  arc from the last spot       |
|| [Save place]  [Copy]      |                                                      |
||                           |                                                      |
|| [ Change location     ⌘↵ ]|  the only filled magenta control                     |
|| Restore real location     |                                                      |
||---------------------------|                                                      |
|| ● Alex's iPhone           |                                                      |
||   iOS 18.2, USB, ready    |                                                      |
|+---------------------------+                                         [+][-]       |
+-----------------------------------------------------------------------------------+
```
Route mode (playing):
```
+-----------------------------------------------------------------------------------+
| [ Search to add a stop                         ⌘K ]                               |
|+---------------------------+                                                      |
|| Location  Route  Saved  History        ●──────────────○ magenta route line       |
||---------------------------|        A    \       ◉ moving pin                      |
|| Stops                     |              \     /                                 |
||  A  Union Square       ✕  |               ●───●  B                               |
||  B  Washington Sq Park ✕  |                                                      |
||  (search or click map to add a stop)                                             |
||                           |                                                      |
|| Walk | Cycle | Drive      |  segmented control                                   |
|| Speed  ━━━━●━━━━  5 km/h  |                                                      |
|| [ ] Loop   [ ] Jitter     |                                                      |
||                           |                                                      |
|| 1.2 of 3.4 km, 14 min left|                                                      |
|| ▬▬▬▬▬▬▬▬░░░░░░░░░░░░░░░░  |                                                      |
|| [ Pause ]   Stop          |                                                      |
||---------------------------|                                                      |
|| ● Alex's iPhone ...       |                                                      |
|+---------------------------+                                                      |
+-----------------------------------------------------------------------------------+
```
Below 760 px wide the sidebar becomes a bottom sheet over the map; the search stays on top.

## Principles
1. **The map is the interface.** Chrome is flat and thin: hairline borders, no card shadows, no gradients. One panel floats; everything else is rows.
2. **Magenta means simulated.** It marks only the fake location, the route and the action that sets them. If something is magenta, the phone believes it.
3. **Say where you are in numbers.** The current coordinates are always on screen, in tabular figures, one click to copy.

## What changed from the generator, and why
- Orange `#EA580C` + green on navy → chart colours with a magenta overprint. The magenta comes from real nautical charts and is held to one meaning, so it doesn't read as "dark UI plus one neon accent".
- Inter → Barlow / Barlow Semi Condensed, for the road-sign connection.
- All four font matches were monospace → tabular figures in Barlow, for the coordinates only.
- "Hero + testimonials + CTA" pattern dropped: this is a tool window, not a landing page.
- Glow effects dropped. Panels use 1 px Contour borders, not shadows; lists are divided rows, not identical cards.
- Checked against the other defaults: no all-caps eyebrow labels, no "A · B · C" meta strings (device status is two lines),
  no arrows on buttons, no 01/02/03 markers (route stops use A, B, C because stops really are in order).
- Light mode is cool chart paper, not cream.

## Motion
- Location change (the bold moment), about 1.4 s: fly to the spot (900 ms), arc draws (500 ms, starts 300 ms in), pin drops (180 ms), rings ripple (700 ms).
- Confirmations only: a toast on Change location / Save place / Restore; Copy shows "Copied".
- `prefers-reduced-motion`: jump instead of flying, no arc animation, no rings; toasts fade.

## Logo
**Logo (rev 2):** wireframe globe with a phosphor reticle locked onto one spot (concept 5 in `brand/concepts/`).
dashed arc. App icon: the same mark on Deep sounding with faint contour lines.
