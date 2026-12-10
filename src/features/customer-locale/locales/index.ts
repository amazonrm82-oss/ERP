import { en } from "./en";
import { he } from "./he";
import type { CustomerLocaleFile } from "./types";

// HEB-07, owner (682) ב: the languages of the customer pages and PDFs. Adding a language is adding its translation file
// (a copy of ./en.ts in the new language) and naming it here; nothing else in the app changes. Only Hebrew and English
// for now (owner (682): Arabic, Russian and the rest later). Note: which language a customer gets is decided by the
// database (app.customer_locale answers 'en' only for preferred_locale 'en'); a new language also needs that rule to
// answer its code, and the ?lang= switch shows it at once.
export const LOCALE_FILES = { he, en } as const satisfies Record<string, CustomerLocaleFile>;

/** The base language: the product's own texts, what every page shows when nothing else is known. */
export const BASE_LOCALE = "he" as const;
