import json
import statistics as st
import sys

for path in sys.argv[1:]:
    with open(path) as f:
        text = f.read()
    start = text.rfind("=== RESULT ===")
    if start >= 0:
        text = text[start + 15 :]
    data = json.JSONDecoder().raw_decode(text.lstrip())[0]
    cells = {}
    for run in data["runs"]:
        for name, workloads in run["results"]["bun"].items():
            for workload, value in workloads.items():
                cells.setdefault((name, workload), []).extend(r["rps"] for r in value["rounds"])

    body = sorted({w for _, w in cells if "body-hash" in w})
    columns = list(dict.fromkeys(w for n, w in cells if n == "nifra")) + body
    names = list(dict.fromkeys(n.removesuffix("-body") for n, _ in cells))
    title = "Real-world" if body else "Normal HTTP"
    print(f"## {title} (Bun) on {data['host']['cpuModel']} - requests/s, % of raw Bun.serve\n")
    print("| framework | " + " | ".join(c.split(" (")[0] + (" +body hash" if c in body else "") for c in columns) + " |")
    print("|---|" + "---|" * len(columns))
    for name in sorted(names, key=lambda n: -st.median(cells[(n, columns[0])])):
        row = []
        for column in columns:
            suffix = "-body" if column in body else ""
            own, raw = cells.get((name + suffix, column)), cells.get(("bun-native" + suffix, column))
            if own is None or raw is None:
                row.append("-")
                continue
            share = st.median(a / b for a, b in zip(own, raw))
            row.append(f"{st.median(own):,.0f} ({share:.0%})")
        print(f"| {name} | " + " | ".join(row) + " |")
    print()
