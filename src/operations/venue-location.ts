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
