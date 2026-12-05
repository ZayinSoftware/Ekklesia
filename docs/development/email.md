# Outbound email

Ekklesia can send transactional email through a host-configured SMTP transport
([ADR 0037](../architecture/decisions/0037-host-provided-outbound-email.md)).

Two things send email: **email verification** and **password recovery**
([ADR 0038](../architecture/decisions/0038-email-verification-and-password-recovery.md)). Invitations
do not exist yet.
[ADR 0079](../architecture/decisions/0079-invitations-and-email-first-registration.md) designs them, and email-first
registration, as a third and fourth kind of message. Both carry a single-use, Core-owned credential
in the link's fragment, and both are sent the same way: one attempt, never throwing.

An installation with no SMTP configured is still a complete, valid deployment — the platform starts,
every existing feature works, and the initial platform owner can sign in. What it cannot do is verify
a new account or recover a password, because both need a message to arrive. See
[When no relay is configured](#when-no-relay-is-configured).

## Configuring a relay

| variable | meaning |
| --- | --- |
| `EKKLESIA_SMTP_HOST` | A bare hostname or IP. **Absent means this installation sends no email.** Never a URL, port, or connection string. |
| `EKKLESIA_SMTP_PORT` | Optional; defaults to the conventional port for the security mode. |
| `EKKLESIA_SMTP_SECURITY` | `implicit-tls`, `starttls` (default), or `plaintext`. |
| `EKKLESIA_SMTP_USERNAME` / `EKKLESIA_SMTP_PASSWORD` | Optional **as a pair**. Half a pair is refused. |
| `EKKLESIA_SMTP_FROM_ADDRESS` | Required once a host is set. The only address this platform can send as. |
| `EKKLESIA_SMTP_FROM_NAME` | Optional display name. |
| `EKKLESIA_SMTP_HELO_NAME` | Optional. The name this client announces in `EHLO`. See [When a relay refuses the connection](#when-a-relay-refuses-the-connection). |

### Security modes are explicit

A boolean plus a port is ambiguous — "connect in the clear and hope STARTTLS is offered" is a
plaintext session waiting to happen. Naming the mode removes the ambiguity:

- **`implicit-tls`** — TLS from the first byte, conventionally port 465.
- **`starttls`** — plaintext connect then a **required** upgrade, conventionally 587 (or 25 on a
  relay). If the server does not offer STARTTLS the send **fails** rather than continuing in the
  clear. This is the default and what most relays expect.
- **`plaintext`** — no TLS. Development and trusted local relays only; **production refuses it.**

Certificate verification is always on and there is no setting that turns it off.

### When a relay refuses the connection

If a relay closes the connection before accepting anything — a `421`, or an
`MAIL_PROVIDER_UNAVAILABLE` from a relay you can reach perfectly well with another client — suspect
the **greeting** before suspecting the network.

An SMTP client has to identify itself in the `EHLO` command, and Ekklesia does not invent that name.
With nothing configured, Nodemailer derives it from the machine's own hostname, and substitutes the
address literal `[127.0.0.1]` whenever that hostname is not fully qualified — which is the normal
state of a container, or of a VM nobody has named. A relay that requires a resolvable client identity
rejects that greeting outright, and because the rejection lands before any message is offered it is
indistinguishable from the relay being down.

This was a real deployment defect, and a generic one: the relay worked, `swaks` sent from the same
machine, and only the greeting differed.

```text
C: EHLO [127.0.0.1]
S: 421-4.7.0 Try again later, closing connection. (EHLO)
```

Set the name explicitly:

```bash
EKKLESIA_SMTP_HELO_NAME=example.org
```

```text
C: EHLO example.org
S: 250 ...
```

Use a fully qualified domain name the deployment owns, typically its sending domain. The value is
validated at startup: no scheme, no port, no brackets, no whitespace, no trailing dot, and at least
one label plus a domain — a single unqualified name such as `localhost` is refused, because that is
exactly the input Nodemailer already discards.

It is **not** a credential. It travels in the clear on every connection, so it appears in
`pnpm doctor` output where an operator can check it against what the relay expects.

Leaving it unset preserves Nodemailer's own behaviour exactly. It is deliberately not defaulted to
the sender's domain: a machine whose hostname *is* a valid FQDN may already be greeting correctly —
some relays check the greeting against the connecting address's reverse DNS — and silently replacing
a working identity would trade one deployment's bug for another's.

### Google Workspace SMTP Relay

The expected first production deployment, and a compatibility target rather than a dependency — no
provider hostname appears anywhere in Ekklesia's code.

```bash
EKKLESIA_SMTP_HOST=<the relay host shown in Google Workspace Admin>
EKKLESIA_SMTP_PORT=587
EKKLESIA_SMTP_SECURITY=starttls
EKKLESIA_SMTP_FROM_ADDRESS=noreply@example.org
EKKLESIA_SMTP_FROM_NAME=Ekklesia
```

Whether that relay also needs `EKKLESIA_SMTP_USERNAME` and `EKKLESIA_SMTP_PASSWORD` depends entirely
on how the relay is authorized in **Google Workspace Admin**, which varies per deployment. Google
supports authorizing by source IP range, by SMTP authentication, or both, and the setting also
controls which envelope senders are accepted.

**A Google relay does not accept mail anonymously from an arbitrary internet host.** If the
deployment relies on IP authorization, the server's egress address has to be registered, and a
change of hosting provider or NAT address will break sending until it is updated.

Such a relay is also likely to require a fully qualified `EHLO` name — this is the deployment that
exposed the generic issue described in
[When a relay refuses the connection](#when-a-relay-refuses-the-connection) — so
`EKKLESIA_SMTP_HELO_NAME` is usually needed alongside the variables above.

The same variables address Microsoft 365, a transactional provider's SMTP endpoint, a local Postfix,
or anything else that speaks the protocol. Switching between them is configuration, not code.

## Dashboard mail (Settings → Email)

Where `EKKLESIA_SMTP_HOST` is unset and the deployment names Dashboard mail's directory
(`EKKLESIA_MAIL_DIR`), the owner configures the relay in **Settings → Email**
([ADR 0107](../architecture/decisions/0107-dashboard-mail-settings.md)). The server's settings always
win; the two are never merged (`resolveMailSource`, `core/src/mail/source.ts`).

- **The settings live in one file,** `mail.json`, with the password, never in PostgreSQL. The
  directory's rules, and what an operator does with it, are in
  [deploy/README.md](../../deploy/README.md#dashboard-mails-directory).
- **A change is a transition** (`core/src/mail/transitions.ts`): staged in `mail.json.pending`, its
  intent recorded (`settings.mail.update`), applied, its result recorded
  (`settings.mail.update.result`), then resolved. Every message passes the gate afresh: no pending
  change, a valid `mail.json`, and the newest applied result naming that file's revision, with its
  intent recorded. Nothing is cached, so a restore, a replaced database or a discarded change takes
  effect on the next message. Reconciliation settles an interrupted change from the records alone;
  PostgreSQL's transaction status only ever proves an abort, and only for the database that issued
  the id. An outcome it can't prove keeps Dashboard mail off until the owner discards the change.
- **Outbound rules** (`core/src/mail/outbound.ts`). Core resolves the relay (5 s), refuses the name
  if any address is unspecified, loopback, link-local, multicast, reserved, site-local,
  IPv4-compatible, or on one of the installation's internal networks (derived from `DATABASE_URL`'s
  host and `S3_ENDPOINT`'s host, and the interface subnets holding them), connects to the checked
  address itself, and hands Nodemailer the connected socket, so nothing resolves the name again. TLS
  still verifies the configured name. Private LAN relays, `100.64.0.0/10`, the egress gateway and any
  port stay allowed. These are application-level restrictions, not network isolation. Host-configured
  mail has no address rules: the operator chose it.
- **One deadline** of 45 s for each exchange, host or Dashboard, destroys the socket when it fires,
  so a timed-out send never continues in the background.
- **The sender name** is the owner's, or, when they set none, the installation's name when it is a
  valid display name; otherwise the address alone. A name never fails a send.
- **The owner's controls** are Settings → Email's routes
  ([api.md](api.md#settings--email-adr-0107)): read, save, remove, discard an unresolved change, and
  send a test message. The password is write-only: no answer says more than whether one is set.
  The Dashboard page (`surfaces/shell/src/browser/EmailSettingsPage.tsx`) is listed for the platform
  owner only, after Branding. It shows the server's settings read-only, offers the form only when
  nothing is pending and the directory is ready, keeps the saved password unless a new one is typed
  or *Remove the saved password* is ticked, and saves against the revision it read. Only the
  server's own refusal, with its code, says that nothing changed. A save, removal or discard whose
  answer is lost, unreadable, a server error or a proxy's page may have been made: the page says it
  isn't known, and offers nothing to change until it has read the settings again. A test message's
  result is shown only beside the settings revision it was sent with: a change of revision clears it,
  and an answer that arrives after one, that a fresh read shows came from other settings, or whose
  settings can't be read again to confirm them, is not shown.
- **The test message** (`core/src/mail/test-message.ts`) is fixed text, sent through whichever source
  is in use to the owner's own verified sign-in address, at most 3 an hour. Its attempt is recorded
  durably before the relay is reached (`settings.mail.test`), through the same durable append as a
  settings change and refused when PostgreSQL runs with `fsync` off, and its result after
  (`settings.mail.test.result`: `accepted`, `rejected`, `not-sent` or `unknown`, with a fixed code).
  A Dashboard test is sent with exactly the settings revision its attempt names, or not at all
  (`MAIL_SETTINGS_CHANGED`). `accepted` means the relay took the message, **not** that it reached an
  inbox; nothing the platform reports can confirm delivery.

## The sender is host-owned

There is deliberately **no way for feature code to choose a sender.** A message has no `from` field
at all; `EKKLESIA_SMTP_FROM_ADDRESS` is the only address this platform can send as. Letting features
pick a sender is how a platform acquires an impersonation primitive and ruins its own domain
reputation.

Deliverability is a deployment concern this repository cannot verify for you: publish SPF, DKIM, and
DMARC records for the sending domain, and make sure the relay is authorized to send as that address.

## Secrets

`EKKLESIA_SMTP_PASSWORD` is a deployment secret, handled like every other one
([ADR 0029](../architecture/decisions/0029-module-configuration-and-secrets.md)): never stored in
PostgreSQL, never routed through module configuration, never returned by any route, never printed by
Doctor, and never included in an error. `.env.example` documents the variable and deliberately
carries no value.

## What the transport does and does not promise

- **One bounded attempt, no retry.** A failure after the message data has gone out is ambiguous —
  the server may have accepted it and only the acknowledgement was lost — so retrying would turn one
  password-reset request into several emails. `send` resolving means the next hop accepted
  responsibility, **not** that anyone received anything. There is no outbox and no exactly-once
  guarantee.
- **Bounded connection, greeting, and socket timeouts.** A silent server returns a structured
  `MAIL_PROVIDER_UNAVAILABLE` rather than hanging.
- **A tiny contract.** One recipient or a small bounded list, a subject, text and/or HTML, and an
  optional reply-to. No attachments, headers, CC, BCC, templates, or bulk sending.
- **Header injection is refused.** Carriage returns, line feeds, and other control characters in
  addresses, display names, subjects, and reply-to values are rejected rather than stripped.

## Diagnostics

`pnpm doctor` reports `outbound-email.configuration` as one of:

- **skipped** — no host configured. A complete deployment.
- **pass** — connected, and authenticated where credentials are set. It **sent nothing**.
- **warning** — configured but did not answer. A warning rather than a failure, because nothing
  depends on mail yet and some relays decline a connection that sends no message.
- **failure** — the settings are structurally invalid, reported as a sanitized code with no
  credential.

A successful probe proves the relay accepts this deployment. It does **not** prove a message would
reach an inbox — that depends on the relay's authorization policy and the domain's DNS records.

Doctor reads the `EKKLESIA_SMTP_*` values through the same `loadHostConfiguration` the API
executable uses, so the relay it reports on is the relay the runtime would use. The check is
rendered in Doctor's own **Outbound email** section.

## Logging

Transactional email carries verification links, reset links, and personal data. The transport logs
nothing. Features built on it should log at most that a send was attempted, the provider's message
id, and an error category — **never** a body, a subject, or a verification or reset link.

## Testing

`core/tests/mail-smtp.integration.test.ts` runs a real in-process SMTP server (`smtp-server`) and
proves message delivery, the host-owned sender on the wire, authentication and its refusal, a
rejected mailbox, a refused connection, a silent server hitting its deadline, and a `starttls`
transport refusing to continue when the upgrade is not offered.

`apps/api/tests/installation-mail.integration.ts` runs Settings → Email against two in-process relays
that demand STARTTLS with a certificate from a test CA, listening on an address Dashboard mail's own
rules allow: save relay A and the test message reaches it; save relay B, keeping the password, and a
password-reset email reaches it; remove the settings and the next send is `MAIL_NOT_CONFIGURED`. One
canary password is searched for in every response, everything the process printed, every audit
record, every message a relay received, and Doctor's text and JSON, and found only in `mail.json`.

**No test sends real email and no live credential exists in this repository or in CI.**

## What the platform actually sends

| message | when | contents |
| --- | --- | --- |
| Verify your email address (for *the church*) | a new account signs in unverified, or asks for a resend | one link, an expiry sentence, and ignore-if-unexpected wording |
| Reset your password (for *the church*) | someone asks to recover an account | one link, an expiry sentence, and a note that the current password still works |
| Test message | the owner presses **Send test message** in Settings → Email | fixed text saying email works; nothing from the request or the settings |

The account emails are plain text and HTML, with no logo and no marketing content, and both are built in
`core/src/identity/notifications.ts` — which knows a recipient, a subject, and two bodies, and
nothing about SMTP. Neither names the product (ADR 0046): with no church name set they use the
neutral wording above, and once the owner sets one (ADR 0102 §9) they name the church, escaped in
the HTML body and encoded by the transport in the subject. A name that can't be read leaves the
wording neutral; it never stops a message.

The test message is different: fixed plain text from `core/src/mail/test-message.ts`, naming
neither the product nor the church, and sent only to the owner's own verified address.

Links are rebuilt from validated configuration rather than taken from the request that triggered
them, so no caller can steer where a recipient lands. They point at
`EKKLESIA_DASHBOARD_ORIGIN` (defaulting to the identity base URL). See
[Identity](identity.md#email-verification-and-password-recovery).

## When no relay is configured

Nothing crashes and nothing changes shape. A verification or recovery request answers exactly as it
would with a working relay — the response must not reveal whether an account exists, and it must not
start revealing it the moment SMTP breaks — and the operator is told out of band:

```text
[identity] password-reset email was not delivered: MAIL_NOT_CONFIGURED
```

That line carries a flow and a sanitized code. It never carries the address, the token, or the link.
`pnpm doctor` reports the same absence under `outbound-email.configuration`.

The operator requirement is therefore:

- **normal production use of verification and recovery** → requires configured outbound email
- **initial platform-owner bootstrap** (`pnpm identity:create-initial-owner`) → does not
