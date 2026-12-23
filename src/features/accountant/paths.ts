// CHN-03: the accountant's area (outside any business's frame) and the owner's settings page.
export const accountantHomePath = "/accountant";
export const accountantOrgPath = (orgId: string, query: Record<string, string> = {}) => {
  const search = new URLSearchParams(query).toString();
  return `/accountant/${orgId}${search ? `?${search}` : ""}`;
};
export const accountantExportPath = (orgId: string, query: Record<string, string>) =>
  `/accountant/${orgId}/export?${new URLSearchParams(query).toString()}`;
export const accountantFilePath = (orgId: string, fileId: string) => `/accountant/${orgId}/files/${fileId}`;
export const accountantSettingsPath = (orgId: string) => `/o/${orgId}/settings/accountant`;
