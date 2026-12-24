#!/usr/bin/env bash
# Which harness condition slows the body-hash lane: NODE_ENV, the correctness probe, or idle time.
set -euo pipefail
out=${OUT:-profile-out}
versions=${VERSIONS:-"26.13.0 26.15.1"}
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
mkdir -p "$out/node" "$out/prof"
bun build bench/http-realworld/serve-node-nifra.ts --target node --outfile "$out/nifra.mjs" >/dev/null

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

# clean is how the earlier runs measured; harness is every harness condition at once.
conditions() {
  env_mode=production probe=0 idle=0
  case $1 in
    noenv) env_mode=unset ;;
    probe) probe=1 ;;
    idle) idle=1 ;;
    harness) env_mode=unset probe=1 idle=1 ;;
  esac
}

# serve <node> <node args...>
serve() {
  local node=$1
  shift
  local env_args=(NODE_ENV=production)
  if [ $env_mode = unset ]; then env_args=(-u NODE_ENV); fi
  env "${env_args[@]}" $pin_server "$node" --import "./$here/exit.mjs" "$@" >"$out/server.log" 2>&1 &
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

server_args() {
  case $1 in
    nifra) args=("$out/nifra.mjs" 3000 body) ;;
    fastify) args=(bench/http-realworld/serve-node.ts fastify-body 3000) ;;
  esac
}

# prepare: what happens to a fresh server before its first measured round.
prepare() {
  if [ $probe = 1 ]; then bun "$here/probe.ts"; fi
  if [ $idle = 1 ]; then sleep "$idle_start"; fi
  load "$warm" >/dev/null
}

printf 'node\tserver\tcase\tround\trps\n' >"$out/results.tsv"
for v in $versions; do
  for c in clean noenv probe idle harness; do
    for s in nifra fastify; do
      conditions "$c"
      server_args "$s"
      serve "$(node_for "$v")" "${args[@]}"
      prepare
      for r in $(seq "$rounds"); do
        if [ $idle = 1 ]; then sleep "$idle_gap"; fi
        rps=$(load "$requests" | jq '.summary.requestsPerSec | floor')
        printf '%s\t%s\t%s\t%s\t%s\n' "$v" "$s" "$c" "$r" "$rps" | tee -a "$out/results.tsv"
      done
      stop
    done
  done
done

for v in $versions; do
  for c in clean harness; do
    conditions "$c"
    server_args nifra
    serve "$(node_for "$v")" --cpu-prof --cpu-prof-dir="$out/prof/$v-$c" "${args[@]}"
    prepare
    for _ in $(seq "$rounds"); do
      if [ $idle = 1 ]; then sleep "$idle_gap"; fi
      load "$requests" >/dev/null
    done
    stop
  done
done
rm -rf "$out/node"
