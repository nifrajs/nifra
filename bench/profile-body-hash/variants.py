"""Writes the bundle variants: the startup IncomingMessage removed (the candidate fix) or kept alive."""

import sys

out = sys.argv[1]
source = open(f"{out}/current.mjs").read()


def replace(text, old, new):
    assert text.count(old) == 1, old
    return text.replace(old, new)


start = source.index("var INCOMING_SLOTS = (() => {")
end = source.index("function sameHeaderName(", start)
lazy = source[:start] + "var INCOMING_SLOTS;\n" + source[end:]
lazy = replace(
    lazy,
    "function nodeRequestHeader(req, name) {\n  const slots = req;",
    """function nodeRequestHeader(req, name) {
  if (INCOMING_SLOTS === undefined) {
    const symbols = Object.getOwnPropertySymbols(req);
    const count = symbols.find((symbol) => symbol.description === "kHeadersCount");
    const built = symbols.find((symbol) => symbol.description === "kHeaders");
    if (count !== undefined && built !== undefined) INCOMING_SLOTS = { count, built };
  }
  const slots = req;""",
)
open(f"{out}/lazy.mjs", "w").write(lazy)
kept = replace(source, "new IncomingMessage(null)", "(globalThis.__kept = new IncomingMessage(null))")
open(f"{out}/kept.mjs", "w").write(kept)
