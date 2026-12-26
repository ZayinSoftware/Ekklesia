# 0139: Large files are uploaded in pieces, through Core

- Status: Accepted on the maintainer's approval of the pull request that adds it. It records the
  maintainer's decision of 2026-12-25 (20:27 UTC), made together with 0138's.
- Date: 2026-12-26
- **Amends:** [0042](0042-bounded-streaming-request-bodies.md) (which names media over 32 MiB as having
  no path in), [0030](0030-host-provided-module-object-storage.md) (a module may receive an object it
  did not write itself), and [0017](0017-public-request-perimeter-hardening.md) (the API's
  `requestTimeout`, §5).
- **Related:** [0031](0031-direct-object-delivery.md),
  [0102](0102-stage-2-5a-installation-and-operational-setup.md) (every write goes through the API's own
  client), [0138](0138-devices-rooms-and-managed-computers.md) §10 (computers check files piece by piece). ROADMAP §7A.D.

## Context

Production needs videos of several gigabytes. A module route accepts at most 32 MiB in one request,
and ADR 0042 keeps that on purpose. Raising it would not help:

- the API closes a request after 30 seconds;
- Cloudflare refuses a request body over 100 MB on its Free and Pro plans;
- one dropped connection would lose the whole file.

Object storage already has the answer: S3 multipart upload, where a file arrives in parts and exists
only when it is completed. A trial against the pinned SeaweedFS 4.53, with the AWS client Core already
uses, passed: parts out of order, a part sent again, the list of parts, nothing visible before
completion, the correct size and content after it, a range read, and an abort that left nothing.

## Decision

### 1. A module declares an upload

The manifest declares it: an id, the module's own bucket, the largest file, the content types, and the
module permission that allows it. The largest file may be at most **10 GiB**. A module that declares
none has no such path. This waits for the next manifest version, as 0138 §4's declarations do.

### 2. Core runs it

Core serves the routes, so every module gets one tested implementation, and no module handles pieces.

1. **Begin:** the browser names the declared upload, the file's name, type, and size. Core checks the
   permission, type, size, and the limits in §5, and answers with an upload id.
2. **Send:** each piece is **8 MiB**, the last one smaller, sent with its number and its SHA-256. Core
   streams it to storage, counts it as ADR 0042 does, and refuses it when the digest differs. Pieces may
   arrive in any order, and sending one again replaces it. At most four are sent at once, and after one
   times out the browser sends one at a time.
3. **Ask:** the browser can ask which pieces arrived, which is how an upload resumes.
4. **Complete:** Core completes the file when every piece is present and the sizes agree. Only then does
   the object exist.
5. **Cancel** aborts it.

Every request is authorized again: the same account, still signed in, still holding the permission,
from a trusted origin. An upload id alone is worth nothing. A signed-out or demoted person's upload
stops at the next piece.

### 3. The module accepts the file

A completed upload is not yet the module's. The browser gives the upload id to the module's own route,
and the module accepts it through its storage service, which returns the key, the name, the type, the
size, and the digests. Only the module that declared the upload can accept it, once. The module then
writes its own record, as it does for any object (ADR 0030).

The name and type are what the browser said. A module that needs to know what a file really is must
look, as with any upload.

### 4. The digests are kept

Core keeps each piece's SHA-256 with the upload, and the module receives them. A file's identity is the
SHA-256 of that list. A computer that downloads the file can check it piece by piece and resume, and
Core never reads the file back to hash it.

### 5. Limits and cleaning up

- One account may have three uploads open, and an installation twenty.
- **An upload with no new piece for 24 hours is aborted.** A completed one that no module accepted is
  deleted after 24 hours. A sweep does both, as the audit's and the pairing requests' do, and it also
  aborts multipart uploads that storage holds and Core does not know. After a restore, where the
  database may name uploads whose pieces are gone, it removes them.
- When storage is full or unreachable, the piece fails with "Storage is full" or "Try again", and the
  upload can be resumed.
- **`requestTimeout` rises from 30 to 120 seconds** for the API, so that one piece fits a connection of
  about 0.6 Mbit/s rather than 2.3. Node has one such limit for the whole server, so it rises for every
  route. The headers timeout does not change.

### 6. No signed upload address

The browser never writes to storage directly. ADR 0102 relies on every write passing through the API's
client, and the storage origin accepts only signed reads. The cost is that the bytes pass through the
API, one bounded piece at a time and never held whole.

## Consequences

- Production, and later Media, take large files with no code of their own for pieces.
- The 32 MiB limit on a single request is unchanged, and so is every existing route.
- **Uploaded videos are in the installation's backup.** The first backup after a large upload is slower,
  and the backup share needs the room. The installer's guide says so.
- Deployments behind their own proxy need no new setting: a piece is smaller than the 32 MB the guide's
  example already allows.
- Core gains two tables, one sweep, and a small set of routes that move many bytes. They need load
  tests with a file of the largest size.
- A client that sends its body slowly can hold a connection for two minutes instead of half a minute.
  ADR 0017's other limits still apply, and an unauthorized caller's body is never read.

## Alternatives

- **Raise the request limit.** Rejected for the three reasons in Context.
- **Signed uploads straight to storage.** Faster, but it opens the storage origin to writes and breaks
  what ADR 0102's backups rely on.
- **The tus protocol.** A good standard, but it appends in order to one resource, and would need a second
  mechanism in front of S3's own parts.
- **Each module builds its own.** Rejected: the hard parts are authorization, cleaning up, and resuming,
  and they should exist once.
- **Copy videos onto the computers by hand.** What happens today. The file then has no record, no
  backup, and no way back after a computer is replaced.
- **Smaller pieces and the 30 second limit.** S3's smallest piece is 5 MiB, which still needs about
  1.4 Mbit/s for one piece at a time. A church's upload speed is often its weakest link.

## Not included

Turning a video into another format, thumbnails, streaming to a browser at several qualities, and
downloading from a web address on the server. Each is a module's own work or a later decision.
