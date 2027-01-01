/** FSM-01 / FSM-02: the assets and service calls screens. */
export const assetsPath = (orgId: string) => `/o/${orgId}/assets`;
export const assetPath = (orgId: string, assetId: string) => `/o/${orgId}/assets/${assetId}`;

export type FieldServiceSubject = { kind: "contact" | "company" | "deal"; id: string };

/** A new asset, prefilled with the record it is opened from. */
export function newAssetPath(orgId: string, subject?: FieldServiceSubject): string {
  return subject ? `/o/${orgId}/assets/new?${subject.kind}=${subject.id}` : `/o/${orgId}/assets/new`;
}

