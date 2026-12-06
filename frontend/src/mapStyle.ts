import type { Map as MlMap, StyleSpecification } from "maplibre-gl"

// The base map is drawn in chart colours: water is the deep sounding, land the shoal, roads are contours.
// Vector tiles: OpenFreeMap (OpenMapTiles schema, no key). Magenta never appears here; it is for simulated things.

export interface Palette { water: string; land: string; park: string; building: string; road: string; roadMajor: string; casing: string; label: string; labelHalo: string; boundary: string }

export const palettes: Record<"dark" | "light", Palette> = {
  dark: { water: "#0B1519", land: "#15252B", park: "#18302F", building: "#1C2F36", road: "#2B4148", roadMajor: "#3A535B", casing: "#0E1A1F", label: "#93A7A9", labelHalo: "#0E1A1F", boundary: "#4A6168" },
  light: { water: "#C9D8DA", land: "#F7F8F5", park: "#E4ECDF", building: "#E9ECE7", road: "#FFFFFF", roadMajor: "#FFFFFF", casing: "#C5D0CF", label: "#4D6166", labelHalo: "#F7F8F5", boundary: "#9AAAAC" },
}

const roadWidth = (base: number) => ["interpolate", ["exponential", 1.5], ["zoom"], 6, base * 0.3, 12, base, 18, base * 8] as any

export function buildStyle(p: Palette): StyleSpecification {
  const font = ["Noto Sans Regular"]
  return {
    version: 8,
    glyphs: "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf",
    sources: { omt: { type: "vector", url: "https://tiles.openfreemap.org/planet" } },
    layers: [
      { id: "land", type: "background", paint: { "background-color": p.land } },
      { id: "park", type: "fill", source: "omt", "source-layer": "park", paint: { "fill-color": p.park } },
      { id: "landcover-wood", type: "fill", source: "omt", "source-layer": "landcover", filter: ["in", ["get", "class"], ["literal", ["wood", "grass"]]], paint: { "fill-color": p.park, "fill-opacity": 0.6 } },
      { id: "water", type: "fill", source: "omt", "source-layer": "water", paint: { "fill-color": p.water } },
      { id: "waterway", type: "line", source: "omt", "source-layer": "waterway", paint: { "line-color": p.water, "line-width": 1.2 } },
      { id: "building", type: "fill", source: "omt", "source-layer": "building", minzoom: 14, paint: { "fill-color": p.building, "fill-outline-color": p.road } },
      { id: "boundary", type: "line", source: "omt", "source-layer": "boundary", filter: ["<=", ["get", "admin_level"], 4], paint: { "line-color": p.boundary, "line-width": 1, "line-dasharray": [3, 2] } },
      { id: "road-casing", type: "line", source: "omt", "source-layer": "transportation", filter: ["in", ["get", "class"], ["literal", ["motorway", "trunk", "primary"]]], layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": p.casing, "line-width": roadWidth(2.2), "line-gap-width": 0 } },
      { id: "road-minor", type: "line", source: "omt", "source-layer": "transportation", filter: ["in", ["get", "class"], ["literal", ["minor", "service", "tertiary", "secondary"]]], minzoom: 11, layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": p.road, "line-width": roadWidth(1) } },
      { id: "road-path", type: "line", source: "omt", "source-layer": "transportation", filter: ["in", ["get", "class"], ["literal", ["path", "track"]]], minzoom: 14, paint: { "line-color": p.road, "line-width": 1, "line-dasharray": [2, 2] } },
      { id: "road-major", type: "line", source: "omt", "source-layer": "transportation", filter: ["in", ["get", "class"], ["literal", ["motorway", "trunk", "primary"]]], layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": p.roadMajor, "line-width": roadWidth(1.6) } },
      { id: "rail", type: "line", source: "omt", "source-layer": "transportation", filter: ["==", ["get", "class"], "rail"], minzoom: 10, paint: { "line-color": p.boundary, "line-width": 1, "line-dasharray": [4, 3] } },
      { id: "road-label", type: "symbol", source: "omt", "source-layer": "transportation_name", minzoom: 14, layout: { "symbol-placement": "line", "text-field": ["coalesce", ["get", "name:latin"], ["get", "name"]], "text-font": font, "text-size": 11 }, paint: { "text-color": p.label, "text-halo-color": p.labelHalo, "text-halo-width": 1.5 } },
      { id: "water-label", type: "symbol", source: "omt", "source-layer": "water_name", layout: { "text-field": ["coalesce", ["get", "name:latin"], ["get", "name"]], "text-font": ["Noto Sans Italic"], "text-size": 12, "text-letter-spacing": 0.1 }, paint: { "text-color": p.label, "text-halo-color": p.labelHalo, "text-halo-width": 1 } },
      { id: "place-label", type: "symbol", source: "omt", "source-layer": "place", filter: ["in", ["get", "class"], ["literal", ["city", "town", "village", "suburb", "neighbourhood", "country", "state"]]], layout: { "text-field": ["coalesce", ["get", "name:latin"], ["get", "name"]], "text-font": font, "text-size": ["match", ["get", "class"], "country", 14, "city", 14, "state", 12, 12], "text-max-width": 8 }, paint: { "text-color": p.label, "text-halo-color": p.labelHalo, "text-halo-width": 1.5 } },
    ],
  }
}

/** Recolour the base layers in place, keeping SpoofNow's own route/arc layers. */
export function applyPalette(map: MlMap, p: Palette) {
  for (const layer of buildStyle(p).layers) {
    if (!map.getLayer(layer.id) || !("paint" in layer) || !layer.paint) continue
    for (const [k, v] of Object.entries(layer.paint)) map.setPaintProperty(layer.id, k as any, v)
  }
}
