#!/bin/sh
# Prints freshly generated secrets for the reference deployment's env files (ADR 0044, ADR 0084).
# Writes nothing: paste each line into the file named above it, then install that file root-owned
# with mode 600.
#
#   sh deploy/scripts/gen-secrets.sh
#
# Five database passwords, never one shared:
#   - the bootstrap superuser's, in postgres.env only. It initializes the cluster and runs
#     provisioning through the container's socket; no Ekklesia service ever receives it.
#   - the owner role's, in migrations.env only. Only the migrations and provision services read it.
#   - the runtime role's, in ekklesia.env. The API and the operator commands connect as it.
#   - the sealer role's, in audit.env only. Only the audit worker connects as it (ADR 0084 P4).
#   - the backup role's, in backup.env only. It is read-only (ADR 0102 §6).
# The role names derive from the database name (ADR 0084 D2); these lines assume POSTGRES_DB=ekklesia.
# Modules' database users have passwords derived from one more secret, in module-database.env only
# (ADR 0153 §2). The API, the operator commands, and provisioning read it.
#
# Every value is URL-safe (hexadecimal), so no password needs percent-encoding in a URL.

set -eu

command -v openssl >/dev/null 2>&1 || {
	echo "gen-secrets: openssl is required." >&2
	exit 69
}

hex() {
	openssl rand -hex "$1"
}

superuser_password=$(hex 24)
owner_password=$(hex 24)
runtime_password=$(hex 24)
sealer_password=$(hex 24)
backup_password=$(hex 24)
s3_access_key=$(hex 10)
s3_secret_key=$(hex 32)

cat <<EOF_SECRETS
# ekklesia.env
EKKLESIA_IDENTITY_SECRET=$(hex 32)
DATABASE_URL=postgresql://ekklesia_runtime:$runtime_password@postgres:5432/ekklesia
S3_ACCESS_KEY=$s3_access_key
S3_SECRET_KEY=$s3_secret_key

# audit.env (the audit worker's own role, ADR 0084 P4)
EKKLESIA_SEALER_DATABASE_URL=postgresql://ekklesia_sealer:$sealer_password@postgres:5432/ekklesia

# backup.env (the read-only backup role, ADR 0102 §6)
EKKLESIA_BACKUP_DATABASE_URL=postgresql://ekklesia_backup:$backup_password@postgres:5432/ekklesia

# module-database.env (each installed module's own database user, ADR 0153 §2)
EKKLESIA_MODULE_DATABASE_SECRET=$(hex 32)

# migrations.env
EKKLESIA_MIGRATION_DATABASE_URL=postgresql://ekklesia_owner:$owner_password@postgres:5432/ekklesia

# postgres.env
POSTGRES_PASSWORD=$superuser_password

# object-storage.env
AWS_ACCESS_KEY_ID=$s3_access_key
AWS_SECRET_ACCESS_KEY=$s3_secret_key
EOF_SECRETS
