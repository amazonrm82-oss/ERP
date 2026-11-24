// USR-13: a short, readable name for a device, from its browser's User-Agent. Pure (no server or client code), so the
// sign-in path, the account page and the unit tests share it. The name is what public.account_session_label() stores
// (app.account_session_label_ok: Latin and Hebrew letters, digits, spaces and - . ( ), 1..60); never the raw User-Agent.

export const UNKNOWN_DEVICE = "מכשיר לא מזוהה";

/** The browser and the system, e.g. "Chrome ב-Windows"; null when the User-Agent does not say (our own server's included). */
export function deviceLabel(userAgent: string | null | undefined): string | null {
  if (!userAgent) return null;
  const ua = userAgent.slice(0, 500);
  // FXS-12: sign-ins forwarded by our server reach Auth with this fixed name; it says nothing about the device
  if (/^mexuz-server/i.test(ua)) return null;
  const browser = /SamsungBrowser\//.test(ua)
    ? "Samsung Internet"
    : /Edg(A|iOS)?\//.test(ua)
      ? "Edge"
      : /OPR\/|Opera/.test(ua)
        ? "Opera"
        : /Firefox\/|FxiOS\//.test(ua)
          ? "Firefox"
          : /Chrome\/|CriOS\//.test(ua)
            ? "Chrome"
            : /Safari\//.test(ua)
              ? "Safari"
              : null;
  const system = /iPad/.test(ua)
    ? "iPad"
    : /iPhone|iPod/.test(ua)
      ? "iPhone"
      : /Android/.test(ua)
        ? "Android"
        : /Windows/.test(ua)
          ? "Windows"
          : /Mac OS X|Macintosh/.test(ua)
            ? "Mac"
            : /CrOS/.test(ua)
              ? "ChromeOS"
              : /Linux/.test(ua)
                ? "Linux"
                : null;
  if (!browser && !system) return null;
  if (!browser) return `דפדפן ב-${system}`;
  return system ? `${browser} ב-${system}` : browser;
}

/** What the device list shows: the name stored when the session began, else one read from the session's User-Agent. */
export function describeDevice(label: string | null, userAgent: string | null): string {
  return label || deviceLabel(userAgent) || UNKNOWN_DEVICE;
}

/** USR-13: the answers of public.account_session_sign_out, in Hebrew. */
export const DEVICE_SIGN_OUT_TEXTS = {
  not_found: "המכשיר הזה כבר לא מחובר.",
  current: "את המכשיר הזה מנתקים ב\"התנתקות\" שבתפריט המשתמש.",
  no_session: "לא ניתן לזהות את החיבור הזה. התחברו מחדש ונסו שוב.",
  rate: "ניתקתם הרבה מכשירים בשעה האחרונה. נסו שוב מאוחר יותר.",
  not_available: "ניתוק מכשיר בודד עוד לא זמין. אפשר לנתק את כל המכשירים האחרים.",
  failed: "לא הצלחנו לנתק את המכשיר. נסו שוב.",
} as const;
