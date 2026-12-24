# Temporary: every case in its own process, five alternating passes, median reported.
set -euo pipefail
routers="before radix walk direct after memoirist"
for runtime in "bun" "node" "deno run -A --no-check"; do
  name=${runtime%% *}
  echo "### $name"
  echo "| case | old router | radix | radix + cache | direct | direct + cache | memoirist |"
  echo "| --- | ---: | ---: | ---: | ---: | ---: | ---: |"
  for scenario in "static" "one param, same paths" "three routes, same paths" "three routes, new paths" "30% repeated, 70% new" "70% repeated, 30% new"; do
    rm -rf /tmp/r && mkdir /tmp/r
    for pass in 1 2 3 4 5; do
      for router in $routers; do
        $runtime .github/tmp-router.mjs "$router" "$scenario" | tail -1 >> "/tmp/r/$router"
      done
    done
    line="| $scenario |"
    for router in $routers; do
      line="$line $(sort -n "/tmp/r/$router" | sed -n 3p) ($(sort -n "/tmp/r/$router" | sed -n '1p')-$(sort -n "/tmp/r/$router" | sed -n '5p')) |"
    done
    echo "$line"
  done
done
