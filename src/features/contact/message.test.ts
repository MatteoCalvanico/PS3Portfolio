import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  emailAppUrl,
  emptyDraft,
  messageLimit,
  sendMessage,
  subjectLimit,
  validateDraft,
} from "./message";

const draft = {
  name: " Ada ",
  email: " ada@example.org ",
  subject: "C++ & PS3?",
  message: "Line 1\nLine 2",
};

describe("message draft", () => {
  it("requires a reply address, a subject and a non-blank message", () => {
    expect(Object.keys(validateDraft(emptyDraft))).toEqual([
      "email",
      "subject",
      "message",
    ]);
    expect(
      validateDraft({ ...draft, email: "ada@", subject: " ", message: "\n" }),
    ).toEqual(validateDraft(emptyDraft));
    expect(validateDraft({ ...draft, name: "" })).toEqual({});
  });

  it("enforces the subject and body limits at the boundary", () => {
    const longest = {
      ...draft,
      subject: "s".repeat(subjectLimit),
      message: "m".repeat(messageLimit),
    };
    expect(validateDraft(longest)).toEqual({});
    expect(
      Object.keys(
        validateDraft({
          ...longest,
          subject: longest.subject + "s",
          message: longest.message + "m",
        }),
      ),
    ).toEqual(["subject", "message"]);
  });

  it("preserves line breaks, Unicode and punctuation in an email-app draft", () => {
    const url = new URL(
      emailAppUrl({
        ...draft,
        name: "Zoë",
        subject: "C++ & PS3?\r\nBcc: other",
      }),
    );
    expect(url.pathname).toBe("matteo.calvanico03@gmail.com");
    expect([...url.searchParams.keys()]).toEqual(["subject", "body"]);
    expect(url.searchParams.get("subject")).toBe("C++ & PS3? Bcc: other");
    expect(url.searchParams.get("body")).toBe(
      "Line 1\r\nLine 2\r\n\r\nZoë · ada@example.org",
    );
  });
});

describe("message delivery", () => {
  const request = vi.fn<typeof fetch>();
  const stored = new Map<string, string>();
  let time = Date.UTC(2026, 11, 1);

  beforeEach(() => {
    vi.useFakeTimers();
    time += 60_000;
    vi.setSystemTime(time);
    request.mockReset();
    stored.clear();
    vi.stubGlobal("navigator", { onLine: true });
    vi.stubGlobal("window", {
      location: new URL("https://matteocalvanico.github.io/PS3Portfolio/"),
    });
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value),
    });
    vi.stubGlobal("fetch", request);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("posts the reply address, subject and message to Matteo’s endpoint", async () => {
    request.mockResolvedValue(
      Response.json({
        success: "true",
        message: "The form was submitted successfully.",
      }),
    );
    expect(await sendMessage(draft, "")).toEqual({ status: "success" });
    const [url, options] = request.mock.calls[0];
    expect(url).toBe("https://formsubmit.co/ajax/matteo.calvanico03@gmail.com");
    expect(options?.method).toBe("POST");
    expect(Object.fromEntries(options?.body as URLSearchParams)).toMatchObject({
      name: "Ada",
      email: "ada@example.org",
      _subject: draft.subject,
      message: draft.message,
    });
  });

  it("preserves the fallback when the form needs activation", async () => {
    request.mockResolvedValue(
      Response.json({
        success: "false",
        message: "This form needs Activation.",
      }),
    );
    expect(await sendMessage(draft, "")).toEqual({
      status: "error",
      reason: "activation",
    });
  });

  it.each([
    () => Promise.reject(new TypeError("network")),
    () => Promise.resolve(new Response(null, { status: 503 })),
    () => Promise.resolve(new Response("not JSON")),
    () => Promise.resolve(Response.json({ success: "false" })),
  ])(
    "returns an unconfirmed state for a failed or ambiguous response",
    async (response) => {
      request.mockImplementation(response);
      expect(await sendMessage(draft, "")).toEqual({
        status: "error",
        reason: "unconfirmed",
      });
    },
  );

  it("offers the offline fallback without posting or consuming an attempt", async () => {
    vi.stubGlobal("navigator", { onLine: false });
    expect(await sendMessage(draft, "")).toEqual({
      status: "error",
      reason: "offline",
    });
    expect(request).not.toHaveBeenCalled();
    expect(stored.size).toBe(0);
  });

  it("drops honeypot submissions without posting", async () => {
    expect(await sendMessage(draft, "spam")).toEqual({ status: "success" });
    expect(request).not.toHaveBeenCalled();
  });

  it("limits simultaneous sends and allows a new attempt after the cooldown", async () => {
    request.mockImplementation(async () => Response.json({ success: true }));
    const first = sendMessage(draft, "");
    expect(await sendMessage(draft, "")).toEqual({
      status: "error",
      reason: "cooldown",
    });
    await first;
    vi.advanceTimersByTime(30_000);
    expect(await sendMessage(draft, "")).toEqual({ status: "success" });
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("aborts stalled requests and releases the sending state", async () => {
    request.mockImplementation(
      (_url, options) =>
        new Promise((_resolve, reject) => {
          options?.signal?.addEventListener("abort", () =>
            reject(new Error("timeout")),
          );
        }),
    );
    const result = sendMessage(draft, "");
    await vi.advanceTimersByTimeAsync(45_000);
    expect(await result).toEqual({ status: "error", reason: "unconfirmed" });
  });
});
