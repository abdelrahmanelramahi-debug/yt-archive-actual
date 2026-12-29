#!/usr/bin/env sh
set -e

# The brain loads one data archive (DATA_ARCHIVE_URL) at startup. We re-download it whenever it has
# CHANGED, so adding or updating channels actually reaches the live site after a redeploy. "Changed"
# is detected from the archive's own headers (size / ETag / Last-Modified) - so overwriting the same
# release asset counts - plus an optional DATA_ARCHIVE_VERSION env you can bump to force a refresh.
# The stamp lives on the persistent volume, so an unchanged archive is never re-downloaded.

mkdir -p output
STAMP="output/.data-stamp"

# A big archive is published in parts (GitHub caps one release file at 2 GiB): the archive URL itself,
# then URL.part2, URL.part3 ... - consecutive pieces of one .tar.gz, joined back together on download.
heads() {
  # empty when the file doesn't exist: -f makes curl fail on a 404 (whose headers must not count)
  h="$(curl -fsSLI "$1" 2>/dev/null)" || return 0
  printf '%s\n' "$h" | tr -d '\r' \
    | grep -iE '^(content-length|last-modified|etag):' | sort | tr '\n' '|' || true
}

want=""
parts=1
ids=""
if [ -n "$DATA_ARCHIVE_URL" ] && [ -n "$DATA_ARCHIVE_TOKEN" ]; then
  # The archive is in a private repository: GitHub's API lists its parts (see private_archive.py).
  # If it can't (say the token ran out), the existing data stays and the next start tries again.
  if list="$(python3 deploy/private_archive.py list)"; then
    ids="$(printf '%s\n' "$list" | cut -d' ' -f1)"
    want="ver=${DATA_ARCHIVE_VERSION:-};url=${DATA_ARCHIVE_URL};private=$(printf '%s\n' "$list" | tr '\n' '|')"
  else
    want="private archive not reachable"
  fi
elif [ -n "$DATA_ARCHIVE_URL" ]; then
  # HEAD the archive (following redirects to the real asset) and fingerprint it, plus any parts.
  val="$(heads "$DATA_ARCHIVE_URL")"
  n=2
  while [ "$n" -le 20 ]; do  # 20 parts = ~38 GB: a hard stop, never an endless probe
    pv="$(heads "$DATA_ARCHIVE_URL.part$n")"
    [ -n "$pv" ] || break
    val="${val};part${n}=${pv}"
    parts=$n
    n=$((n + 1))
  done
  want="ver=${DATA_ARCHIVE_VERSION:-};url=${DATA_ARCHIVE_URL};${val}"
fi

have=""
[ -f "$STAMP" ] && have="$(cat "$STAMP")"

if [ -n "$DATA_ARCHIVE_URL" ] && [ "$want" != "$have" ]; then
  echo "[entrypoint] data archive changed (or first boot) - downloading ..."
  got=0
  rm -f /tmp/archive.tar.gz
  if [ -n "$DATA_ARCHIVE_TOKEN" ]; then
    if [ -n "$ids" ]; then
      got=1
      for id in $ids; do
        python3 deploy/private_archive.py get "$id" /tmp/archive.tar.gz || { got=0; break; }
      done
    fi
  elif curl -fL --retry 3 "$DATA_ARCHIVE_URL" -o /tmp/archive.tar.gz; then
    got=1
    k=2
    while [ "$k" -le "$parts" ]; do
      curl -fL --retry 3 "$DATA_ARCHIVE_URL.part$k" >> /tmp/archive.tar.gz || { got=0; break; }
      k=$((k + 1))
    done
  fi
  # check the (joined) archive reads through cleanly BEFORE clearing the current data
  if [ "$got" = 1 ] && ! gzip -t /tmp/archive.tar.gz 2>/dev/null; then
    echo "[entrypoint] WARNING: downloaded archive is damaged or incomplete."
    got=0
  fi
  if [ "$got" = 1 ]; then
    echo "[entrypoint] extracting ..."
    # The volume only has room for ONE copy of the data, so clear the previous channel directories
    # first - extracting on top of them (plus channels since removed, plus any half-written leftovers)
    # overflowed it. Top-level files such as the spend ledger are kept; every directory here came
    # from a previous archive. The stamp goes too, so a failed extract is retried on the next start.
    find output -mindepth 1 -maxdepth 1 -type d -exec rm -rf {} +
    rm -f "$STAMP"
    tar -xzf /tmp/archive.tar.gz -C output
    rm -f /tmp/archive.tar.gz
    printf '%s' "$want" > "$STAMP"
    echo "[entrypoint] data refreshed."
  else
    # Don't take the service down over a bad refresh - serve the data we already have.
    rm -f /tmp/archive.tar.gz
    echo "[entrypoint] WARNING: download failed - keeping existing data."
  fi
elif [ -n "$DATA_ARCHIVE_URL" ]; then
  echo "[entrypoint] data archive unchanged - reusing existing data."
else
  echo "[entrypoint] WARNING: no DATA_ARCHIVE_URL set - search will be empty until data is loaded."
fi

unset DATA_ARCHIVE_TOKEN  # the server itself has no use for it
exec uvicorn server:app --host 0.0.0.0 --port "${PORT:-8000}"
