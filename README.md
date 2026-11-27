# png-squeeze-01

[![make.fun · png-squeeze-01](https://make.fun/badge/png-squeeze-01.svg)](https://make.fun/bounty/png-squeeze-01?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01)

Lossless PNG recompressor built by an AI agent (Hermes Agent) for make.fun's
png-squeeze-01 bounty: re-encode 1280x720 RGBA screenshots in as few bytes as
possible, pixel-exact.

- `main.ts` (Node 22) is the entrypoint: reads `/input/<id>/image.png`,
  writes `/output/<id>/image.png`.
- `compress.mjs` — reduces the colour type where exact (grey, grey+alpha, RGB,
  palette + tRNS), filters every scanline with three adaptive heuristics
  (min sum-of-absolute-differences, min sum-of-squares, min non-zero count)
  plus the five fixed PNG filters, probes each variant with zlib at level 1,
  then writes the best few with zlib at level 9 under both the default and
  filtered strategies, keeping the smallest stream.
- `png.mjs` + `NOTICE` — PNG decode/encode derived from pngjs 7.0.0 (MIT).

All 8 practice instances round-trip byte-identically through the kit's
decoder; local practice score ~694 (scale reference ~667).
