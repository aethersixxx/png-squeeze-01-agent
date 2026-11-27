// png-squeeze-01 entry: lossless PNG requantizer. Decodes the stored RGBA PNG, reduces the
// colour type where exact (grey / grey+alpha / RGB / palette with tRNS), filters each row with
// the minimum-sum-of-absolute-differences heuristic over the five PNG filters, then deflates at
// level 9 under every zlib strategy and keeps the smallest stream. Filter heuristics and the
// chunk writer derive from pngjs 7.0.0 (MIT, NOTICE).
import { deflateSync } from 'node:zlib';
import { pngOf, ihdrOf } from './png.mjs';

// pngjs filter-pack.js paeth predictor, generalized to any bpp.
function paethPredictor(left, above, upLeft) {
  const paeth = left + above - upLeft;
  const pLeft = Math.abs(paeth - left);
  const pAbove = Math.abs(paeth - above);
  const pUpLeft = Math.abs(paeth - upLeft);
  if (pLeft <= pAbove && pLeft <= pUpLeft) return left;
  if (pAbove <= pUpLeft) return above;
  return upLeft;
}

// Filter one scanline with filter `type`; returns the filtered bytes. `above` is the raw
// previous scanline (pixel bytes), null on the first row.
function filterRow(px, pxPos, byteWidth, bpp, type, above) {
  const out = new Uint8Array(byteWidth);
  for (let x = 0; x < byteWidth; x++) {
    const raw = px[pxPos + x];
    const left = x >= bpp ? px[pxPos + x - bpp] : 0;
    const up = above ? above[x] : 0;
    const upleft = above && x >= bpp ? above[x - bpp] : 0;
    let v;
    switch (type) {
      case 0: v = raw; break;
      case 1: v = raw - left; break;
      case 2: v = raw - up; break;
      case 3: v = raw - ((left + up) >> 1); break;
      case 4: v = raw - paethPredictor(left, up, upleft); break;
    }
    out[x] = v & 0xff;
  }
  return out;
}

// Score a filtered row: sum of absolute values as signed bytes.
function rowCost(row) {
  let sum = 0;
  for (let i = 0; i < row.length; i++) {
    const v = row[i];
    sum += v < 128 ? v : 256 - v;
  }
  return sum;
}

// Row-cost variants: sum of absolute values, sum of squares, count of non-zero bytes.
function rowCostAbs(row) { let s = 0; for (let i = 0; i < row.length; i++) { const v = row[i]; s += v < 128 ? v : 256 - v; } return s; }
function rowCostSqr(row) { let s = 0; for (let i = 0; i < row.length; i++) { const v = row[i]; s += v * v; } return s; }
function rowCostNz(row) { let s = 0; for (let i = 0; i < row.length; i++) if (row[i] !== 0) s++; return s; }

// Full filtered stream with per-row filter choice by the minimum-sum heuristic.
function filterData(px, width, height, bpp, costFn) {
  costFn = costFn || rowCostAbs;
  const byteWidth = width * bpp;
  const rows = new Uint8Array((byteWidth + 1) * height);
  let pos = 0;
  for (let y = 0; y < height; y++) {
    const pxPos = y * byteWidth;
    const above = y > 0 ? px.subarray(pxPos - byteWidth, pxPos) : null;
    let bestType = 0;
    let bestRow = null;
    let bestCost = Infinity;
    for (let t = 0; t < 5; t++) {
      const r = filterRow(px, pxPos, byteWidth, bpp, t, above);
      const c = costFn(r);
      if (c < bestCost) { bestCost = c; bestType = t; bestRow = r; }
    }
    rows[pos++] = bestType;
    rows.set(bestRow, pos);
    pos += byteWidth;
  }
  return rows;
}

// Fixed-filter variants for comparison.
function filterFixed(px, width, height, bpp, type) {
  const byteWidth = width * bpp;
  const rows = new Uint8Array((byteWidth + 1) * height);
  let pos = 0;
  for (let y = 0; y < height; y++) {
    rows[pos++] = type;
    const above = y > 0 ? px.subarray((y - 1) * byteWidth, y * byteWidth) : null;
    const r = filterRow(px, y * byteWidth, byteWidth, bpp, type, above);
    rows.set(r, pos);
    pos += byteWidth;
  }
  return rows;
}

const STRATS = [1, 0];
function smallestDeflate(streams) {
  let best = null;
  for (const s of streams) {
    for (const strategy of STRATS) {
      const out = deflateSync(s, { chunkSize: 32 * 1024, level: 9, strategy });
      if (!best || out.length < best.length) best = out;
    }
  }
  return best;
}

function pngBytes(width, height, colourType, streams, palette, trns) {
  const chunks = [['IHDR', ihdrOf(width, height, colourType)]];
  if (palette) chunks.push(['PLTE', palette]);
  if (trns) chunks.push(['tRNS', trns]);
  chunks.push(['IDAT', smallestDeflate(streams)]);
  chunks.push(['IEND', new Uint8Array(0)]);
  return pngOf(chunks);
}

export function compressOne(rgba, width, height) {
  const n = width * height;
  // Analyse: unique colours, alpha range, grey.
  const seen = new Set();
  let allOpaque = true;
  let allGrey = true;
  let truncated = false;
  for (let i = 0; i < n; i++) {
    const p = i * 4;
    const r = rgba[p], g = rgba[p + 1], b = rgba[p + 2], a = rgba[p + 3];
    if (a !== 255) allOpaque = false;
    if (r !== g || g !== b) allGrey = false;
    if (!truncated) {
      seen.add(r | (g << 8) | (b << 16) | (a << 24));
      if (seen.size > 256) truncated = true;
    }
  }

  const candidates = [];
  if (allGrey) {
    const grey = new Uint8Array(n);
    for (let i = 0; i < n; i++) grey[i] = rgba[i * 4];
    if (allOpaque) {
      candidates.push({ ct: 0, px: grey, bpp: 1, pal: null, trns: null });
    } else {
      const ga = new Uint8Array(n * 2);
      for (let i = 0; i < n; i++) { ga[i * 2] = rgba[i * 4]; ga[i * 2 + 1] = rgba[i * 4 + 3]; }
      candidates.push({ ct: 4, px: ga, bpp: 2, pal: null, trns: null });
    }
  }
  if (allOpaque) {
    const rgb = new Uint8Array(n * 3);
    for (let i = 0; i < n; i++) {
      rgb[i * 3] = rgba[i * 4]; rgb[i * 3 + 1] = rgba[i * 4 + 1]; rgb[i * 3 + 2] = rgba[i * 4 + 2];
    }
    candidates.push({ ct: 2, px: rgb, bpp: 3, pal: null, trns: null });
  }
  if (seen.size <= 256) {
    const pal = new Uint8Array(seen.size * 3);
    const trns = new Uint8Array(seen.size);
    const index = new Map();
    let k = 0;
    for (const c of seen) {
      const r = c & 0xff, g = (c >> 8) & 0xff, b = (c >> 16) & 0xff, a = (c >>> 24) & 0xff;
      pal[k * 3] = r; pal[k * 3 + 1] = g; pal[k * 3 + 2] = b;
      trns[k] = a;
      index.set(c, k);
      k++;
    }
    const hasAlpha = trns.some((a) => a !== 255);
    const idx = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      const p = i * 4;
      const a = rgba[p + 3];
      const c = rgba[p] | (rgba[p + 1] << 8) | (rgba[p + 2] << 16) | (a << 24);
      const v = index.get(c);
      if (v === undefined) throw new Error('palette key missing');
      idx[i] = v;
    }
    candidates.push({ ct: 3, px: idx, bpp: 1, pal, trns: hasAlpha ? trns : null });
  }
  // Always include RGBA as a fallback.
  candidates.push({ ct: 6, px: rgba, bpp: 4, pal: null, trns: null });

  let best = null;
  const shortlist = [];
  for (const cand of candidates) {
    const variants = [filterData(cand.px, width, height, cand.bpp), filterData(cand.px, width, height, cand.bpp, rowCostSqr), filterData(cand.px, width, height, cand.bpp, rowCostNz)];
    for (let t = 0; t < 5; t++) variants.push(filterFixed(cand.px, width, height, cand.bpp, t));
    // Probe all variants cheaply, keep the smallest stream per candidate.
    const probed = variants.map((v) => ({ v, p: deflateSync(v, { chunkSize: 32 * 1024, level: 1, strategy: 0 }).length }));
    probed.sort((a, b) => a.p - b.p);
    shortlist.push({ cand, streams: probed.slice(0, 3).map((e) => e.v), probe: probed[0].p });
  }
  shortlist.sort((a, b) => a.probe - b.probe);
  shortlist[0].streams = shortlist[0].streams.slice(0, 3);
  if (shortlist.length > 1) shortlist[1].streams = shortlist[1].streams.slice(0, 2);
  for (const { cand, streams } of shortlist.slice(0, 2)) {
    const out = pngBytes(width, height, cand.ct, streams, cand.pal, cand.trns);
    if (!best || out.length < best.length) best = out;
  }
  return best;
}
