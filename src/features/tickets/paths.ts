/** TKT-01: the tickets list, one ticket, a new ticket and the support settings. */
export const ticketsPath = (orgId: string) => `/o/${orgId}/tickets`;
export const ticketPath = (orgId: string, ticketId: string) => `/o/${orgId}/tickets/${ticketId}`;
export const newTicketPath = (orgId: string) => `/o/${orgId}/tickets/new`;
export const ticketSettingsPath = (orgId: string) => `/o/${orgId}/settings/tickets`;
