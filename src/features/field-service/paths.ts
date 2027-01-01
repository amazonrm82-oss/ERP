/** FSM-01 / FSM-02: the assets and service calls screens. */
export const assetsPath = (orgId: string) => `/o/${orgId}/assets`;
export const assetPath = (orgId: string, assetId: string) => `/o/${orgId}/assets/${assetId}`;

export type FieldServiceSubject = { kind: "contact" | "company" | "deal"; id: string };

/** A new asset, prefilled with the record it is opened from. */
export function newAssetPath(orgId: string, subject?: FieldServiceSubject): string {
  return subject ? `/o/${orgId}/assets/new?${subject.kind}=${subject.id}` : `/o/${orgId}/assets/new`;
}

export const serviceCallsPath = (orgId: string) => `/o/${orgId}/service-calls`;
export const serviceCallPath = (orgId: string, callId: string) => `/o/${orgId}/service-calls/${callId}`;
export const fieldServiceSettingsPath = (orgId: string) => `/o/${orgId}/settings/field-service`;

export type ServiceCallFrom = FieldServiceSubject | { kind: "ticket" | "asset"; id: string };

/** A new service call, prefilled with what it is opened from (a ticket, a deal, an asset, a contact or a company). */
export function newServiceCallPath(orgId: string, from?: ServiceCallFrom): string {
  return from ? `/o/${orgId}/service-calls/new?${from.kind}=${from.id}` : `/o/${orgId}/service-calls/new`;
}
