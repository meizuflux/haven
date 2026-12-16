export type Coordinate = { latitude: number; longitude: number }

export const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value)

export function validLatitude(value: unknown): value is number {
  return isFiniteNumber(value) && value >= -90 && value <= 90
}

export function validLongitude(value: unknown): value is number {
  return isFiniteNumber(value) && value >= -180 && value <= 180
}

/** True only for finite coordinates inside the valid latitude/longitude ranges. */
export function isValidCoordinate(latitude: unknown, longitude: unknown): boolean {
  return validLatitude(latitude) && validLongitude(longitude)
}

export function validLocation(value: unknown): value is Coordinate {
  if (typeof value !== 'object' || value === null) return false
  const { latitude, longitude } = value as { latitude?: unknown; longitude?: unknown }
  return isValidCoordinate(latitude, longitude)
}

/** Return a Leaflet-safe [lat, lng] tuple, or null for a missing/invalid point. */
export function validPoint(latitude: unknown, longitude: unknown): [number, number] | null {
  return isValidCoordinate(latitude, longitude) ? [latitude as number, longitude as number] : null
}
