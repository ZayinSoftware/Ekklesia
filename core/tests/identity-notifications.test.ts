import { describe, expect, it, vi } from "vitest";
import {
  createIdentityNotifications,
  type IdentityNotificationFailure,
} from "../src/identity/notifications.js";
import type { InstallationNameSource } from "../src/installation/index.js";
import {
  MAIL_MAX_SUBJECT_LENGTH,
  MailError,
  type MailProvider,
  type ValidatedMailMessage,
} from "../src/mail/index.js";

/**
 * The identity feature's two outbound messages (ADR 0038).
 *
 * The properties that matter here are all negative ones: that a link is built from configuration
 * rather than from anything a request supplied, that a token never reaches a log, that a delivery
 * failure never becomes an observable difference between "this address has an account" and "it does
 * not", and that identity code learns nothing about SMTP.
 */
const authBaseUrl = "https://api.example.test";
const dashboardOrigin = "https://dashboard.example.test";
const token = "verification-token-abc123";

interface Harness {
  readonly sent: ValidatedMailMessage[];
  readonly failures: IdentityNotificationFailure[];
  readonly notifications: ReturnType<typeof createIdentityNotifications>;
}

function harness(
  options: {
    readonly mail?: MailProvider | undefined;
    readonly configured?: boolean;
    readonly readChurchName?: () => Promise<InstallationNameSource>;
  } = {},
): Harness {
  const sent: ValidatedMailMessage[] = [];
  const failures: IdentityNotificationFailure[] = [];
  const provider: MailProvider = options.mail ?? {
    close: async () => undefined,
    send: async (message) => {
      sent.push(message);
      return { messageId: "provider-message-id" };
    },
    verify: async () => undefined,
  };
  return {
    failures,
    notifications: createIdentityNotifications({
      authBaseUrl,
      dashboardOrigin,
      mail: options.configured === false ? undefined : provider,
      report: (failure) => failures.push(failure),
      ...(options.readChurchName === undefined ? {} : { readChurchName: options.readChurchName }),
    }),
    sent,
  };
}

function only(sent: readonly ValidatedMailMessage[]): ValidatedMailMessage {
  expect(sent).toHaveLength(1);
  return sent[0] as ValidatedMailMessage;
}

/** Both bodies, so an assertion can never pass because it only looked at the plaintext one. */
function bodies(message: ValidatedMailMessage): string {
  return `${message.text ?? ""}\n${message.html ?? ""}`;
}

describe("identity verification email", () => {
  it("sends one message to the account's own address, with both bodies", async () => {
    const test = harness();

    await test.notifications.sendVerificationEmail({
      token,
      user: { email: "person@example.org", name: "Sam" },
    });

    const message = only(test.sent);
    expect(message.to).toEqual(["person@example.org"]);
    expect(message.subject).toBe("Verify your email address");
    expect(message.text).toContain("Hello Sam,");
    expect(message.html).toContain("<p>Hello Sam,</p>");
    expect(bodies(message)).toContain("This link expires in one hour.");
    expect(bodies(message)).toContain("you can ignore it");
  });

  it("builds the link from configuration alone, on the Dashboard origin", async () => {
    const test = harness();

    await test.notifications.sendVerificationEmail({ token, user: { email: "p@example.org" } });

    const text = only(test.sent).text ?? "";
    const link = text.split("\n").find((line) => line.startsWith("https://")) ?? "";
    const url = new URL(link);
    // Better Auth's own endpoint, so Better Auth remains the only thing that acts on the token.
    expect(url.origin).toBe(authBaseUrl);
    expect(url.pathname).toBe("/api/auth/verify-email");
    expect(url.searchParams.get("token")).toBe(token);
    // ...and the destination it will redirect to is the Dashboard, never the API origin.
    const callback = new URL(url.searchParams.get("callbackURL") ?? "");
    expect(callback.origin).toBe(dashboardOrigin);
    expect(callback.searchParams.get("ekklesia_auth")).toBe("verify-email");
  });

  it("never names the sender, the relay, or any transport detail", async () => {
    const test = harness();

    await test.notifications.sendVerificationEmail({ token, user: { email: "p@example.org" } });

    // The message contract has no `from` field at all, so identity code cannot choose a sender.
    expect(Object.keys(only(test.sent))).not.toContain("from");
    const serialized = JSON.stringify(only(test.sent)).toLowerCase();
    for (const forbidden of ["smtp", "starttls", "password", "587", "465"]) {
      expect(serialized).not.toContain(forbidden);
    }
  });
});

describe("identity password-reset email", () => {
  it("sends one message with a link on Better Auth's reset callback", async () => {
    const test = harness();

    await test.notifications.sendResetPassword({
      token: "reset-token-xyz",
      user: { email: "person@example.org", name: "Sam" },
    });

    const message = only(test.sent);
    expect(message.to).toEqual(["person@example.org"]);
    expect(message.subject).toBe("Reset your password");
    const link = (message.text ?? "").split("\n").find((line) => line.startsWith("https://")) ?? "";
    const url = new URL(link);
    expect(url.origin).toBe(authBaseUrl);
    expect(url.pathname).toBe("/api/auth/reset-password/reset-token-xyz");
    const callback = new URL(url.searchParams.get("callbackURL") ?? "");
    expect(callback.origin).toBe(dashboardOrigin);
    expect(callback.searchParams.get("ekklesia_auth")).toBe("reset-password");
  });

  it("carries no password, hash, or session material", async () => {
    const test = harness();

    await test.notifications.sendResetPassword({
      token: "reset-token-xyz",
      user: { email: "person@example.org" },
    });

    const serialized = bodies(only(test.sent)).toLowerCase();
    expect(serialized).not.toContain("hash");
    expect(serialized).not.toContain("session");
    // It does say the current password still works, which is the reassurance the flow needs.
    expect(serialized).toContain("current password stays in place");
  });
});

describe("identity notification failures", () => {
  it("resolves rather than throwing when the relay fails, and reports a sanitized code", async () => {
    const test = harness({
      mail: {
        close: async () => undefined,
        send: async () => {
          throw new MailError("MAIL_PROVIDER_UNAVAILABLE");
        },
        verify: async () => undefined,
      },
    });

    // Resolving is the security property: Better Auth's own `/send-verification-email` rethrows
    // whatever this throws, which would make "account exists" observable the moment SMTP broke.
    await expect(
      test.notifications.sendVerificationEmail({ token, user: { email: "p@example.org" } }),
    ).resolves.toBeUndefined();
    expect(test.failures).toEqual([
      { kind: "email-verification", reason: "MAIL_PROVIDER_UNAVAILABLE" },
    ]);
  });

  it("collapses an unrecognized thrown value rather than forwarding it", async () => {
    const test = harness({
      mail: {
        close: async () => undefined,
        send: async () => {
          throw new Error(
            "connect ECONNREFUSED 192.0.2.10:587 user=relay@example.org pass=hunter2",
          );
        },
        verify: async () => undefined,
      },
    });

    await test.notifications.sendResetPassword({ token: "t", user: { email: "p@example.org" } });

    expect(test.failures).toEqual([{ kind: "password-reset", reason: "MAIL_SEND_FAILED" }]);
    const serialized = JSON.stringify(test.failures);
    expect(serialized).not.toContain("hunter2");
    expect(serialized).not.toContain("192.0.2.10");
  });

  it("reports MAIL_NOT_CONFIGURED, and still resolves, when the installation has no mail", async () => {
    const test = harness({ configured: false });

    await test.notifications.sendVerificationEmail({ token, user: { email: "p@example.org" } });
    await test.notifications.sendResetPassword({ token: "t", user: { email: "p@example.org" } });

    expect(test.failures).toEqual([
      { kind: "email-verification", reason: "MAIL_NOT_CONFIGURED" },
      { kind: "password-reset", reason: "MAIL_NOT_CONFIGURED" },
    ]);
    expect(test.sent).toHaveLength(0);
  });

  it("writes one fixed line by default, carrying neither the address nor the token", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const notifications = createIdentityNotifications({
        authBaseUrl,
        dashboardOrigin,
        mail: undefined,
      });
      await notifications.sendResetPassword({
        token: "reset-token-xyz",
        user: { email: "secret-person@example.org" },
      });

      expect(errors).toHaveBeenCalledTimes(1);
      const line = String(errors.mock.calls[0]?.[0]);
      expect(line).toBe("[identity] password-reset email was not delivered: MAIL_NOT_CONFIGURED");
      expect(line).not.toContain("secret-person");
      expect(line).not.toContain("reset-token-xyz");
    } finally {
      errors.mockRestore();
    }
  });
});

describe("identity notification message safety", () => {
  it("escapes a display name rather than letting it close an element", async () => {
    const test = harness();

    await test.notifications.sendVerificationEmail({
      token,
      user: { email: "p@example.org", name: 'Sam"><script>alert(1)</script>' },
    });

    const message = only(test.sent);
    expect(message.html).not.toContain("<script>");
    expect(message.html).toContain("&lt;script&gt;");
  });

  it("drops an unusable display name instead of failing the whole message", async () => {
    const test = harness();

    // A stored name carrying a control character would be refused by the message validator, which
    // would turn a cosmetic problem into an undeliverable password reset.
    await test.notifications.sendResetPassword({
      token: "t",
      user: { email: "p@example.org", name: "Sam\r\nBcc: attacker@example.org" },
    });

    const message = only(test.sent);
    expect(message.text).toContain("Hello,");
    expect(message.text).not.toContain("attacker@example.org");
    expect(test.failures).toHaveLength(0);
  });

  it("refuses to send to an address the mail contract rejects, without throwing", async () => {
    const test = harness();

    await test.notifications.sendVerificationEmail({
      token,
      user: { email: "person@example.org, attacker@example.org" },
    });

    expect(test.sent).toHaveLength(0);
    expect(test.failures).toEqual([
      { kind: "email-verification", reason: "MAIL_RECIPIENT_INVALID" },
    ]);
  });
});

describe("what the messages call the church (ADR 0102 §9, ADR 0046)", () => {
  const present = (value: string) => async (): Promise<InstallationNameSource> => ({
    state: "present",
    value,
  });

  async function both(test: Harness): Promise<readonly ValidatedMailMessage[]> {
    await test.notifications.sendVerificationEmail({ token, user: { email: "p@example.org" } });
    await test.notifications.sendResetPassword({ token, user: { email: "p@example.org" } });
    expect(test.sent).toHaveLength(2);
    return test.sent;
  }

  it("never names the product, with or without a church name", async () => {
    for (const readChurchName of [undefined, present("Grace Fellowship")]) {
      for (const message of await both(harness(readChurchName ? { readChurchName } : {}))) {
        // The link's `ekklesia_auth` parameter is part of its address, not its wording.
        expect(`${message.subject}\n${bodies(message)}`).not.toMatch(/\bEkklesia\b/iu);
      }
    }
  });

  it("uses neutral wording when no name is set", async () => {
    const [verify, reset] = await both(
      harness({ readChurchName: async () => ({ state: "not-configured" }) }),
    );
    expect(verify?.subject).toBe("Verify your email address");
    expect(verify?.text).toContain("Confirm this email address so it can be used to sign in:");
    expect(reset?.subject).toBe("Reset your password");
    expect(reset?.text).toContain("Someone asked to reset the password for this account.");
  });

  it("names the church in the subject and both bodies once a name is set", async () => {
    const [verify, reset] = await both(harness({ readChurchName: present("Iglesia Bíblica") }));
    expect(verify?.subject).toBe("Verify your email address for Iglesia Bíblica");
    expect(verify?.text).toContain("sign in to Iglesia Bíblica:");
    expect(verify?.html).toContain("sign in to Iglesia Bíblica.");
    expect(reset?.subject).toBe("Reset your password for Iglesia Bíblica");
    expect(bodies(reset as ValidatedMailMessage)).toContain("your account at Iglesia Bíblica");
  });

  it("escapes the name in the HTML body, and keeps it as written in the subject and text", async () => {
    const name = `St. Mary's & "Grace" <b>Church</b>`;
    const [verify] = await both(harness({ readChurchName: present(name) }));
    expect(verify?.subject).toBe(`Verify your email address for ${name}`);
    expect(verify?.text).toContain(name);
    expect(verify?.html).toContain(
      "St. Mary&#39;s &amp; &quot;Grace&quot; &lt;b&gt;Church&lt;/b&gt;",
    );
    expect(verify?.html).not.toContain("<b>");
  });

  it("uses the neutral subject when the name would make it longer than a subject may be", async () => {
    // 120 code points outside the Basic Multilingual Plane are 240 UTF-16 units.
    const name = "\u{1D50A}".repeat(120);
    const [verify, reset] = await both(harness({ readChurchName: present(name) }));
    expect(verify?.subject).toBe("Verify your email address");
    expect(reset?.subject).toBe("Reset your password");
    expect((verify?.subject.length ?? 0) <= MAIL_MAX_SUBJECT_LENGTH).toBe(true);
    // The body still names the church.
    expect(verify?.text).toContain(name);
  });

  it("uses neutral wording, and still sends, when the name can't be read", async () => {
    const test = harness({
      readChurchName: async () => {
        throw new Error("connection refused at 10.0.0.1");
      },
    });
    const [verify, reset] = await both(test);
    expect(verify?.subject).toBe("Verify your email address");
    expect(reset?.subject).toBe("Reset your password");
    expect(test.failures).toEqual([]);
    expect(JSON.stringify(test.sent)).not.toContain("10.0.0.1");
  });
});
