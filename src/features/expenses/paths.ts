// EXP-01..03: the expenses screens
export const expensesPath = (orgId: string, month?: string) => `/o/${orgId}/expenses${month ? `?month=${month}` : ""}`;
export const expenseProfitPath = (orgId: string) => `/o/${orgId}/expenses/profit`;
export const accountantMonthExportPath = (orgId: string, month: string) => `/o/${orgId}/expenses/export?month=${month}`;
