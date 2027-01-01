// FLD-13: the pages of custom objects. Kept here rather than in src/lib/paths.ts (shared); the lead may move them there.
export const customObjectsSettingsPath = (orgId: string) => `/o/${orgId}/settings/custom-objects`;
export const customObjectsPath = (orgId: string) => `/o/${orgId}/objects`;
export const customObjectListPath = (orgId: string, typeId: string, options: { q?: string; page?: number } = {}) => {
  const query = new URLSearchParams();
  if (options.q) query.set("q", options.q);
  if (options.page && options.page > 1) query.set("page", String(options.page));
  const text = query.toString();
  return `/o/${orgId}/objects/${typeId}${text ? `?${text}` : ""}`;
};
export const newCustomObjectRecordPath = (orgId: string, typeId: string, link: { contactId?: string; dealId?: string } = {}) => {
  const query = new URLSearchParams();
  if (link.contactId) query.set("contact", link.contactId);
  if (link.dealId) query.set("deal", link.dealId);
  const text = query.toString();
  return `/o/${orgId}/objects/${typeId}/new${text ? `?${text}` : ""}`;
};
export const customObjectRecordPath = (orgId: string, typeId: string, recordId: string) => `/o/${orgId}/objects/${typeId}/${recordId}`;
/** The fields of a type, on the shared custom-fields settings page. */
export const customObjectFieldsPath = (orgId: string, typeId: string) => `/o/${orgId}/settings/fields?object=custom:${typeId}`;
