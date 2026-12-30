# 0149: A module's secret can be typed in Settings, and Core keeps it encrypted

- Status: **Proposed.** Written because the maintainer asked on 2026-12-27 for a narrow contract of
  Core's if provider settings need one. It is accepted only by its own later approval, and nothing here
  is built before that.
- Date: 2026-12-27
- **Would amend, once accepted:**
  - [0029](0029-module-configuration-and-secrets.md): "Ekklesia never stores one", for a secret whose
    manifest asks for it; "a frozen snapshot" and "changes take effect at the next restart", which don't
    apply to such a secret; and `secret_missing`, which doesn't stop its module. For every other secret
    0029 stands as it is.
  - [0081](0081-encryption-keys-deletion-and-retention.md): its amendment of 0029 and §13 say that
    platform encryption is not a secret store and that making it one "would be a separate ADR". This is
    that ADR. It adds one domain of Core's, `core:module.secret`, of class `sensitive`.
  - [0080](0080-security-audit.md) §3: two new actions (§5 below).
  - [0102](0102-stage-2-5a-installation-and-operational-setup.md) §15: compromise recovery replaces these
    secrets too (§6 below).
- **Leaves unchanged:** [0107](0107-dashboard-mail-settings.md). Core's own SMTP password stays in its
  file outside PostgreSQL. It has to work before encryption is active, and while no module runs.
- Related: [0148](0148-messages-are-delivered-through-core-routes.md) (provider modules),
  [0061](0061-settings-hierarchy-and-module-settings-routes.md) (a module's settings page).

## Context

A church connects SendGrid by pasting an API key, and Twilio by pasting two. The maintainer decided that
the provider module owns that page and its guidance.

Today a module's secret can only come from the server's environment:
`EKKLESIA_MODULE_SECRET__<MODULE_ID>__<KEY>` (0029). That was right while nothing in Ekklesia was
encrypted. For a church it means editing a file on the server and restarting, which is what the guided
connection is meant to spare it.

Two rules of 0029 stand in the way beside the storage:

- **A missing secret stops the module.** Then its settings page, the one place to type the secret, isn't
  there.
- **Settings are read once, at the start.** "Paste the key, then test it" would need a restart between
  the two.

What 0029 got right stays: a module never learns where a secret comes from, and an answer of the API has
no field that could hold one.

## Decision

### 1. A module asks for it, secret by secret

A secret in the manifest may say that it is entered in Settings:

```json
{ "apiKey": { "type": "secret", "enteredIn": "settings", "label": "API key" } }
```

A secret without `enteredIn` works exactly as today. Nothing changes for an existing module.

### 2. Core keeps it, sealed

- One row for each module and key, in a table of Core's: the sealed value, its revision, when it was set,
  and by which Account.
- It is sealed with the encryption of ADR 0081, in Core's own domain. The seal is bound to the module id,
  the key and the revision, so that a row copied to another module doesn't open.
- **Until encryption is active** (Stage 2.5b) nothing is stored. The page says that the secret is set on
  the server, and the environment variable works as today. Real people's data waits for the same step, so
  no church's sending is held up by this.
- **The server's value wins.** When the environment variable is set, the page shows "Set on the server"
  and has no field, as Settings → Email does today (0107 §1).

### 3. It goes in, and never comes out

- The module's page passes the typed value to Core through its host: set, clear, or ask for the state.
  The value goes to Core's own route, never through the module's.
- **The state is all anyone can read:** set or not, when, and by whom. No route, log, error, export or
  report returns the value, a part of it, or its length.
- Only the platform owner can set or clear one, until ADR 0077's administrative permissions exist.

### 4. A module reads only its own, when it needs it

- The module's server code reads the value at the moment it uses it. A new key works with the next
  message, without a restart. The value comes wrapped, so that printing or logging it shows
  `[protected]` (0081 §5).
- Core binds the module's id. There is no way to list secrets, to name another module, or to read
  anything that isn't declared.
- **A missing one doesn't stop the module.** It runs, says "Not connected" (0148 §4), and sends nothing.
- Settings that decide **where** a provider sends, such as a host name, are fixed in the module's code or
  kept in the same way. Someone who can only write to the database then can't send a church's mail through
  a server of their own (0107 holds the same line).

### 5. What is recorded

`module.secret.set` and `module.secret.clear` in the security audit: which module, which key, which
revision, and who. Never the value.

### 6. Backup, restore, removal

- **A backup** holds the sealed value. It opens only with the keys in the recovery kit
  ([0135](0135-guided-setup-in-the-browser-and-one-recovery-kit.md)).
- **A restore that only proves a backup** reads none, so nothing can reach a provider from it.
- **After a compromise** every one of them counts as known to someone else. Recovery clears them, and
  lists the providers where the church has to make a new key.
- **Removing the module** destroys its secrets, also when its data is kept. Installing it again asks
  again.

## What it is not

- Not a place for a module to keep whatever it likes. Only declared keys exist.
- Not for people's passwords, and not for Core's own secrets on the server.
- Not for a value the module obtains by itself, such as the token of a sign-in with another service. No
  planned provider needs that: the guided Google connection is allowed by the server's address
  ([#301](https://github.com/ZayinSoftware/Ekklesia/issues/301)). When one does, that is a new decision.
- Not a wall between modules. A module is trusted code in the API's process (0084 §3). This keeps a
  secret out of the database, backups, logs and answers, and out of other modules' hands by accident.

## What is approved, and what is not decided

**Approved by the maintainer:** provider pages belong to provider modules; secure storage of credentials
belongs to Core; no provider module keeps credentials in a way of its own; the contract is narrow.

**Not decided, with what is recommended:**

| Question | Recommended |
| --- | --- |
| Where the sealed value is kept: PostgreSQL, or a file as in 0107 | PostgreSQL, sealed: one way to encrypt, and the backup already carries it |
| Whether setting one asks for the password again | Yes, once Core has that step (0078 §5) |
| The manifest version that adds `enteredIn` | The one that is open when this is built |

## Needs first

Stage 2 tasks 50 and 51 (keys, and sealing a field), and activation in Stage 2.5b for use in production.

## How it would be proven

- The value is planted, and then looked for in the database, a backup, logs, errors, the audit and every
  answer of the API: it is nowhere.
- A row copied to another module or key doesn't open.
- A module without its secret starts, shows its page, and works after the key is typed, without a restart.
- A proof restore can't read one.

## Alternatives considered

- **Keep only the environment variable.** It stays as the server's way. As the only way, a church would
  need a terminal to connect its email.
- **Each provider module stores its own key.** Rejected by the maintainer. Each would invent its own
  protection.
- **A file outside PostgreSQL for each module, as 0107.** It would work before encryption is active. But
  0107's file needs a protocol of its own to stay in step with the audit and with backups, and that would
  be repeated for every module, for a time when no real data is sent.
- **A secret manager beside Ekklesia.** One more service for every church to run and back up.
