#!/usr/bin/env sh
# Set PGHOST, PGDATABASE, PGUSER, PGPASSWORD and PGSSLMODE=verify-full via secret injection.
# Encrypt the destination volume or use an encrypted backup service. Never commit dumps.
set -eu
umask 077
destination="${1:?Pass an absolute backup destination outside the source checkout}"
case "$destination" in /*) ;; *) echo 'Use an absolute destination' >&2; exit 1;; esac
pg_dump --format=custom --file="$destination"
echo 'Database export completed. Verify encrypted storage and test restoration separately.'
