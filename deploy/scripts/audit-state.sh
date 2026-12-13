#!/bin/sh
#
# The security audit's state, for a quiesced backup (`deploy/ekklesia-install`, ADR 0102 §5 step 4;
# review of #143). It runs inside the backup job's container, as the backup role, which reads and never
# writes (ADR 0102 §6): the job mounts it read-only and gives it the connection, the password already
# in the job's own PGPASSFILE, never an argument.
#
#   sh audit-state.sh '<libpq connection string>'
#
# One line, from one snapshot (a READ ONLY transaction holding one statement):
#
#   <unsealed>|<head seq>|<head link hash>|<checkpoint seq>|<checkpoint link hash>|<installation id>
#
#   unsealed            how many audit records have no link yet (the sealer has not sealed them)
#   head seq, hash      the chain's newest link, its link hash in lower-case hex; empty with no link
#   checkpoint ...      the newest checkpoint in the database, the same way; empty with none
#   installation id     the installation the audit belongs to, which a checkpoint file must name too
#
# or `unreadable`, when the database could not say. It prints no record, only those facts.

set -eu

psql --no-psqlrc -Atq -F '|' --set ON_ERROR_STOP=1 --set VERBOSITY=terse --set SHOW_CONTEXT=never \
  --no-password "$1" <<'SQL' 2>/dev/null || echo unreadable
BEGIN READ ONLY;
SELECT (SELECT count(*) FROM ekklesia_core_security_audit AS a
         WHERE NOT EXISTS (SELECT 1 FROM ekklesia_core_security_audit_link AS l WHERE l.record_id = a.id)),
       h.seq, encode(h.link_hash, 'hex'), c.seq, encode(c.link_hash, 'hex'),
       (SELECT installation_id::text FROM ekklesia_core_installation WHERE id = 'singleton')
  FROM (SELECT 1) AS one
  LEFT JOIN (SELECT seq, link_hash FROM ekklesia_core_security_audit_link ORDER BY seq DESC LIMIT 1) AS h ON true
  LEFT JOIN (SELECT seq, link_hash FROM ekklesia_core_security_audit_checkpoint ORDER BY number DESC LIMIT 1)
    AS c ON true;
COMMIT;
SQL
