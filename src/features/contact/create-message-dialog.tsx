import { useRef, useState } from "react";
import type { FormEvent } from "react";
import Dialog from "../../components/dialog";
import { XmbItemIcon } from "../appearance/icons/icons";
import { profile } from "../portfolio/data/portfolio";
import {
  emailAppUrl,
  emptyDraft,
  messageLimit,
  sendMessage,
  subjectLimit,
  validateDraft,
} from "./message";
import type { DeliveryResult, FieldErrors, MessageDraft } from "./message";
import "./create-message.css";

const deliveryErrors = {
  offline: "You’re offline. Your draft is still here.",
  activation: "Direct delivery is awaiting activation.",
  unconfirmed: "Delivery could not be confirmed. Your draft is still here.",
  cooldown: "Please wait 30 seconds between attempts.",
};

export default function CreateMessageDialog({
  onClose,
}: {
  onClose: () => void;
}) {
  const [draft, setDraft] = useState(emptyDraft);
  const [delivery, setDelivery] = useState<
    DeliveryResult | { status: "idle" | "submitting" }
  >({ status: "idle" });
  const [errors, setErrors] = useState<FieldErrors>({});
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const busy = delivery.status === "submitting";
  const sent = delivery.status === "success";
  const fallback = emailAppUrl(draft);

  function close() {
    if (busy) return;
    if (!sent && Object.values(draft).some(Boolean)) setConfirmDiscard(true);
    else onClose();
  }

  function edit(field: keyof MessageDraft, value: string) {
    const next = { ...draft, [field]: value };
    setDraft(next);
    if (errors[field])
      setErrors({ ...errors, [field]: validateDraft(next)[field] });
    if (delivery.status === "error") setDelivery({ status: "idle" });
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || sent || confirmDiscard) return;
    const invalid = validateDraft(draft);
    setErrors(invalid);
    const first = Object.keys(invalid)[0];
    if (first) {
      const control = event.currentTarget.elements.namedItem(first);
      if (control instanceof HTMLElement) control.focus();
      return;
    }
    const trap = new FormData(event.currentTarget).get("_honey");
    setDelivery({ status: "submitting" });
    setDelivery(await sendMessage(draft, typeof trap === "string" ? trap : ""));
  }

  return (
    <Dialog className="message-dialog" label="composer-title" onClose={close}>
      <div
        className="message-screen"
        onKeyDown={(event) => {
          if (
            event.key === "Enter" &&
            (event.ctrlKey || event.metaKey) &&
            !event.nativeEvent.isComposing
          ) {
            event.preventDefault();
            if (!event.repeat && !busy && !confirmDiscard)
              formRef.current?.requestSubmit();
          }
        }}
      >
        <header className="message-heading">
          <XmbItemIcon name="mail" />
          <h1 id="composer-title" tabIndex={-1}>
            Create Message
          </h1>
        </header>

        {sent ? (
          <section className="message-result">
            <p role="status">Message sent.</p>
            <button
              type="button"
              className="message-button"
              autoFocus
              onClick={onClose}
            >
              OK
            </button>
          </section>
        ) : (
          <form
            id="message-form"
            ref={formRef}
            className="message-compose"
            onSubmit={submit}
            noValidate
          >
            <div className="message-sheet">
              <div className="message-row">
                <span>To</span>
                <span className="message-recipient" title={profile.email}>
                  <img src={profile.image} alt="" />
                  {profile.name}
                  <span className="screen-reader"> ({profile.email})</span>
                </span>
              </div>

              <div className="message-row">
                <span id="sender-label">From</span>
                <div
                  className="message-sender"
                  role="group"
                  aria-labelledby="sender-label"
                >
                  <input
                    aria-label="Your name (optional)"
                    name="name"
                    autoComplete="name"
                    placeholder="Name"
                    maxLength={100}
                    value={draft.name}
                    readOnly={busy}
                    onChange={(e) => edit("name", e.target.value)}
                  />
                  <input
                    aria-label="Reply email"
                    name="email"
                    type="email"
                    autoComplete="email"
                    placeholder="Reply email"
                    required
                    maxLength={254}
                    aria-invalid={!!errors.email}
                    aria-describedby={errors.email ? "email-error" : undefined}
                    value={draft.email}
                    readOnly={busy}
                    onChange={(e) => edit("email", e.target.value)}
                  />
                </div>
              </div>
              {errors.email && (
                <p className="message-error" id="email-error" role="alert">
                  {errors.email}
                </p>
              )}

              <div className="message-row">
                <label htmlFor="compose-subject">Subject</label>
                <input
                  id="compose-subject"
                  name="subject"
                  required
                  maxLength={subjectLimit}
                  aria-invalid={!!errors.subject}
                  aria-describedby={
                    errors.subject ? "subject-error" : undefined
                  }
                  value={draft.subject}
                  readOnly={busy}
                  onChange={(e) => edit("subject", e.target.value)}
                />
              </div>
              {errors.subject && (
                <p className="message-error" id="subject-error" role="alert">
                  {errors.subject}
                </p>
              )}

              <div className="message-writing">
                <label className="screen-reader" htmlFor="compose-body">
                  Message
                </label>
                <textarea
                  id="compose-body"
                  name="message"
                  required
                  maxLength={messageLimit}
                  aria-invalid={!!errors.message}
                  aria-describedby={errors.message ? "body-error" : undefined}
                  value={draft.message}
                  readOnly={busy}
                  onChange={(e) => edit("message", e.target.value)}
                />
                <span className="message-count" aria-hidden="true">
                  {draft.message.length} / {messageLimit}
                </span>
              </div>
              {errors.message && (
                <p className="message-error" id="body-error" role="alert">
                  {errors.message}
                </p>
              )}
              <div className="message-attachment" aria-hidden="true">
                <svg viewBox="0 0 66 40" fill="none" focusable="false">
                  <path
                    d="M47 10H12a10 10 0 0 0 0 20h42a8 8 0 0 0 0-16H24a5.5 5.5 0 0 0 0 11h29"
                    transform="rotate(18 33 20)"
                    stroke="currentColor"
                    strokeWidth="3.3"
                    strokeLinecap="round"
                  />
                </svg>
              </div>
              <input
                className="screen-reader"
                type="text"
                name="_honey"
                tabIndex={-1}
                aria-hidden="true"
                autoComplete="off"
              />
            </div>

            {delivery.status === "error" && (
              <div className="message-delivery-error" role="alert">
                {deliveryErrors[delivery.reason]}{" "}
                <a href={fallback}>Open in email app</a>
              </div>
            )}
            <button className="message-button" type="submit" disabled={busy}>
              {busy ? "Sending…" : "Send"}
            </button>
            <span className="screen-reader" role="status">
              {busy ? "Sending message…" : ""}
            </span>
          </form>
        )}

        <footer className="message-prompts">
          {!sent && (
            <button
              type="submit"
              form="message-form"
              disabled={busy}
              title="Send (Ctrl or Command + Enter)"
            >
              <b aria-hidden="true">×</b> Send
            </button>
          )}
          <button type="button" onClick={close} disabled={busy}>
            <b aria-hidden="true">○</b> Back
          </button>
          {!sent && !busy && (
            <a className="message-mailto" href={fallback}>
              <b aria-hidden="true">△</b> Email app
            </a>
          )}
        </footer>
      </div>
      {confirmDiscard && (
        <Dialog
          label="discard-title"
          className="message-confirm"
          onClose={() => setConfirmDiscard(false)}
        >
          <div>
            <h2 id="discard-title">Discard this message?</h2>
            <p id="discard-description">Your unsent text will be lost.</p>
            <button
              className="message-button"
              autoFocus
              aria-describedby="discard-description"
              onClick={() => setConfirmDiscard(false)}
            >
              Keep editing
            </button>
            <button className="message-button" onClick={onClose}>
              Discard
            </button>
          </div>
        </Dialog>
      )}
    </Dialog>
  );
}
