#!/usr/bin/env bash
# Starts a built client image and checks what its nginx really sends (#136):
# gzip on the scripts, and the security headers on the page, on a file under
# /assets/ and on a deep link. `docker build` alone proves none of this.
#
#   docker build -f app/client/Dockerfile.prod -t cmas-client:check .
#   bash scripts/check-client-image.sh cmas-client:check
set -euo pipefail

image="${1:?usage: check-client-image.sh IMAGE}"
# Port 0: Docker picks a free one, so a dev server on 5173 is not in the way.
id=$(docker run --rm -d -p 127.0.0.1:0:5173 "$image")
trap 'docker stop "$id" >/dev/null' EXIT
base="http://$(docker port "$id" 5173/tcp | head -n 1)"

for _ in $(seq 1 30); do
  curl -fsS -o /dev/null "$base/" 2>/dev/null && break
  sleep 0.5
done

failed=0
# expect PATH HEADER-REGEX...: every pattern must match one response header line.
expect() {
  local path="$1" headers
  shift
  headers=$(curl -fsS -o /dev/null -D - -H 'Accept-Encoding: gzip' "$base$path" | tr -d '\r')
  for pattern in "$@"; do
    if grep -qiE "^$pattern" <<<"$headers"; then
      echo "ok    $path  $pattern"
    else
      echo "FAIL  $path  $pattern"
      failed=1
    fi
  done
}

security=(
  'X-Content-Type-Options: nosniff$'
  'Referrer-Policy: strict-origin-when-cross-origin$'
  'X-Frame-Options: SAMEORIGIN$'
  'Content-Security-Policy-Report-Only: default-src '
)
script=$(curl -fsS "$base/" | grep -oE '/assets/[^"]+\.js' | head -n 1)
[ -n "$script" ] || { echo "FAIL  / names no script under /assets/"; exit 1; }

expect / 'Content-Type: text/html' "${security[@]}"
expect /courses 'Content-Type: text/html' "${security[@]}"
expect "$script" 'Content-Encoding: gzip$' 'Cache-Control: public, immutable$' "${security[@]}"

exit "$failed"
