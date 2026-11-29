/** SGN-02 (235) ב: documents for signature whose record was deleted (settings; owners, admins and managers by role). */
export const detachedSignatureDocumentsPath = (orgId: string) => `/o/${orgId}/settings/deleted-customer-documents`;

/** SGN-05 (536) א: a document's place on its record's card ("מסמכים לחתימה"), the target of the timeline's link. */
export const signatureDocAnchor = (docId: string) => `signature-doc-${docId}`;
