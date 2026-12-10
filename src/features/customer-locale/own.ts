/** A map's own entry for a key that came from outside (a route's status, a stored code): never an inherited property. */
export function own<T>(map: Record<string, T>, key: string | null | undefined): T | undefined {
  return key != null && Object.hasOwn(map, key) ? map[key] : undefined;
}
