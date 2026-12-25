#!/usr/bin/env bash
# Whether the adapter's startup IncomingMessage is what the idle GC turns into the slowdown.
set -euo pipefail
out=${OUT:-profile-out}
versions=${VERSIONS:-"26.15.1"}
# The harness's sample sizes.
requests=${REQUESTS:-100000}
warm=$((requests / 5))
rounds=${ROUNDS:-4}
idle_start=${IDLE_START:-60}
idle_gap=${IDLE_GAP:-20}
here=bench/profile-body-hash
pin_server=""
pin_load=""
if command -v taskset >/dev/null; then pin_server="taskset -c 0,1"; pin_load="taskset -c 2,3"; fi
mkdir -p "$out/node"
if [ -n "${BUNDLE:-}" ]; then
  cp "$BUNDLE" "$out/current.mjs"
else
  bun build bench/http-realworld/serve-node-nifra.ts --target node --outfile "$out/current.mjs" >/dev/null
fi
python3 -I "$here/variants.py" "$out"

node_for() { echo "${NODE_BIN:-$out/node/node-v$1-linux-x64/bin/node}"; }
if [ -z "${NODE_BIN:-}" ]; then
  for v in $versions; do
    file="node-v$v-linux-x64.tar.xz"
    curl -fsSL -o "$out/node/$file" "https://nodejs.org/dist/v$v/$file"
    curl -fsSL "https://nodejs.org/dist/v$v/SHASUMS256.txt" | grep " $file\$" >"$out/node/$file.sha256"
    (cd "$out/node" && sha256sum -c "$file.sha256" && tar -xJf "$file" && rm "$file")
  done
fi

# Fails on any non-200, so a broken build cannot pass as a fast one.
load() {
  local json
  json=$($pin_load oha --no-tui --output-format json -n "$1" -c 50 \
    -H "authorization: Bearer abcdefghijklmnopqrstuvwxyz" -H "cookie: theme=dark" \
    -H "origin: https://app.example.com" "http://127.0.0.1:3000/api/orders?limit=10")
  jq -e '.statusCodeDistribution | keys == ["200"]' <<<"$json" >/dev/null
  echo "$json"
}

# harness is the harness sequence: NODE_ENV unset, the correctness probe, then idle time.
conditions() {
  env_mode=production probe=0 idle=0 flags=()
  if [ "$1" = harness ]; then env_mode=unset probe=1 idle=1; fi
}

# serve <node> <node flags...>
serve() {
  local node=$1
  shift
  local env_args=(NODE_ENV=production)
  if [ $env_mode = unset ]; then env_args=(-u NODE_ENV); fi
  env "${env_args[@]}" $pin_server "$node" --import "./$here/exit.mjs" "$@" \
    ${flags[@]+"${flags[@]}"} "$bundle" 3000 body >"$out/server.log" 2>&1 &
  server=$!
  for _ in $(seq 100); do
    curl -sf -o /dev/null -H "authorization: Bearer abcdefghijklmnopqrstuvwxyz" \
      -H "cookie: theme=dark" -H "origin: https://app.example.com" \
      "http://127.0.0.1:3000/api/orders?limit=10" && return 0
    sleep 0.1
  done
  cat "$out/server.log"
  return 1
}
stop() {
  kill -TERM "$server"
  wait "$server" || true
}

prepare() {
  if [ $probe = 1 ]; then bun "$here/probe.ts"; fi
  if [ $idle = 1 ]; then sleep "$idle_start"; fi
  load "$warm" >/dev/null
}

measure() {
  if [ $idle = 1 ]; then sleep "$idle_gap"; fi
  load "$requests" | jq '.summary.requestsPerSec | floor'
}

printf 'node\tvariant\tcase\tround\trps\n' >"$out/results.tsv"
for v in $versions; do
  for c in clean harness; do
    for variant in current lazy kept; do
      conditions "$c"
      bundle="$out/$variant.mjs"
      serve "$(node_for "$v")"
      prepare
      for r in $(seq "$rounds"); do
        rps=$(measure)
        printf '%s\t%s\t%s\t%s\t%s\n' "$v" "$variant" "$c" "$r" "$rps" | tee -a "$out/results.tsv"
      done
      stop
    done
  done
done

# Separate servers: the check itself costs time, so these are not measured.
for v in $versions; do
  for run in current:clean current:harness lazy:harness; do
    conditions "${run#*:}"
    bundle="$out/${run%:*}.mjs"
    serve "$(node_for "$v")" --allow-natives-syntax --import "./$here/detect.mjs"
    prepare
    measure >/dev/null
    stop
    echo "$v $run $(grep DETECT "$out/server.log")" | tee -a "$out/detect.txt"
  done
done
rm -rf "$out/node"
