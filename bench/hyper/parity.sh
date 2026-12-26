# Status, content type and body of requests that both servers must answer alike.
base=http://127.0.0.1:3000
items() { python3 -c 'import json,sys;print(json.dumps({"items":[{"id":int(sys.argv[1])+i} for i in range(int(sys.argv[2]))]}))' "$@"; }
show() { curl -s -o parity.body -w '%{http_code} %{content_type} ' "$@"; python3 -c 'import hashlib;print(hashlib.sha256(open("parity.body","rb").read()).hexdigest()[:16])'; }
for q in '?seed=abcdefgh' '?seed=abc' '' '?seed=abcdefgh&x=1'; do show "$base/serialization$q"; done
j='content-type: application/json'
show -H "$j" --data-binary "$(items 100000 100)" $base/deserialization
show -H "$j" --data-binary "$(items 100000 99)" $base/deserialization
show -H "$j" --data-binary "$(items 999999 100)" $base/deserialization
show -H "$j" --data-binary '{' $base/deserialization
show -H 'content-type: text/plain' --data-binary '{}' $base/deserialization
