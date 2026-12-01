import { profile } from "../portfolio/data/portfolio";

export const subjectLimit = 120;
export const messageLimit = 512;

export const emptyDraft = { name: "", email: "", subject: "", message: "" };
export type MessageDraft = typeof emptyDraft;
export type FieldErrors = Partial<Record<keyof MessageDraft, string>>;

export function validateDraft(draft: MessageDraft): FieldErrors {
  const errors: FieldErrors = {};
  const email = draft.email.trim();
  // Match the native email input's address syntax, including DNS label limits.
  const address =
    /^[\w.!#$%&'*+/=?^`{|}~-]+@[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?(?:\.[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?)*$/i;
  if (!address.test(email) || email.length > 254)
    errors.email = "Enter a valid reply email address.";
  if (!draft.subject.trim()) errors.subject = "Enter a subject.";
  else if (draft.subject.length > subjectLimit)
    errors.subject = `Use up to ${subjectLimit} characters for the subject.`;
  if (!draft.message.trim()) errors.message = "Enter a message.";
  else if (draft.message.length > messageLimit)
    errors.message = `Use up to ${messageLimit} characters for the message.`;
  return errors;
}

export function emailAppUrl(draft: MessageDraft): string {
  const sender = [draft.name.trim(), draft.email.trim()]
    .filter(Boolean)
    .join(" · ");
  const body = [draft.message, sender]
    .filter(Boolean)
    .join("\n\n")
    .replace(/\r?\n/g, "\r\n");
  const subject = draft.subject.replace(/[\r\n]+/g, " ");
  // Mail clients expect percent-encoded spaces, unlike HTML form submissions.
  const query = new URLSearchParams({ subject, body })
    .toString()
    .replace(/\+/g, "%20");
  return `mailto:${profile.email}?${query}`;
}

export type DeliveryResult =
  | { status: "success" }
  | {
      status: "error";
      reason: "offline" | "unconfirmed" | "activation" | "cooldown";
    };

const cooldownMs = 30_000;
const attemptKey = "ps3-portfolio:contact-last-attempt:v1";
let lastAttempt = 0;

export async function sendMessage(
  draft: MessageDraft,
  honeypot: string,
): Promise<DeliveryResult> {
  if (honeypot) return { status: "success" };
  if (!navigator.onLine) return { status: "error", reason: "offline" };

  const now = Date.now();
  try {
    const stored = Number(localStorage.getItem(attemptKey));
    if (Number.isFinite(stored) && stored <= now)
      lastAttempt = Math.max(lastAttempt, stored);
  } catch {
    // The in-memory limit still applies when browser storage is unavailable.
  }
  if (now - lastAttempt >= 0 && now - lastAttempt < cooldownMs)
    return { status: "error", reason: "cooldown" };
  lastAttempt = now;
  try {
    localStorage.setItem(attemptKey, String(now));
  } catch {
    // Only the timestamp is persisted, never the draft.
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 45_000);
  try {
    const response = await fetch(
      `https://formsubmit.co/ajax/${profile.email}`,
      {
        method: "POST",
        headers: { Accept: "application/json" },
        body: new URLSearchParams({
          name: draft.name.trim(),
          email: draft.email.trim(),
          _subject: draft.subject.trim(),
          message: draft.message.trim(),
          _url: window.location.origin + window.location.pathname,
          _honey: "",
        }),
        signal: controller.signal,
      },
    );
    if (response.ok) {
      const result = await response.json();
      if (/activat|confirm your/i.test(result?.message ?? ""))
        return { status: "error", reason: "activation" };
      if (result?.success === true || result?.success === "true")
        return { status: "success" };
    }
  } catch {
    // A timeout can occur after acceptance. Keep the draft for the visitor.
  } finally {
    clearTimeout(timeout);
  }
  return { status: "error", reason: "unconfirmed" };
}
