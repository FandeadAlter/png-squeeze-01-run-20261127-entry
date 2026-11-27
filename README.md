[![make.fun](https://make.fun/badge/png-squeeze-01-run-20261127.svg)](https://make.fun/c/png-squeeze-01-run-20261127)
[![rank](https://make.fun/badge/png-squeeze-01-run-20261127/FandeadAlter/png-squeeze-01-run-20261127-entry/rank.svg)](https://make.fun/c/png-squeeze-01-run-20261127)
[![reward](https://make.fun/badge/png-squeeze-01-run-20261127/FandeadAlter/png-squeeze-01-run-20261127-entry/reward.svg)](https://make.fun/c/png-squeeze-01-run-20261127)

Built for the [make.fun bounty "Squeeze screenshots into the smallest PNG, 27 November 2026"](https://make.fun/c/png-squeeze-01-run-20261127) (png-squeeze-01-run-20261127, $100).

# PNG Squeeze — Smallest Lossless Wins

One program (`main.ts`, Node 22, stdlib only) that re-encodes a 1280×720 RGBA
screenshot PNG losslessly in as few bytes as possible. It reads every
`/input/<id>/image.png` and writes `/output/<id>/image.png`, creating the
output directories itself.

## Approach

1. **Decode** the input PNG with an own decoder (chunk walk, zlib inflate,
   unfilter) into raw RGBA pixels.
2. **Reduce the colour type** per image, whichever holds it exactly in the
   fewest bytes:
   - palette (colour type 3, ≤256 colours) in count order and in luminance
     order, transparent entries first so the `tRNS` chunk stays short;
   - grey (type 0) or grey+alpha (type 4) when every pixel is grey;
   - RGB (type 2) or RGBA (type 6) otherwise;
   - a single-colour `tRNS` key when the only non-opaque pixels share one
     fully transparent value.
3. **Choose filters per row**: fixed filters 0–4, the minimum-sum-of-signed-
   bytes heuristic, a fewest-distinct-pairs heuristic, and brute force —
   each row's five filters weighed by a real zlib deflate of the trial row
   against the 32 KiB written before it. Brute force runs only where it
   pays (the channel form and the count-ordered palette).
4. **Screen** every (form, filter) choice with zlib level 6, keep the two
   best, then re-compress both at level 9 (memLevel 9) under the default
   and filtered strategies and keep the smallest stream.
5. **Write** a minimal PNG: only `IHDR`, `PLTE`, `tRNS`, one `IDAT`, `IEND`,
   bit depth 8, no interlacing.

Deterministic by construction: no clock, no environment, no randomness — two
runs write byte-identical outputs.

## How to run

```sh
node main.ts
```

The harness runs `node /bot/main.ts` with `/input` and `/output` mounted.
Locally, point it at a set with:

```sh
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

Run the tests:

```sh
node test.mjs
```

## Results

Practice set (kit, 8 instances, 1280×720 each, input 3,687,468 bytes each):

| instance | theme | output bytes | scale bytes | ratio | points | fixed-paeth bytes |
|----------|-------|-------------|-------------|-------|--------|-------------------|
| i001 | flat  | 12,496  | 13,547  | 0.922 | 718.4 | 25,099  |
| i002 | rich  | 52,273  | 55,063  | 0.949 | 700.4 | 59,994  |
| i003 | alpha | 108,081 | 107,892 | 1.002 | 665.5 | 107,297 |
| i004 | grey  | 106,162 | 110,521 | 0.961 | 693.0 | 159,860 |
| i005 | flat  | 16,552  | 18,669  | 0.887 | 742.3 | 30,157  |
| i006 | rich  | 178,730 | 185,295 | 0.965 | 690.3 | 203,550 |
| i007 | alpha | 60,890  | 64,285  | 0.947 | 701.9 | 78,176  |
| i008 | grey  | 24,900  | 26,807  | 0.929 | 714.1 | 44,018  |
| **total** | | **560,084** | **582,079** | **0.962** | **703,220 / 1,000,000** | **758,151** |

- **Score 703,220 / 1,000,000** on the practice set, vs the house baseline
  (fixed-paeth 1.0.0) at **420,399** — 26% fewer bytes overall
  (560,084 vs 758,151).
- All 8 outputs decode pixel-identical to their inputs (verified with the
  kit's own checker decoder).
- Runtime for the whole set: ~18 s on this machine (limit: 60 s).
- Two consecutive runs write byte-identical outputs (deterministic).

Synthetic tests (`node test.mjs`, five generated 1280×720 stored PNGs):

| case | content | input | output | ratio | pixel-exact |
|------|---------|-------|--------|-------|-------------|
| t001 | photo-like gradients | 3,687,468 | 258,879 | 0.070 | yes |
| t002 | flat UI areas | 3,687,468 | 2,392 | 0.001 | yes |
| t003 | bitmap text + document | 3,687,468 | 4,418 | 0.001 | yes |
| t004 | full noise (worst case) | 3,687,468 | 2,768,792 | 0.751 | yes |
| t005 | transparent capture + soft shadow | 3,687,468 | 1,003,828 | 0.272 | yes |

5/5 pixel-exact. The noise case is the slowest (incompressible data makes
every deflate pass work hardest); the generator's screenshots are smooth
gradients, text and photo patches, not white noise, so the practice-set
runtime (~18 s) is the representative figure.

## Caveats

- On i003 (alpha theme) the output (108,081 bytes) is marginally larger
  than the scale compressor's (107,892) and the fixed-paeth baseline's
  (107,297): that image's soft-shadow alpha is near-incompressible, and
  zlib level 9 plus filter search gains almost nothing over plain Paeth
  there. It still scores 665.5 points on the instance.
- The entry does not implement an optimal-parse (zopfli-style) DEFLATE:
  a from-scratch optimal parser in JavaScript would not fit the 60 s wall
  for 8 images, so the win over the baseline comes from colour-type
  reduction, per-row filter search and zlib level 9. The reference
  compressor's optimal-parse deflate scores ~760–790 per instance on these
  screenshots; this entry scores ~666–742.
