/** TKT-04: the internal knowledge base. */
export const knowledgeBasePath = (orgId: string) => `/o/${orgId}/knowledge`;
export const kbArticlePath = (orgId: string, articleId: string) => `/o/${orgId}/knowledge/${articleId}`;
export const newKbArticlePath = (orgId: string) => `/o/${orgId}/knowledge/new`;
export const kbArticleEditPath = (orgId: string, articleId: string) => `/o/${orgId}/knowledge/${articleId}/edit`;
