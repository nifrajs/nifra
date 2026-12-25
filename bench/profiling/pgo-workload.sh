#!/usr/bin/env bash
# PGO training: the nifra entry under the benchmark's load on the two ranked routes.
# NIFRA_RUST_ENGINE_PATH names the instrumented addon; its profile is written at a clean exit.
set -euo pipefail
cd "$APPS/nifra"
NODE_APP=app.mjs NODE_ENV=production node cluster.mjs &
server=$!
for _ in $(seq 100); do curl -sf http://127.0.0.1:3000/ >/dev/null && break; sleep 0.1; done
zrk --plain --closed -t 3 -c 64 -d 10s --method GET --script "$LOAD/.load_scripts/default.lua" http://127.0.0.1:3000/ "$LOAD"
zrk --plain --closed -t 3 -c 64 -d 10s --method POST --script "$LOAD/.load_scripts/user_post.lua" http://127.0.0.1:3000/user "$LOAD"
kill -TERM "$server"
wait "$server" || true
