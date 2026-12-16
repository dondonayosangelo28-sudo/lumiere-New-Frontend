export type VenueLocation = {
  latitude: number
  longitude: number
  name?: string
  address?: string
}

export const DEFAULT_WAREHOUSE_LOCATION: VenueLocation & { label: string } = {
  label: "Cbphil Manufacturing Corporation — F24R+GGF, Fila Dr, Parañaque, 7001 Metro Manila",
  name: "Cbphil Manufacturing Corporation",
  address: "F24R+GGF, Fila Dr, Parañaque, 7001 Metro Manila",
  latitude: 14.456313,
  longitude: 121.041297,
}

export const SEED_EVENT_VENUE_LOCATIONS: Record<string, VenueLocation> = {
  "evt-angelo-22": {
    latitude: 14.554729,
    longitude: 121.024445,
    name: "Metro Manila function hall",
    address: "Ayala Center, Makati, Metro Manila",
  },
  "evt-silky-23": {
    latitude: 14.419582,
    longitude: 121.038914,
    name: "Alabang garden pavilion",
    address: "Filinvest City, Alabang, Muntinlupa",
  },
  "evt-shunrenn-22": {
    latitude: 14.633185,
    longitude: 121.036512,
    name: "Quezon City events loft",
    address: "Tomas Morato Ave, Quezon City, Metro Manila",
  },
  "evt-alexia-23": {
    latitude: 14.551521,
    longitude: 121.022189,
    name: "Makati ballroom",
    address: "Makati Ave, Makati, Metro Manila",
  },
}

export function isVenueLocation(value: VenueLocation | null | undefined): value is VenueLocation {
  return Boolean(
    value &&
    Number.isFinite(value.latitude) &&
    Math.abs(value.latitude) <= 85.051129 &&
    Number.isFinite(value.longitude) &&
    Math.abs(value.longitude) <= 180,
  )
}

export function venueMapUrl({ latitude, longitude }: VenueLocation) {
  return `https://www.openstreetmap.org/?mlat=${latitude}&mlon=${longitude}#map=17/${latitude}/${longitude}`
}
