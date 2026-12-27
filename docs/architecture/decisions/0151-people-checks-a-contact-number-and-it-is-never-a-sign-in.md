# 0151: People checks that a contact number is someone's, and it never becomes a way to sign in

- Status: **Proposed.** Written because the maintainer asked on 2026-12-27 whether Better Auth's
  verification can be reused for a contact number, and for a narrow alternative if it can't. It is
  accepted only by its own later approval. Nothing here is built before that, and nothing needs it before
  texting (ROADMAP §17A).
- Date: 2026-12-27
- **Would amend, once accepted:** nothing. It keeps [0074](0074-account-and-person-boundary.md), where
  "contact-method verification" belongs to People and never to Core.
- **Leaves unchanged:** [0131](0131-two-step-sign-in-and-the-8-character-minimum.md) (no code by text or
  email as a second step), [0038](0038-email-verification-and-password-recovery.md) (verifying the
  sign-in email).
- **Needs beside it:** [0148](0148-messages-are-delivered-through-core-routes.md) and
  [0150](0150-what-a-message-is-for-decides-how-it-may-be-sent.md) §1, its class *contact check*.
- **Read on 2026-12-27,** not from memory: Better Auth 1.7.19's `phone-number` plugin, from its published
  package, and Twilio's page on
  [fraud by text messages](https://www.twilio.com/docs/messaging/guides/preventing-messaging-fraud.md).

## Context

Someone types a phone number into a form. Before the church texts it, it wants to know that the number is
theirs and typed correctly: send a code, ask for it back.

**The rule to keep:** People owns contact information. Core owns signing in. Providers deliver messages.

**Can Better Auth do it?** It is Core's library for accounts, and it has a plugin for phone numbers. It
can't be used for this:

- It writes `phoneNumber` and `phoneNumberVerified` on the **Account**. 0074 keeps numbers out of Core,
  and a person without an Account couldn't have one checked.
- Installing it opens addresses for **signing in with a number** and **resetting a password by text**. No
  option turns them off.
- A correct code signs the person in, unless each call says otherwise.
- It keeps the code readable in its table.

Its email verification is tied to the Account's sign-in email in the same way.

**Twilio Verify** does the whole check as a paid service. It would tie this to one provider, and isn't
needed.

## Decision

### 1. People runs the check

People makes the code, keeps what is needed to compare it, decides, and records the result, all in its
own tables. **Core learns nothing new:** no number, no code, no "verified". It delivers one more class of
message.

- **The code:** six random digits. It works once, for ten minutes, for one number and one purpose. A new
  code ends the one before. Five wrong tries end it too.
- **Kept only as a token** made with a key (0081 §5), never readable. A plain hash of six digits can be
  guessed in a moment.
- **The answer is the same** whether the number is known, new, or blocked, so a form can't be used to find
  out who is in People.
- **The result** is "this number was confirmed, then and in this way", on that number. Changing the number
  removes it. A confirmed number may get personal messages that were approved before the change (ADR 0150
  §3).
- **Checking waits until texting works.** The public form that collects consent has to be open before a
  carrier lets the church send its first text (ADR 0150 §5). Until then a number is "not checked yet", and
  gets nothing.

### 2. Core sends it, with Core's words

- The class *contact check* can be used only by the module that owns contact details. It passes the code,
  not a text. Core puts it into a fixed message with the church's name. So the class can't carry anything
  else.
- It is sent at once or not at all. A code that waited in a queue is useless.
- An opt-out still counts. Someone who texted STOP is told on the page how to start again.

### 3. Limits against guessing and paid-for texts

Fraudsters fill in public forms to make a church pay for thousands of texts to numbers they earn from.
Core counts for every module, because it sees every send, and stops the message before it costs
anything. Starting values:

| Limit | At first |
| --- | --- |
| Countries | The church's own. Others are switched on one by one |
| One number | 3 codes an hour, 10 a day, each after a longer wait |
| One visitor of a public form | 5 codes an hour |
| Numbers that differ only in their last digits | 10 an hour |
| The whole installation | 100 a day, and never above the route's own limits |

None of these can keep anyone out of an Account: no code by text is ever needed to sign in or to recover
one (§4). At a limit the form says to try later, and the owner sees it in Settings. A public form also
needs a check that a person is filling it in. How that is done without a third party is for the form's
own design.

### 4. What a confirmed number never does

It does **not**:

- let anyone sign in, or link an Account to a person;
- become a second step at sign-in;
- change how an Account is recovered;
- count as consent to be texted. The form asks for that separately, and People records it separately
  (ADR 0150 §5).

If Ekklesia ever offers signing in by phone, that is a decision of its own, with its own ADR.

## What is approved, and what is not decided

**Approved by the maintainer:** the four things of §4; codes that are short-lived, single-use, protected,
and limited; no Twilio Verify; Better Auth stays responsible for accounts.

**Not decided:** whether Core or People runs the check. The maintainer asked for a narrow capability, and
both would be one. This proposes People. The limits are starting values, to be set again before texting is
built. Checking an extra email address the same way is possible, and waits for a need.

## Consequences

- People can check a number with any provider that sends texts.
- Core's tables, sign-in and Better Auth settings don't change.
- Another module that wants a number checked asks People, which owns the number.

## How it would be proven

- Tests for a wrong, late, used, replaced and guessed code, and for every limit.
- After a number is confirmed: the Account, its sign-in methods, its recovery and the consent record are
  the same as before.
- Core's test for 0074 passes unchanged. Better Auth's list of plugins doesn't change.

## Alternatives considered

- **Better Auth's plugin,** with its extra addresses blocked by Core. It still puts the number on the
  Account, and one forgotten address would be a way to sign in.
- **A service of Core's that runs the check for every module.** The code for it would be in one place. But
  Core would hold numbers being checked, which 0074 gives to People, and only one module needs it.
- **Better Auth's verification table, without the plugin.** It would mix codes for contact details with
  tokens that open Accounts, in a table that belongs to signing in.
- **Trust the number until a text fails.** A mistyped number is somebody else's, who then gets the
  church's messages.
