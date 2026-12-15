import type { ConversationKind } from "./model";

/** MSG-07: the conversation inbox. */
export const inboxPath = (orgId: string) => `/o/${orgId}/inbox`;

/** MSG-07: one conversation (a lead's or a contact's messages). */
export const conversationPath = (orgId: string, kind: ConversationKind, recordId: string) => `/o/${orgId}/inbox/${kind}/${recordId}`;
