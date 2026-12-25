#!/usr/bin/env bash
# Which part of the harness sequence slows the body-hash lane, and what V8 is doing when it does.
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
mkdir -p "$out/node" "$out/perf" "$out/trace"
if [ -n "${BUNDLE:-}" ]; then
  cp "$BUNDLE" "$out/nifra.mjs"
else
  bun build bench/http-realworld/serve-node-nifra.ts --target node --outfile "$out/nifra.mjs" >/dev/null
fi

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

# The first two are the known fast and slow cases; then each pair; then the slow case with one V8
# mechanism switched off.
conditions() {
  env_mode=unset probe=1 idle=1 flags=()
  case $1 in
    clean) env_mode=production probe=0 idle=0 ;;
    harness) ;;
    probe-idle) env_mode=production ;;
    probe-noenv) idle=0 ;;
    idle-noenv) probe=0 ;;
    no-memory-reducer) flags=(--no-memory-reducer) ;;
    retain-maps) flags=(--retain-maps-for-n-gc=1000) ;;
    no-flush) flags=(--no-flush-bytecode --no-flush-baseline-code) ;;
  esac
}

# serve <node> <node flags...>
serve() {
  local node=$1
  shift
  local env_args=(NODE_ENV=production)
  if [ $env_mode = unset ]; then env_args=(-u NODE_ENV); fi
  env "${env_args[@]}" $pin_server "$node" --import "./$here/exit.mjs" "$@" \
    ${flags[@]+"${flags[@]}"} "$out/nifra.mjs" 3000 body >"$out/server.log" 2>&1 &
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

printf 'node\tcase\tround\trps\n' >"$out/results.tsv"
for v in $versions; do
  cases="clean harness"
  if [ "$v" = 26.15.1 ]; then
    cases="$cases probe-idle probe-noenv idle-noenv no-memory-reducer retain-maps no-flush"
  fi
  for c in $cases; do
    conditions "$c"
    serve "$(node_for "$v")"
    prepare
    for r in $(seq "$rounds"); do
      rps=$(measure)
      printf '%s\t%s\t%s\t%s\n' "$v" "$c" "$r" "$rps" | tee -a "$out/results.tsv"
    done
    stop
  done
done

# The same two cases again, watched: deopts and GCs from V8, native and JIT stacks from perf.
for v in $versions; do
  for c in clean harness; do
    conditions "$c"
    serve "$(node_for "$v")" --perf-basic-prof --interpreted-frames-native-stack --trace-deopt --trace-gc
    prepare
    for _ in $(seq "$((rounds - 1))"); do measure >/dev/null; done
    if command -v perf >/dev/null; then
      if [ $idle = 1 ]; then sleep "$idle_gap"; fi
      load "$((requests * 4))" >/dev/null &
      loader=$!
      sleep 1
      sudo perf record -q -g -F 1999 -p "$server" -o "$out/perf.data" -- sleep 4 || true
      wait "$loader"
      sudo perf script -f -i "$out/perf.data" 2>/dev/null | gzip >"$out/perf/$v-$c.script.gz" || true
      sudo rm -f "$out/perf.data"
    fi
    stop
    gzip -c "$out/server.log" >"$out/trace/$v-$c.log.gz"
  done
done
rm -rf "$out/node"
