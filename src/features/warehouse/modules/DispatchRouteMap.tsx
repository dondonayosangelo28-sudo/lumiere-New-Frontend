import { useEffect, useMemo, useRef, useState } from "react"
import { Expand, MapPin, Warehouse } from "lucide-react"
import type { TransformStyleFunction } from "maplibre-gl"
import { Map, MapControls, MapMarker, MapRoute, MarkerContent, RouteProgress, useMap } from "../../../components/ui/map"
import type { DispatchBatchDirection } from "../../../operations/types"
import { DEFAULT_WAREHOUSE_LOCATION, venueMapUrl, type VenueLocation } from "../../../operations/venue-location"
import { fernbrookRouteBounds, fernbrookRoutes, fernbrookStops, hasFernbrookSampleRoute } from "./fernbrook-sample-route"

const applyDispatchMapPalette: TransformStyleFunction = (_, style) => {
  if (typeof document !== "undefined" && !document.documentElement.classList.contains("dark")) {
    return style
  }
  return {
    ...style,
    layers: style.layers.map((layer) => {
      if (layer.type === "background") {
        return { ...layer, paint: { ...layer.paint, "background-color": "#111111" } }
      }
      if (layer.type === "fill" && layer["source-layer"] === "water") {
        return { ...layer, paint: { ...layer.paint, "fill-color": "#242424", "fill-outline-color": "#292929" } }
      }
      if (layer.type === "line" && (layer["source-layer"] === "water" || layer["source-layer"] === "waterway")) {
        return { ...layer, paint: { ...layer.paint, "line-color": "#303030" } }
      }
      return layer
    }),
  }
}

function useDocumentDarkTheme() {
  const [isDark, setIsDark] = useState(() =>
    typeof document !== "undefined" ? document.documentElement.classList.contains("dark") : true,
  )

  useEffect(() => {
    if (typeof document === "undefined") return
    const sync = () => setIsDark(document.documentElement.classList.contains("dark"))
    sync()
    const observer = new MutationObserver(sync)
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class"],
    })
    return () => observer.disconnect()
  }, [])

  return isDark
}

const fitOptions = { padding: { top: 27, left: 24, right: 54, bottom: 64 }, duration: 0, maxZoom: 15 }

function FitRouteControl({
  bounds,
  hasRoute,
  isDemo,
  venue,
}: {
  bounds?: [[number, number], [number, number]]
  hasRoute: boolean
  isDemo: boolean
  venue: { longitude: number; latitude: number }
}) {
  const { map } = useMap()
  const label = hasRoute
    ? isDemo
      ? "Fit demo route"
      : "Fit route"
    : bounds
      ? "Fit warehouse and venue"
      : "Recenter venue pin"
  return (
    <button
      className="dispatch-route-fit"
      type="button"
      title={label}
      aria-label={label}
      onClick={() => {
        if (bounds) {
          map?.fitBounds(bounds, fitOptions)
        } else {
          map?.flyTo({ center: [venue.longitude, venue.latitude], zoom: 15, duration: 0 })
        }
      }}
    >
      <Expand size={14} aria-hidden="true" />
    </button>
  )
}

function FitBoundsOnChange({
  bounds,
  fitKey,
}: {
  bounds?: [[number, number], [number, number]]
  fitKey: string
}) {
  const { map } = useMap()
  const lastFittedKeyRef = useRef<string | null>(null)

  useEffect(() => {
    if (!map || !bounds) return
    if (lastFittedKeyRef.current === fitKey) return
    const apply = () => {
      lastFittedKeyRef.current = fitKey
      map.fitBounds(bounds, fitOptions)
    }
    if (map.isStyleLoaded()) {
      apply()
    } else {
      map.once("load", apply)
      return () => {
        map.off("load", apply)
      }
    }
  }, [map, bounds, fitKey])

  return null
}

type Bounds = [[number, number], [number, number]]

function computeBounds(points: [number, number][]): Bounds | undefined {
  if (!points.length) return undefined
  let minLng = Infinity
  let minLat = Infinity
  let maxLng = -Infinity
  let maxLat = -Infinity
  for (const [lng, lat] of points) {
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) continue
    if (lng < minLng) minLng = lng
    if (lat < minLat) minLat = lat
    if (lng > maxLng) maxLng = lng
    if (lat > maxLat) maxLat = lat
  }
  if (!Number.isFinite(minLng)) return undefined
  return [
    [minLng, minLat],
    [maxLng, maxLat],
  ]
}

const osrmRouteCache = new globalThis.Map<string, [number, number][]>()

function CollapseAttributionOnOpen() {
  const { map } = useMap()

  useEffect(() => {
    if (!map) return
    const collapse = () => {
      const container = map.getContainer()
      const attrib = container.querySelector<HTMLElement>(".maplibregl-ctrl-attrib")
      if (!attrib) return
      attrib.classList.add("maplibregl-compact")
      attrib.classList.remove("maplibregl-compact-show")
      if (attrib instanceof HTMLDetailsElement) {
        attrib.open = false
      } else {
        attrib.removeAttribute("open")
      }
    }
    collapse()
    map.once("load", collapse)
    return () => {
      map.off("load", collapse)
    }
  }, [map])

  return null
}

const DISPATCH_ROUTE_COLORS = {
  light: "#ac481d",
  dark: "#f48a52",
} as const

const ROUTE_DRAW_DURATION_MS = 900

function prefersReducedMotion() {
  return typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
}

function DispatchRouteLine({
  coordinates,
  isDark,
  animationKey,
}: {
  coordinates: [number, number][]
  isDark: boolean
  animationKey: string
}) {
  const { isLoaded } = useMap()
  const [reducedMotion, setReducedMotion] = useState(prefersReducedMotion)
  const [progress, setProgress] = useState(() => (prefersReducedMotion() ? 1 : 0))

  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)")
    const sync = () => {
      const reduced = mq.matches
      setReducedMotion(reduced)
      if (reduced) setProgress(1)
    }
    sync()
    mq.addEventListener("change", sync)
    return () => mq.removeEventListener("change", sync)
  }, [])

  useEffect(() => {
    if (reducedMotion) {
      setProgress(1)
      return
    }
    if (!isLoaded) {
      setProgress(0)
      return
    }

    let rafId = 0
    let startTime: number | null = null
    setProgress(0)

    const tick = (now: number) => {
      if (startTime === null) startTime = now
      const elapsed = now - startTime
      const t = Math.min(1, elapsed / ROUTE_DRAW_DURATION_MS)
      const eased = 1 - Math.pow(1 - t, 3)
      setProgress(eased)
      if (t < 1) {
        rafId = requestAnimationFrame(tick)
      }
    }

    rafId = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(rafId)
  }, [animationKey, isLoaded, reducedMotion])

  const routeColor = isDark ? DISPATCH_ROUTE_COLORS.dark : DISPATCH_ROUTE_COLORS.light

  return (
    <MapRoute
      coordinates={coordinates}
      color={routeColor}
      width={4}
      opacity={0}
      progress={progress}
      interactive={false}
    >
      <RouteProgress color={routeColor} width={4} opacity={0.95} />
    </MapRoute>
  )
}

export default function DispatchRouteMap({
  direction,
  venuePin,
  eventKey,
}: {
  direction: DispatchBatchDirection
  venuePin?: VenueLocation & { label: string }
  eventKey?: string
}) {
  const isDark = useDocumentDarkTheme()
  const { coordinates: sampleCoordinates } = fernbrookRoutes[direction]
  const venue = venuePin ?? fernbrookStops.venue
  const isDemo = !venuePin
  const matchesFernbrookRoute =
    Boolean(venuePin) &&
    hasFernbrookSampleRoute(venuePin?.label ?? "") &&
    Math.abs((venuePin?.latitude ?? 0) - fernbrookStops.venue.latitude) < 0.05 &&
    Math.abs((venuePin?.longitude ?? 0) - fernbrookStops.venue.longitude) < 0.05
  const useSampleRoute = isDemo || matchesFernbrookRoute
  const warehouse = useSampleRoute ? fernbrookStops.warehouse : DEFAULT_WAREHOUSE_LOCATION
  const hasWarehouse = Boolean(
    warehouse && Number.isFinite(warehouse.longitude) && Number.isFinite(warehouse.latitude),
  )

  const [fetchedRoute, setFetchedRoute] = useState<{
    key: string
    coordinates: [number, number][] | null
  } | null>(null)

  const origin = direction === "outbound" ? warehouse : venue
  const destination = direction === "outbound" ? venue : warehouse
  const routeKey =
    !useSampleRoute && hasWarehouse
      ? `${origin.longitude},${origin.latitude}->${destination.longitude},${destination.latitude}`
      : ""

  useEffect(() => {
    if (!routeKey) return
    const cached = osrmRouteCache.get(routeKey)
    if (cached) {
      setFetchedRoute({ key: routeKey, coordinates: cached })
      return
    }
    const controller = new AbortController()
    const url = `https://router.project-osrm.org/route/v1/driving/${origin.longitude},${origin.latitude};${destination.longitude},${destination.latitude}?overview=full&geometries=geojson`
    fetch(url, { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error("Route request failed"))))
      .then((data: { code?: string; routes?: { geometry?: { coordinates?: [number, number][] } }[] }) => {
        const coords = data?.code === "Ok" ? data.routes?.[0]?.geometry?.coordinates : undefined
        if (Array.isArray(coords) && coords.length >= 2) {
          osrmRouteCache.set(routeKey, coords)
          setFetchedRoute({ key: routeKey, coordinates: coords })
        } else {
          setFetchedRoute({ key: routeKey, coordinates: null })
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setFetchedRoute({ key: routeKey, coordinates: null })
        }
      })
    return () => controller.abort()
  }, [routeKey, origin.longitude, origin.latitude, destination.longitude, destination.latitude])

  const activeRouteCoords = useSampleRoute
    ? sampleCoordinates
    : fetchedRoute?.key === routeKey
      ? fetchedRoute.coordinates
      : null

  const hasRoute = Boolean(activeRouteCoords && activeRouteCoords.length >= 2)
  const warehouseToVenueCoords = useMemo(() => {
    if (!activeRouteCoords || activeRouteCoords.length < 2) return null
    return direction === "return" ? [...activeRouteCoords].reverse() : activeRouteCoords
  }, [activeRouteCoords, direction])
  const routeAnimationKey = `${direction}:${routeKey || "sample"}:${venue.longitude},${venue.latitude}:${venue.label}`
  const routeUnavailable =
    !useSampleRoute &&
    (!hasWarehouse || (fetchedRoute?.key === routeKey && fetchedRoute.coordinates === null))

  const bounds = useMemo<Bounds | undefined>(() => {
    if (useSampleRoute) return fernbrookRouteBounds
    if (activeRouteCoords && activeRouteCoords.length >= 2) {
      return computeBounds([
        ...activeRouteCoords,
        ...(hasWarehouse ? [[warehouse.longitude, warehouse.latitude] as [number, number]] : []),
        [venue.longitude, venue.latitude],
      ])
    }
    if (hasWarehouse) {
      return computeBounds([
        [warehouse.longitude, warehouse.latitude],
        [venue.longitude, venue.latitude],
      ])
    }
    return undefined
  }, [useSampleRoute, activeRouteCoords, hasWarehouse, warehouse.longitude, warehouse.latitude, venue.longitude, venue.latitude])

  const fitKey = eventKey ?? `${venue.longitude},${venue.latitude},${venue.label}`

  return (
    <Map
      theme={isDark ? "dark" : "light"}
      transformStyle={applyDispatchMapPalette}
      bounds={bounds}
      center={bounds ? undefined : [venue.longitude, venue.latitude]}
      zoom={bounds ? undefined : 15}
      fitBoundsOptions={fitOptions}
      scrollZoom={false}
      cooperativeGestures
      dragRotate={false}
      touchPitch={false}
      maxZoom={17}
    >
      {hasRoute && warehouseToVenueCoords && (
        <DispatchRouteLine
          coordinates={warehouseToVenueCoords}
          isDark={isDark}
          animationKey={routeAnimationKey}
        />
      )}
      {(useSampleRoute || hasWarehouse) && (
        <MapMarker longitude={warehouse.longitude} latitude={warehouse.latitude}>
          <MarkerContent>
            <span className="dispatch-route-marker" data-stop="warehouse" title={warehouse.label}>
              <Warehouse size={13} aria-hidden="true" />
            </span>
          </MarkerContent>
        </MapMarker>
      )}
      <MapMarker longitude={venue.longitude} latitude={venue.latitude}>
        <MarkerContent>
          {venuePin ? (
            <a
              className="dispatch-route-marker"
              data-stop="venue"
              href={venueMapUrl(venuePin)}
              target="_blank"
              rel="noreferrer"
              title={venue.label}
              aria-label={"Open pinned venue on map: " + venue.label}
            >
              <MapPin size={13} aria-hidden="true" />
            </a>
          ) : (
            <span className="dispatch-route-marker" data-stop="venue" title={venue.label}>
              <MapPin size={13} aria-hidden="true" />
            </span>
          )}
        </MarkerContent>
      </MapMarker>
      <MapControls position="top-right" />
      <FitRouteControl bounds={bounds} hasRoute={hasRoute} isDemo={isDemo} venue={venue} />
      <FitBoundsOnChange bounds={bounds} fitKey={fitKey} />
      <CollapseAttributionOnOpen />
      {routeUnavailable && (
        <p className="dispatch-route-status" role="status">
          Route unavailable
        </p>
      )}
    </Map>
  )
}
