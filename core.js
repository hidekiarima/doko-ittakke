'use strict';
/* KML表示アプリ core logic (browser + Node testable) */
(function (global) {
  const R = 6371000;
  const rad = d => d * Math.PI / 180;

  function haversine(a, b) {
    const p1 = rad(a.lat), p2 = rad(b.lat);
    const dp = rad(b.lat - a.lat), dl = rad(b.lon - a.lon);
    const h = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
  }
  function bearing(a, b) {
    const p1 = rad(a.lat), p2 = rad(b.lat), dl = rad(b.lon - a.lon);
    const y = Math.sin(dl) * Math.cos(p2);
    const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
    return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
  }
  // local tangent-plane projection around origin, meters
  function toXY(p, origin) {
    return {
      x: rad(p.lon - origin.lon) * R * Math.cos(rad(origin.lat)),
      y: rad(p.lat - origin.lat) * R
    };
  }
  function segmentCircleHit(a, b, center, radiusM) {
    const A = toXY(a, center), B = toXY(b, center);
    const dx = B.x - A.x, dy = B.y - A.y;
    const len2 = dx * dx + dy * dy;
    let t = len2 ? -(A.x * dx + A.y * dy) / len2 : 0;
    t = Math.max(0, Math.min(1, t));
    const x = A.x + t * dx, y = A.y + t * dy;
    return x * x + y * y <= radiusM * radiusM;
  }

  /* ---------- date helpers (JST fixed) ---------- */
  const JST = 9 * 3600 * 1000;
  function jstParts(ms) {
    const d = new Date(ms + JST);
    return {
      y: d.getUTCFullYear(), mo: d.getUTCMonth() + 1, d: d.getUTCDate(),
      h: d.getUTCHours(), mi: d.getUTCMinutes(), s: d.getUTCSeconds()
    };
  }
  const pad = n => String(n).padStart(2, '0');
  function fmtDate(ms) { const p = jstParts(ms); return `${p.y}-${pad(p.mo)}-${pad(p.d)}`; }
  function fmtTime(ms) { const p = jstParts(ms); return `${pad(p.h)}:${pad(p.mi)}`; }
  function fmtDateTime(ms) { const p = jstParts(ms); return `${p.y}-${pad(p.mo)}-${pad(p.d)} ${pad(p.h)}:${pad(p.mi)}:${pad(p.s)}`; }
  function fmtDuration(ms) {
    const min = Math.round(ms / 60000);
    if (min < 60) return `${min}分`;
    const h = Math.floor(min / 60), m = min % 60;
    return m ? `${h}時間${m}分` : `${h}時間`;
  }
  // extract yyyymmdd from filename -> 'YYYY-MM-DD' or null
  function dateFromFilename(name) {
    const m = String(name).match(/(20\d{2})(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])/);
    return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
  }
  // JST date of the first timestamped point, or null
  function dateFromPoints(points) {
    const p = points.find(q => q.t != null);
    return p ? fmtDate(p.t) : null;
  }
  // sorted unique JST dates present in the points
  function datesFromPoints(points) {
    const set = new Set();
    for (const q of points) if (q.t != null) set.add(fmtDate(q.t));
    return [...set].sort();
  }
  function addDays(dateStr, days) {
    const [y, mo, d] = dateStr.split('-').map(Number);
    const dt = new Date(Date.UTC(y, mo - 1, d + days));
    return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
  }

  /* ---------- KML parsing ---------- */
  function decodeEntities(s) {
    return s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'").replace(/&amp;/g, '&');
  }
  // Returns points: [{t: epochMs|null, lat, lon, alt}]
  function parseKML(text) {
    const points = [];
    // gx:Track blocks (also plain <Track>)
    const trackRe = /<(?:\w+:)?Track(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?Track>/g;
    let tm, foundTrack = false;
    while ((tm = trackRe.exec(text)) !== null) {
      const body = tm[1];
      const whens = [...body.matchAll(/<(?:\w+:)?when>([^<]+)<\/(?:\w+:)?when>/g)].map(m => m[1].trim());
      const coords = [...body.matchAll(/<(?:\w+:)?coord>([^<]+)<\/(?:\w+:)?coord>/g)].map(m => m[1].trim());
      const n = Math.min(whens.length, coords.length);
      for (let i = 0; i < n; i++) {
        const c = coords[i].split(/[\s,]+/).filter(Boolean).map(Number);
        if (c.length < 2 || !isFinite(c[0]) || !isFinite(c[1])) continue;
        const t = Date.parse(whens[i]);
        points.push({ t: isFinite(t) ? t : null, lon: c[0], lat: c[1], alt: c[2] ?? null });
        foundTrack = true;
      }
    }
    if (foundTrack) {
      points.sort((a, b) => (a.t ?? 0) - (b.t ?? 0));
      return points;
    }
    // Fallback: LineString / Point coordinates (no per-point time)
    const coordRe = /<(?:\w+:)?coordinates>([\s\S]*?)<\/(?:\w+:)?coordinates>/g;
    let cm;
    while ((cm = coordRe.exec(text)) !== null) {
      for (const tok of decodeEntities(cm[1]).trim().split(/\s+/)) {
        const c = tok.split(',').map(Number);
        if (c.length >= 2 && isFinite(c[0]) && isFinite(c[1])) {
          points.push({ t: null, lon: c[0], lat: c[1], alt: c[2] ?? null });
        }
      }
    }
    return points;
  }

  /* ---------- stay / movement segmentation ----------
     Stay: a run of points staying within radiusM of their centroid
     for at least minStayMs. Sparse points count: a long time gap
     between two points at the same place is a stay.
     Boundaries are recorded-point times. */
  function segmentTrack(points, opts = {}) {
    const radiusM = opts.radiusM ?? 20;
    const minStayMs = opts.minStayMs ?? 20 * 60 * 1000;
    const pts = points.filter(p => p.t != null);
    if (!pts.length) {
      return points.length
        ? [{ type: 'move', startIdx: 0, endIdx: points.length - 1, startT: null, endT: null, center: points[0] }]
        : [];
    }
    const stays = [];
    let i = 0;
    while (i < pts.length) {
      let j = i;
      let clat = pts[i].lat, clon = pts[i].lon;
      while (j + 1 < pts.length) {
        const cand = pts[j + 1];
        if (haversine({ lat: clat, lon: clon }, cand) <= radiusM) {
          j++;
          const n = j - i + 1;
          clat += (cand.lat - clat) / n;
          clon += (cand.lon - clon) / n;
        } else break;
      }
      if (j > i && pts[j].t - pts[i].t >= minStayMs) {
        stays.push({ start: i, end: j, center: { lat: clat, lon: clon } });
        i = j + 1;
      } else {
        i++;
      }
    }
    const segments = [];
    let cursor = 0;
    const pushMove = (from, to) => {
      if (to < from) return;
      // skip a zero-length move that is just the boundary point of a stay
      segments.push({
        type: 'move', startIdx: from, endIdx: to,
        startT: pts[from].t, endT: pts[to].t, center: pts[from]
      });
    };
    for (const st of stays) {
      pushMove(cursor, st.start);
      segments.push({
        type: 'stay', startIdx: st.start, endIdx: st.end,
        startT: pts[st.start].t, endT: pts[st.end].t, center: st.center
      });
      cursor = st.end;
    }
    pushMove(cursor, pts.length - 1);
    // Drop degenerate move segments (single point, no duration) unless it's all we have
    const filtered = segments.filter(s =>
      !(s.type === 'move' && s.startIdx === s.endIdx && segments.length > 1));
    // Merge adjacent moves (can occur around dropped stays)
    const merged = [];
    for (const s of filtered) {
      const prev = merged[merged.length - 1];
      if (prev && prev.type === 'move' && s.type === 'move') {
        prev.endIdx = s.endIdx; prev.endT = s.endT;
      } else merged.push({ ...s });
    }
    return merged;
  }

  function bboxOf(points) {
    let minLat = 90, maxLat = -90, minLon = 180, maxLon = -180;
    for (const p of points) {
      if (p.lat < minLat) minLat = p.lat;
      if (p.lat > maxLat) maxLat = p.lat;
      if (p.lon < minLon) minLon = p.lon;
      if (p.lon > maxLon) maxLon = p.lon;
    }
    return points.length ? { minLat, maxLat, minLon, maxLon } : null;
  }
  function bboxIntersectsCircle(bb, center, radiusM) {
    if (!bb) return false;
    const latPad = radiusM / 111320;
    const lonPad = radiusM / (111320 * Math.max(0.01, Math.cos(rad(center.lat))));
    return center.lat + latPad >= bb.minLat && center.lat - latPad <= bb.maxLat &&
           center.lon + lonPad >= bb.minLon && center.lon - lonPad <= bb.maxLon;
  }
  // Does the track pass through the circle (point inside or segment crossing)?
  function trackHitsCircle(points, center, radiusM) {
    for (let i = 0; i < points.length; i++) {
      if (haversine(points[i], center) <= radiusM) return true;
      if (i > 0 && segmentCircleHit(points[i - 1], points[i], center, radiusM)) return true;
    }
    return false;
  }

  /* ---------- ZIP central directory (range reads, no full unzip) ---------- */
  function findEOCD(buf) {
    const dv = new DataView(buf);
    const min = Math.max(0, buf.byteLength - (65536 + 22));
    for (let i = buf.byteLength - 22; i >= min; i--) {
      if (dv.getUint32(i, true) === 0x06054b50) {
        return {
          count: dv.getUint16(i + 10, true),
          cdSize: dv.getUint32(i + 12, true),
          cdOffset: dv.getUint32(i + 16, true)
        };
      }
    }
    return null;
  }
  function parseCentralDirectory(buf) {
    const dv = new DataView(buf);
    const entries = [];
    const dec = new TextDecoder('utf-8');
    let off = 0;
    while (off + 46 <= buf.byteLength && dv.getUint32(off, true) === 0x02014b50) {
      const method = dv.getUint16(off + 10, true);
      let compSize = dv.getUint32(off + 20, true);
      let size = dv.getUint32(off + 24, true);
      const nameLen = dv.getUint16(off + 28, true);
      const extraLen = dv.getUint16(off + 30, true);
      const commentLen = dv.getUint16(off + 32, true);
      let localOffset = dv.getUint32(off + 42, true);
      const name = dec.decode(new Uint8Array(buf, off + 46, nameLen));
      // ZIP64 extra field
      if (size === 0xffffffff || compSize === 0xffffffff || localOffset === 0xffffffff) {
        let e = off + 46 + nameLen;
        const eEnd = e + extraLen;
        while (e + 4 <= eEnd) {
          const tag = dv.getUint16(e, true), len = dv.getUint16(e + 2, true);
          if (tag === 0x0001) {
            let p = e + 4;
            const read64 = () => { const v = Number(dv.getBigUint64(p, true)); p += 8; return v; };
            if (size === 0xffffffff) size = read64();
            if (compSize === 0xffffffff) compSize = read64();
            if (localOffset === 0xffffffff) localOffset = read64();
          }
          e += 4 + len;
        }
      }
      entries.push({ name, method, compSize, size, localOffset });
      off += 46 + nameLen + extraLen + commentLen;
    }
    return entries;
  }
  // blob: File/Blob of the zip. Returns entries without reading entry data.
  async function listZipEntries(blob) {
    const tailSize = Math.min(blob.size, 65536 + 22);
    const tail = await blob.slice(blob.size - tailSize).arrayBuffer();
    const eocd = findEOCD(tail);
    if (!eocd) throw new Error('ZIP形式を読み取れませんでした');
    let { cdOffset, cdSize } = eocd;
    if (cdOffset === 0xffffffff || cdSize === 0xffffffff) {
      // ZIP64: locator is 20 bytes before EOCD
      const dv = new DataView(tail);
      const locPos = tail.byteLength - 22 - 20;
      if (locPos < 0 || dv.getUint32(locPos, true) !== 0x07064b50) throw new Error('ZIP64を読み取れませんでした');
      const z64off = Number(dv.getBigUint64(locPos + 8, true));
      const rec = await blob.slice(z64off, z64off + 56).arrayBuffer();
      const rdv = new DataView(rec);
      if (rdv.getUint32(0, true) !== 0x06064b50) throw new Error('ZIP64を読み取れませんでした');
      cdSize = Number(rdv.getBigUint64(40, true));
      cdOffset = Number(rdv.getBigUint64(48, true));
    }
    const cd = await blob.slice(cdOffset, cdOffset + cdSize).arrayBuffer();
    return parseCentralDirectory(cd);
  }
  async function extractZipEntryText(blob, entry) {
    const head = await blob.slice(entry.localOffset, entry.localOffset + 30).arrayBuffer();
    const dv = new DataView(head);
    if (dv.getUint32(0, true) !== 0x04034b50) throw new Error('ZIP内のファイル位置が不正です');
    const nameLen = dv.getUint16(26, true);
    const extraLen = dv.getUint16(28, true);
    const dataStart = entry.localOffset + 30 + nameLen + extraLen;
    const comp = blob.slice(dataStart, dataStart + entry.compSize);
    if (entry.method === 0) return await comp.text();
    if (entry.method === 8) {
      const stream = comp.stream().pipeThrough(new DecompressionStream('deflate-raw'));
      return await new Response(stream).text();
    }
    throw new Error(`未対応のZIP圧縮方式です (${entry.method})`);
  }

  /* ---------- unit list / dedupe ----------
     unit: {id, date, kmlName, size, source:'file'|'zip', ...}
     Dedupe by kmlName + size; external file wins. */
  function dedupeUnits(units) {
    const byKey = new Map();
    for (const u of units) {
      const key = `${u.kmlName}\n${u.size}`;
      const prev = byKey.get(key);
      if (!prev || (prev.source === 'zip' && u.source === 'file')) byKey.set(key, u);
    }
    return [...byKey.values()].sort((a, b) =>
      (a.date || '9999').localeCompare(b.date || '9999') ||
      a.kmlName.localeCompare(b.kmlName) ||
      a.source.localeCompare(b.source));
  }

  const api = {
    haversine, bearing, segmentCircleHit, toXY,
    fmtDate, fmtTime, fmtDateTime, fmtDuration, dateFromFilename, dateFromPoints, datesFromPoints, addDays,
    parseKML, segmentTrack, bboxOf, bboxIntersectsCircle, trackHitsCircle,
    listZipEntries, extractZipEntryText, dedupeUnits, _findEOCD: findEOCD,
    _parseCentralDirectory: parseCentralDirectory
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.KmlCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
