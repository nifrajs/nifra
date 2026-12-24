#!/usr/bin/env bash
# What changes between two Node releases for the body-hash lanes: throughput, CPU profiles, perf.
set -euo pipefail
out=${OUT:-profile-out}
versions=${VERSIONS:-"26.15.0 26.15.1"}
requests=${REQUESTS:-400000}
rounds=${ROUNDS:-5}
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

# serve <log> <node> <node args...>
serve() {
  local log=$1 node=$2
  shift 2
  NODE_ENV=production $pin_server "$node" --import "./$here/exit.mjs" "$@" >"$log" 2>&1 &
  server=$!
  for _ in $(seq 100); do
    curl -s -o /dev/null http://127.0.0.1:3000/ && return 0
    sleep 0.1
  done
  cat "$log"
  return 1
}
stop() {
  kill -TERM "$server"
  wait "$server" || true
}

# micro-* is the response write alone, with no framework.
server_args() {
  case $1 in
    nifra) args=("$out/nifra.mjs" 3000 body) ;;
    fastify) args=(bench/http-realworld/serve-node.ts fastify-body 3000) ;;
    micro-*) args=("$here/micro.mjs" "${1#micro-}") ;;
  esac
}

printf 'round\tnode\tserver\trps\tcpu_us_per_req\n' >"$out/results.tsv"
warm=$((requests / 4))
for r in $(seq "$rounds"); do
  for v in $versions; do
    for s in nifra fastify micro-nifra micro-latin1 micro-fastify; do
      server_args "$s"
      serve "$out/server.log" "$(node_for "$v")" "${args[@]}"
      load "$warm" >/dev/null
      rps=$(load "$requests" | jq '.summary.requestsPerSec | floor')
      stop
      cpu=$(awk '/CPUUS/{print $2}' "$out/server.log")
      per=$(awk -v c="$cpu" -v n=$((warm + requests)) 'BEGIN{printf "%.2f", c / n}')
      printf '%s\t%s\t%s\t%s\t%s\n' "$r" "$v" "$s" "$rps" "$per" | tee -a "$out/results.tsv"
    done
  done
done

# perf is best effort: it names the C++ and kernel time the JS profile lumps together.
mkdir -p "$out/perf"
for v in $versions; do
  for s in nifra fastify micro-nifra; do
    server_args "$s"
    serve "$out/server.log" "$(node_for "$v")" --cpu-prof --cpu-prof-dir="$out/prof/$v-$s" "${args[@]}"
    load "$requests" >/dev/null
    stop
    if command -v perf >/dev/null; then
      serve "$out/server.log" "$(node_for "$v")" --perf-basic-prof "${args[@]}"
      load "$warm" >/dev/null
      sudo perf record -q -F 4999 -p "$server" -o "$out/perf.data" -- sleep 6 &
      recorder=$!
      load "$requests" >/dev/null
      wait "$recorder" || true
      sudo perf report -f -i "$out/perf.data" --no-children --sort dso,sym --percent-limit 0.3 \
        >"$out/perf/$v-$s.txt" 2>/dev/null || true
      sudo rm -f "$out/perf.data"
      stop
    fi
  done
done
rm -rf "$out/node"
