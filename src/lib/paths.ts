// Route helpers, so URLs are built in one place.

export const paths = {
  // the public landing page (LND-01); the app itself starts at `home`
  landing: "/",
  // LND-20 v2: every capability, from the landing catalog (public)
  features: "/features",
  // WEB-01: the public "about" page (static)
  about: "/about",
  // WEB-06: the public status page (OPS-05's health check, shown to people)
  status: "/status",
  // API-06: the public developer documentation of the REST API, and its OpenAPI document
  developers: "/developers",
  developersOpenApi: "/developers/openapi.json",
  // VRT-02: a marketing page per industry kit (public)
  industry: (kit: string) => `/industries/${kit}`,
  // the price list's own page (issue 31, 1.3, owner (1089) א); the home page keeps a short one at /#pricing
  pricing: "/pricing",
  // the home page's contact form (LND-20 v3, #contact); issue 31 (1.6)
  contactForm: "/#contact",
  home: "/app",
  login: "/login",
  loginMfa: "/login/mfa",
  forgotPassword: "/forgot-password",
  resetPassword: "/reset-password",
  signup: "/signup",
  onboarding: "/onboarding",
  help: "/help",
  // WEB-07: the public blog and guides (static, from docs/blog/)
  blog: "/blog",
  blogPost: (slug: string) => `/blog/${slug}`,
  helpArticle: (slug: string) => `/help/${slug}`,
  legal: (doc: string) => `/legal/${doc}`,
  agreement: "/agreement",
  agreementSigned: "/agreement/signed",
  org: (orgId: string) => `/o/${orgId}`,
  // BIL-09: the one screen of a business closed until payment
  orgSuspended: (orgId: string) => `/o/${orgId}/suspended`,
  // the setup wizard after a business is created (USR-03); no step = where the business stopped
  setup: (orgId: string, step?: number) => `/o/${orgId}/setup${step ? `?step=${step}` : ""}`,
  leads: (orgId: string) => `/o/${orgId}/leads`,
  leadsWaiting: (orgId: string) => `/o/${orgId}/leads/waiting`,
  leadNew: (orgId: string) => `/o/${orgId}/leads/new`,
  lead: (orgId: string, leadId: string) => `/o/${orgId}/leads/${leadId}`,
  // SPD-01: the short screen a new-lead push opens (call, WhatsApp, "I took it")
  leadRespond: (orgId: string, leadId: string, act?: "call" | "whatsapp") =>
    `/o/${orgId}/leads/${leadId}/respond${act ? `?do=${act}` : ""}`,
  // SPD-01: "I took it" from the push itself (the service worker posts here with the user's cookies)
  leadTake: (orgId: string, leadId: string) => `/o/${orgId}/leads/${leadId}/take`,
  contacts: (orgId: string) => `/o/${orgId}/contacts`,
  contactNew: (orgId: string) => `/o/${orgId}/contacts/new`,
  contact: (orgId: string, contactId: string) => `/o/${orgId}/contacts/${contactId}`,
  companies: (orgId: string) => `/o/${orgId}/companies`,
  companyNew: (orgId: string) => `/o/${orgId}/companies/new`,
  company: (orgId: string, companyId: string) => `/o/${orgId}/companies/${companyId}`,
  deals: (orgId: string) => `/o/${orgId}/deals`,
  dealNew: (orgId: string) => `/o/${orgId}/deals/new`,
  deal: (orgId: string, dealId: string) => `/o/${orgId}/deals/${dealId}`,
  // MNY-05: the weekly pipeline cleanup (owner=me: the user's own deals)
  dealsCleanup: (orgId: string, owner?: "me" | "all") => `/o/${orgId}/deals/cleanup${owner ? `?owner=${owner}` : ""}`,
  vcard: (orgId: string, kind: "lead" | "contact", id: string) => `/o/${orgId}/vcard/${kind}/${id}`,
  // PRV-02: everything about one person, one ZIP (owners and admins)
  personExport: (orgId: string, kind: "lead" | "contact", id: string) => `/o/${orgId}/privacy-export/${kind}/${id}`,
  tasks: (orgId: string) => `/o/${orgId}/tasks`,
  // the tasks list with the "new task" form open and focused (REC-08)
  taskNew: (orgId: string) => `/o/${orgId}/tasks?new=1`,
  notifications: (orgId: string) => `/o/${orgId}/notifications`,
  file: (orgId: string, fileId: string) => `/o/${orgId}/files/${fileId}`,
  merge: (orgId: string, type: string, keep: string, merge?: string) =>
    `/o/${orgId}/merge?type=${type}&keep=${keep}${merge ? `&merge=${merge}` : ""}`,
  reports: (orgId: string) => `/o/${orgId}/reports`,
  report: (orgId: string, key: string) => `/o/${orgId}/reports/${key}`,
  // GOL-02
  goals: (orgId: string) => `/o/${orgId}/reports/goals`,
  // MNY-01: "כסף שמחכה" (owner=me: the user's own records)
  moneyWaiting: (orgId: string, owner?: "me" | "all") => `/o/${orgId}/reports/money${owner ? `?owner=${owner}` : ""}`,
  settings: (orgId: string) => `/o/${orgId}/settings`,
  settingsBusiness: (orgId: string) => `/o/${orgId}/settings/business`,
  settingsUsers: (orgId: string) => `/o/${orgId}/settings/users`,
  transferRecords: (orgId: string, userId: string) => `/o/${orgId}/settings/users/${userId}/transfer`,
  settingsPipelines: (orgId: string) => `/o/${orgId}/settings/pipelines`,
  settingsLeads: (orgId: string) => `/o/${orgId}/settings/leads`,
  settingsDisqualifyReasons: (orgId: string) => `/o/${orgId}/settings/lead-reasons`,
  settingsDealLossReasons: (orgId: string) => `/o/${orgId}/settings/deal-loss-reasons`,
  settingsDealContactRoles: (orgId: string) => `/o/${orgId}/settings/deal-contact-roles`,
  // CON-06
  settingsContactRelationTypes: (orgId: string) => `/o/${orgId}/settings/contact-relation-types`,
  settingsRecordTypes: (orgId: string) => `/o/${orgId}/settings/record-types`,
  settingsFields: (orgId: string) => `/o/${orgId}/settings/fields`,
  settingsTags: (orgId: string) => `/o/${orgId}/settings/tags`,
  settingsIntake: (orgId: string) => `/o/${orgId}/settings/intake`,
  settingsIntakeItem: (orgId: string, formId: string) => `/o/${orgId}/settings/intake/${formId}`,
  settingsAutomations: (orgId: string) => `/o/${orgId}/settings/automations`,
  settingsAutomationNew: (orgId: string) => `/o/${orgId}/settings/automations/new`,
  settingsAutomation: (orgId: string, id: string) => `/o/${orgId}/settings/automations/${id}`,
  settingsAutomationEdit: (orgId: string, id: string) => `/o/${orgId}/settings/automations/${id}/edit`,
  imports: (orgId: string) => `/o/${orgId}/settings/import`,
  importNew: (orgId: string) => `/o/${orgId}/settings/import/new`,
  // the full export ZIP (SPEC 12.4), for the owner
  fullExport: (orgId: string) => `/o/${orgId}/settings/import/export`,
  settingsAudit: (orgId: string) => `/o/${orgId}/settings/audit`,
  settingsAccount: (orgId: string) => `/o/${orgId}/settings/account`,
  settingsTrash: (orgId: string) => `/o/${orgId}/settings/trash`,
  settingsPlan: (orgId: string) => `/o/${orgId}/settings/plan`,
  // the setup checklist and sample data (USR-04)
  settingsSetupChecklist: (orgId: string) => `/o/${orgId}/settings/setup-checklist`,
  settingsTeams: (orgId: string) => `/o/${orgId}/settings/teams`,
  settingsTeam: (orgId: string, teamId: string) => `/o/${orgId}/settings/teams/${teamId}`,
  invite: (token: string) => `/invite/${token}`,
  admin: "/admin",
  adminOrgs: "/admin/orgs",
  adminOrg: (orgId: string) => `/admin/orgs/${orgId}`,
  adminPlans: "/admin/plans",
  // ADM-02: subscription billing across businesses (finance and the platform owner)
  adminBilling: "/admin/billing",
  adminStaff: "/admin/staff",
  adminUsers: "/admin/users",
  adminLog: "/admin/log",
  adminVat: "/admin/vat",
  // DEAL-12
  adminExchangeRates: "/admin/exchange-rates",
  adminSubprocessors: "/admin/subprocessors",
  adminDesign: "/admin/design",
  // ADM-04 system banners, ADM-05 support requests
  adminBanners: "/admin/banners",
  adminSupport: "/admin/support",
  // TRU-01: the roadmap (public static page, the business's page with votes, the platform screen)
  roadmap: "/help/roadmap",
  orgRoadmap: (orgId: string) => `/o/${orgId}/roadmap`,
  adminRoadmap: "/admin/roadmap",
  // ADM-06
  adminTemplates: "/admin/templates",
  adminIndustryTemplate: (key: string) => `/admin/templates/industry/${encodeURIComponent(key)}`,
  adminAutomationTemplate: (key: string) => `/admin/templates/automation/${encodeURIComponent(key)}`,
  adminRollout: "/admin/rollout",
  // TRU-05: weak and weakening businesses; ADM-07: cost per business against what it paid
  adminHealth: "/admin/health",
  adminCosts: "/admin/costs",
  adminUsage: "/admin/usage",
  // CHN-04: partner referrals
  adminPartners: "/admin/partners",
  // USR-12: what's new, and the support request form
  whatsNew: (orgId: string) => `/o/${orgId}/whats-new`,
  // UX-05: the help center inside the business (the same articles as the public /help)
  orgHelp: (orgId: string) => `/o/${orgId}/help`,
  orgHelpArticle: (orgId: string, slug: string) => `/o/${orgId}/help/${slug}`,
  support: (orgId: string) => `/o/${orgId}/support`,
} as const;

// Only same-origin paths are accepted as a post-login destination; anything
// else (absolute URLs, protocol-relative "//host", backslashes, control
// characters) falls back to "/". The target is parsed as a URL against a
// stand-in origin and must stay on it (FXS-01).
const SAME_SITE = "http://same-site.invalid";
// control characters (browsers drop tabs and newlines from URLs) and backslashes (read as slashes)
const UNSAFE_IN_PATH = /[\u0000-\u001f\u007f\\]/;

export function safeNextPath(next: string | null | undefined): string {
  if (!next || !next.startsWith("/") || UNSAFE_IN_PATH.test(next)) {
    return "/";
  }
  let url: URL;
  try {
    url = new URL(next, SAME_SITE);
  } catch {
    return "/";
  }
  if (url.origin !== SAME_SITE) {
    return "/";
  }
  // only the path, query and fragment, as the URL parser normalised them ("/.//x" becomes "//x")
  const path = `${url.pathname}${url.search}${url.hash}`;
  return path.startsWith("//") ? "/" : path;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}
