'use strict';
const C = window.KmlCore;
const $ = id => document.getElementById(id);

/* ---------------- state ---------------- */
let units = [];            // chronological, deduped
let currentId = null;
let currentPoints = [];
let segments = [];
let selectedSeg = -1;
let sortAsc = true;
let searchRows = null;     // null = normal list; else [{date, unitId}]
let scanToken = 0;
let indexToken = 0;
const pointsCache = new Map();

/* ---------------- IndexedDB ---------------- */
let dbPromise = null;
function db() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open('kml-viewer', 2);
      req.onupgradeneeded = () => {
        const d = req.result;
        if (!d.objectStoreNames.contains('folders')) d.createObjectStore('folders', { autoIncrement: true });
        if (!d.objectStoreNames.contains('index')) d.createObjectStore('index');
        if (!d.objectStoreNames.contains('geo')) d.createObjectStore('geo');
        if (!d.objectStoreNames.contains('settings')) d.createObjectStore('settings');
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    }).catch(() => null); // file:// etc: degrade gracefully
  }
  return dbPromise;
}
async function idb(store, mode, fn) {
  const d = await db();
  if (!d) return undefined;
  return new Promise((resolve, reject) => {
    const tx = d.transaction(store, mode);
    const req = fn(tx.objectStore(store));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    tx.onerror = () => reject(tx.error);
  });
}
const idbGet = (s, k) => idb(s, 'readonly', st => st.get(k));
const idbPut = (s, v, k) => idb(s, 'readwrite', st => k === undefined ? st.put(v) : st.put(v, k));
const idbAll = s => idb(s, 'readonly', st => st.getAll());
const idbClear = s => idb(s, 'readwrite', st => st.clear());

/* ---------------- status ---------------- */
function setStatus(msg, progress) {
  const el = $('status');
  if (progress != null) {
    el.innerHTML = '';
    const p = document.createElement('progress');
    p.max = 100; p.value = Math.round(progress * 100);
    el.append(p, document.createTextNode(' ' + msg));
  } else el.textContent = msg || '';
}

/* ---------------- map ---------------- */
const map = L.map('map', { maxZoom: 18 }).setView([35.68, 139.69], 11);
const esriGray = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}', {
  attribution: 'Tiles © Esri — Esri, DeLorme, NAVTEQ', maxZoom: 16
});
const gsiPale = L.tileLayer('https://cyberjapandata.gsi.go.jp/xyz/pale/{z}/{x}/{y}.png', {
  attribution: '<a href="https://maps.gsi.go.jp/development/ichiran.html">地理院タイル</a>', maxZoom: 18,
  className: 'faded-tiles'
});
const gsi = L.tileLayer('https://cyberjapandata.gsi.go.jp/xyz/std/{z}/{x}/{y}.png', {
  attribution: '<a href="https://maps.gsi.go.jp/development/ichiran.html">地理院タイル</a>', maxZoom: 18
});
const osm = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
  attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors', maxZoom: 19
});
const osmMuted = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
  attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  maxZoom: 19, className: 'osm-muted'
});
const esriStreet = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}', {
  attribution: 'Tiles © Esri — Esri, HERE, Garmin, USGS, Intermap, INCREMENT P, NRCan, Esri Japan, METI, Esri China (Hong Kong), Esri Korea, Esri (Thailand), NGCC, © OpenStreetMap contributors, and the GIS User Community',
  maxZoom: 19
});
const baseLayers = {
  'OSM': osmMuted,
  'Esri Street': esriStreet,
  'グレー（地名少なめ）': esriGray,
  '地理院地図（淡色・薄め）': gsiPale,
  '地理院地図（標準）': gsi,
  'OSM（元の色）': osm
};
if (typeof L.maplibreGL === 'function') {
  const ofmAttr = '© <a href="https://openfreemap.org">OpenFreeMap</a> © <a href="https://www.openmaptiles.org/">OpenMapTiles</a> © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';
  const positron = L.maplibreGL({ style: 'https://tiles.openfreemap.org/styles/positron', attribution: ofmAttr });
  const liberty = L.maplibreGL({ style: 'https://tiles.openfreemap.org/styles/liberty', attribution: ofmAttr });
  liberty.on('add', () => {
    try {
      const el = liberty.getContainer ? liberty.getContainer() : liberty._container;
      if (el) el.classList.add('liberty-muted');
    } catch (e) {}
  });
  // Liberty first (default), then Positron
  const entries = Object.entries(baseLayers);
  entries.splice(0, 0,
    ['Liberty', liberty],
    ['Positron', positron]);
  for (const k of Object.keys(baseLayers)) delete baseLayers[k];
  Object.assign(baseLayers, Object.fromEntries(entries));
}
(baseLayers['Liberty'] || osmMuted).addTo(map);
L.control.layers(baseLayers, null, { collapsed: false, position: 'bottomright' }).addTo(map);
const trackLayer = L.layerGroup().addTo(map);
const arrowLayer = L.layerGroup().addTo(map);
const hoverMarker = L.circleMarker([0, 0], { radius: 6, color: '#dc2626', weight: 2, fillColor: '#fff', fillOpacity: 1 });
const hoverTip = L.tooltip({ direction: 'top', offset: [0, -8] });
let searchCircle = null;
let showArrows = true, showStayPins = true, geocodeEnabled = false;
const PALETTES = {
  red:     { move: '#d92323', stay: '#7c3aed', selected: '#ff1744', arrow: '#b91c1c' },
  magenta: { move: '#d6006d', stay: '#2563eb', selected: '#ff2e9a', arrow: '#a30054' },
  black:   { move: '#111827', stay: '#6b7280', selected: '#dc2626', arrow: '#111827' },
  blue:    { move: '#2563eb', stay: '#ea580c', selected: '#1e40af', arrow: '#1d4ed8' },
  green:   { move: '#059669', stay: '#92400e', selected: '#10b981', arrow: '#047857' }
};
let palette = PALETTES.red;
let circleCenter = null, circleRadius = 0, circleMode = false, draggingCircle = false;

map.on('zoomend', drawArrows);

/* ---------------- units / loading ---------------- */
function unitSig(u) {
  return u.source === 'file'
    ? `f:${u.kmlName}:${u.size}:${u.lastModified || 0}`
    : `z:${u.zipName}:${u.zipSize}:${u.zipLastModified || 0}:${u.kmlName}:${u.size}`;
}
async function readUnitText(u) {
  if (u.source === 'file') {
    const f = u.file || await u.handle.getFile();
    return await f.text();
  }
  const f = u.zipFile || await u.zipHandle.getFile();
  return await C.extractZipEntryText(f, u.entry);
}
function encodeIndex(u, points) {
  const n = points.length;
  const times = new Float64Array(n), latE7 = new Int32Array(n), lonE7 = new Int32Array(n);
  points.forEach((p, i) => {
    times[i] = p.t == null ? NaN : p.t;
    latE7[i] = Math.round(p.lat * 1e7);
    lonE7[i] = Math.round(p.lon * 1e7);
  });
  return { sig: unitSig(u), date: u.date, bbox: C.bboxOf(points), times, latE7, lonE7 };
}
function decodeIndex(rec) {
  const pts = [];
  for (let i = 0; i < rec.times.length; i++) {
    pts.push({
      t: isNaN(rec.times[i]) ? null : rec.times[i],
      lat: rec.latE7[i] / 1e7, lon: rec.lonE7[i] / 1e7, alt: null
    });
  }
  return pts;
}
async function loadPoints(u, useIndex = true) {
  if (pointsCache.has(u.id)) return pointsCache.get(u.id);
  let points = null;
  if (useIndex) {
    const rec = await idbGet('index', unitSig(u)).catch(() => undefined);
    if (rec) points = decodeIndex(rec);
  }
  if (!points) {
    points = C.parseKML(await readUnitText(u));
    idbPut('index', encodeIndex(u, points), unitSig(u)).catch(() => {});
  }
  if (pointsCache.size > 60) pointsCache.clear();
  pointsCache.set(u.id, points);
  return points;
}

/* background indexing so later searches are fast */
async function indexAll(token) {
  let done = 0;
  for (const u of units) {
    if (token !== indexToken) return;
    const rec = await idbGet('index', unitSig(u)).catch(() => undefined);
    if (!rec) {
      try { await loadPoints(u, false); } catch (e) { /* skip unreadable */ }
    }
    done++;
    if (done % 10 === 0 || done === units.length) {
      setStatus(`索引作成中 ${done}/${units.length}`, done / units.length);
    }
    // yield to keep UI responsive
    if (done % 5 === 0) await new Promise(r => setTimeout(r, 0));
  }
  if (token === indexToken) setStatus(`索引作成完了（${units.length}件）`);
}

/* ---------------- folder / file scanning ---------------- */
let unitSeq = 0;
async function unitsFromZipFile(file, zipHandle) {
  const entries = await C.listZipEntries(file);
  const out = [];
  for (const entry of entries) {
    const base = entry.name.split('/').pop();
    if (!/\.kml$/i.test(base) || base.startsWith('.') || entry.name.includes('__MACOSX')) continue;
    out.push({
      id: 'u' + (++unitSeq), source: 'zip', zipHandle, zipFile: zipHandle ? null : file,
      zipName: file.name, zipSize: file.size, zipLastModified: file.lastModified,
      entry, kmlName: base, size: entry.size,
      date: C.dateFromFilename(base) || C.dateFromFilename(file.name)
    });
  }
  return out;
}
async function unitsFromFiles(files) {
  const out = [];
  for (const f of files) {
    if (/\.kml$/i.test(f.name)) {
      out.push({
        id: 'u' + (++unitSeq), source: 'file', file: f, handle: null,
        kmlName: f.name, size: f.size, lastModified: f.lastModified,
        date: C.dateFromFilename(f.name)
      });
    } else if (/\.zip$/i.test(f.name)) {
      out.push(...await unitsFromZipFile(f, null));
    }
  }
  return out;
}
async function scanFolder(handle) {
  const token = ++scanToken;
  indexToken++;
  setStatus('フォルダを走査中…');
  const fileHandles = [];
  for await (const entry of handle.values()) {
    if (entry.kind === 'file' && /\.(kml|zip)$/i.test(entry.name)) fileHandles.push(entry);
  }
  const found = [];
  let done = 0;
  const queue = [...fileHandles];
  async function worker() {
    while (queue.length) {
      if (token !== scanToken) return;
      const h = queue.shift();
      try {
        const f = await h.getFile();
        if (/\.kml$/i.test(h.name)) {
          found.push({
            id: 'u' + (++unitSeq), source: 'file', handle: h, file: null,
            kmlName: h.name, size: f.size, lastModified: f.lastModified,
            date: C.dateFromFilename(h.name)
          });
        } else {
          found.push(...await unitsFromZipFile(f, h));
        }
      } catch (e) { /* unreadable file: skip */ }
      done++;
      if (done % 20 === 0) setStatus(`フォルダを走査中 ${done}/${fileHandles.length}`, done / fileHandles.length);
    }
  }
  await Promise.all(Array.from({ length: 8 }, worker));
  if (token !== scanToken) return;
  await setUnits(found, handle.name);
  rememberFolder(handle);
}
async function setUnits(found, label) {
  units = C.dedupeUnits(found);
  searchRows = null;
  pointsCache.clear();
  $('empty').style.display = units.length ? 'none' : 'flex';
  renderDateList();
  if (!units.length) { setStatus('KML／ZIPファイルが見つかりませんでした'); return; }
  setStatus(`${label || ''} ${units.length}件を読み込みました`);
  // latest date first
  const latest = units[units.length - 1];
  await selectUnit(latest.id, { fit: true, scroll: true });
  indexAll(++indexToken);
}

/* past folders */
async function rememberFolder(handle) {
  try {
    const list = (await idbAll('folders')) || [];
    for (const item of list) {
      if (item.handle && await item.handle.isSameEntry(handle)) { async function saveSettings(patch) {
  try {
    const cur = (await idbGet('settings', 'ui')) || {};
    await idbPut('settings', { ...cur, ...patch }, 'ui');
  } catch (e) {}
}
map.on('baselayerchange', e => saveSettings({ baseLayer: e.name }));
document.querySelectorAll('input[name=palette]').forEach(radio => {
  radio.onchange = () => {
    palette = PALETTES[radio.value] || PALETTES.red;
    saveSettings({ palette: radio.value });
    renderSegments();
    renderTrack(false);
  };
});
(async () => {
  try {
    const saved = await idbGet('settings', 'ui');
    if (!saved) return;
    if (saved.palette && PALETTES[saved.palette]) {
      palette = PALETTES[saved.palette];
      const radio = document.querySelector(`input[name=palette][value="${saved.palette}"]`);
      if (radio) radio.checked = true;
      if (currentPoints.length) { renderSegments(); renderTrack(false); }
    }
    if (saved.geocode) {
      geocodeEnabled = true;
      $('toggleGeocode').checked = true;
      if (segments.length) renderSegments();
    }
    if (saved.baseLayer && baseLayers[saved.baseLayer]) {
      for (const layer of Object.values(baseLayers)) {
        if (map.hasLayer && map.hasLayer(layer) && layer !== baseLayers[saved.baseLayer]) {
          map.removeLayer(layer);
        }
      }
      if (!map.hasLayer || !map.hasLayer(baseLayers[saved.baseLayer])) {
        baseLayers[saved.baseLayer].addTo(map);
      }
    }
  } catch (e) {}
})();
$('toggleGeocode').onchange = e => {
  if (e.target.checked) {
    const ok = confirm(
      '停止場所名を取得するため、停止した地点の座標を外部サービス' +
      '（OpenStreetMap Nominatim）に送信します。\n' +
      '自宅など、知られたくない場所の座標も含まれる可能性があります。\n' +
      '取得結果はこのブラウザ内にキャッシュされます。\n\n' +
      '外部への問い合わせを有効にしますか？');
    if (!ok) { e.target.checked = false; return; }
  }
  geocodeEnabled = e.target.checked;
  saveSettings({ geocode: geocodeEnabled });
  geoToken++;
  renderSegments();
};
$('toggleArrows').onchange = e => { showArrows = e.target.checked; drawArrows(); };
$('toggleStayPins').onchange = e => { showStayPins = e.target.checked; renderTrack(false); };
refreshPastFolders(); return; }
    }
    await idbPut('folders', { name: handle.name, handle, lastOpened: Date.now() });
  } catch (e) { /* handle persistence unavailable */ }
  async function saveSettings(patch) {
  try {
    const cur = (await idbGet('settings', 'ui')) || {};
    await idbPut('settings', { ...cur, ...patch }, 'ui');
  } catch (e) {}
}
map.on('baselayerchange', e => saveSettings({ baseLayer: e.name }));
document.querySelectorAll('input[name=palette]').forEach(radio => {
  radio.onchange = () => {
    palette = PALETTES[radio.value] || PALETTES.red;
    saveSettings({ palette: radio.value });
    renderSegments();
    renderTrack(false);
  };
});
(async () => {
  try {
    const saved = await idbGet('settings', 'ui');
    if (!saved) return;
    if (saved.palette && PALETTES[saved.palette]) {
      palette = PALETTES[saved.palette];
      const radio = document.querySelector(`input[name=palette][value="${saved.palette}"]`);
      if (radio) radio.checked = true;
      if (currentPoints.length) { renderSegments(); renderTrack(false); }
    }
    if (saved.geocode) {
      geocodeEnabled = true;
      $('toggleGeocode').checked = true;
      if (segments.length) renderSegments();
    }
    if (saved.baseLayer && baseLayers[saved.baseLayer]) {
      for (const layer of Object.values(baseLayers)) {
        if (map.hasLayer && map.hasLayer(layer) && layer !== baseLayers[saved.baseLayer]) {
          map.removeLayer(layer);
        }
      }
      if (!map.hasLayer || !map.hasLayer(baseLayers[saved.baseLayer])) {
        baseLayers[saved.baseLayer].addTo(map);
      }
    }
  } catch (e) {}
})();
$('toggleGeocode').onchange = e => {
  if (e.target.checked) {
    const ok = confirm(
      '停止場所名を取得するため、停止した地点の座標を外部サービス' +
      '（OpenStreetMap Nominatim）に送信します。\n' +
      '自宅など、知られたくない場所の座標も含まれる可能性があります。\n' +
      '取得結果はこのブラウザ内にキャッシュされます。\n\n' +
      '外部への問い合わせを有効にしますか？');
    if (!ok) { e.target.checked = false; return; }
  }
  geocodeEnabled = e.target.checked;
  saveSettings({ geocode: geocodeEnabled });
  geoToken++;
  renderSegments();
};
$('toggleArrows').onchange = e => { showArrows = e.target.checked; drawArrows(); };
$('toggleStayPins').onchange = e => { showStayPins = e.target.checked; renderTrack(false); };
refreshPastFolders();
}
async function refreshPastFolders() {
  const sel = $('pastFolders');
  let list = [];
  try { list = (await idbAll('folders')) || []; } catch (e) {}
  sel.innerHTML = '';
  if (!list.length) { sel.style.display = 'none'; return; }
  const ph = document.createElement('option');
  ph.value = ''; ph.textContent = '過去のフォルダ…';
  sel.append(ph);
  list.forEach((item, i) => {
    const o = document.createElement('option');
    o.value = i; o.textContent = item.name;
    sel.append(o);
  });
  sel.style.display = '';
  sel.onchange = async () => {
    if (sel.value === '') return;
    const item = list[Number(sel.value)];
    sel.value = '';
    try {
      const perm = await item.handle.queryPermission({ mode: 'read' });
      if (perm !== 'granted' && await item.handle.requestPermission({ mode: 'read' }) !== 'granted') {
        setStatus('フォルダへのアクセスが許可されませんでした'); return;
      }
      await scanFolder(item.handle);
    } catch (e) { setStatus('フォルダを開けませんでした: ' + e.message); }
  };
}

/* ---------------- date list (virtual scroll) ---------------- */
const ROW_H = 28;
function displayRows() {
  let rows;
  if (searchRows) {
    rows = searchRows.map(r => ({ date: r.date, unitId: r.unitId, label: r.date }));
  } else {
    const dateCounts = {};
    units.forEach(u => { dateCounts[u.date] = (dateCounts[u.date] || 0) + 1; });
    rows = units.map(u => ({
      date: u.date, unitId: u.id,
      label: u.date || u.kmlName,
      src: dateCounts[u.date] > 1 ? (u.source === 'file' ? '外部' : 'ZIP内') : ''
    }));
  }
  if (!sortAsc) rows = [...rows].reverse();
  return rows;
}
function renderDateList(scrollToSelected = false) {
  const rows = displayRows();
  $('datePaneTitle').textContent = searchRows ? '検索結果' : '日付';
  $('dateCount').textContent = rows.length ? `${rows.length}件` : '';
  $('sortBtn').textContent = sortAsc ? '古い順⇅' : '新しい順⇅';
  const list = $('dateList'), spacer = $('dateSpacer');
  spacer.style.height = rows.length * ROW_H + 'px';
  spacer.innerHTML = '';
  const renderWindow = () => {
    const top = list.scrollTop, h = list.clientHeight || 600;
    const start = Math.max(0, Math.floor(top / ROW_H) - 5);
    const end = Math.min(rows.length, Math.ceil((top + h) / ROW_H) + 5);
    spacer.innerHTML = '';
    for (let i = start; i < end; i++) {
      const r = rows[i];
      const div = document.createElement('div');
      div.className = 'dateRow' + (r.unitId === currentId ? ' selected' : '');
      div.style.top = i * ROW_H + 'px';
      div.textContent = r.label;
      if (r.src) {
        const s = document.createElement('span');
        s.className = 'src'; s.textContent = r.src;
        div.append(s);
      }
      div.onclick = () => { selectUnit(r.unitId, { fit: true }); closeMobilePanes(); };
      spacer.append(div);
    }
  };
  list.onscroll = () => requestAnimationFrame(renderWindow);
  if (scrollToSelected) {
    const idx = rows.findIndex(r => r.unitId === currentId);
    if (idx >= 0) list.scrollTop = Math.max(0, idx * ROW_H - list.clientHeight / 2);
  }
  renderWindow();
}
$('sortBtn').onclick = () => { sortAsc = !sortAsc; renderDateList(true); };

/* ---------------- selection & rendering ---------------- */
async function selectUnit(id, opts = {}) {
  const u = units.find(x => x.id === id);
  if (!u) return;
  currentId = id;
  selectedSeg = -1;
  try {
    currentPoints = await loadPoints(u);
  } catch (e) {
    setStatus('読み込みに失敗しました: ' + e.message);
    return;
  }
  segments = C.segmentTrack(currentPoints);
  $('navDate').textContent = (u.date || u.kmlName) +
    (currentPoints.length && currentPoints[0].t != null ? '' : '（時刻なし）');
  updateNav();
  renderDateList(opts.scroll);
  renderSegments();
  renderTrack(opts.fit);
}
function updateNav() {
  const idx = units.findIndex(u => u.id === currentId);
  $('prevBtn').disabled = idx <= 0;
  $('nextBtn').disabled = idx < 0 || idx >= units.length - 1;
}
function stepUnit(dir) {
  const idx = units.findIndex(u => u.id === currentId);
  const next = units[idx + dir];
  if (next) selectUnit(next.id, { fit: true, scroll: true });
}
$('prevBtn').onclick = () => stepUnit(-1);
$('nextBtn').onclick = () => stepUnit(1);
document.addEventListener('keydown', e => {
  if (/INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName)) return;
  if (e.key === 'ArrowLeft') stepUnit(-1);
  if (e.key === 'ArrowRight') stepUnit(1);
});

function splitOnGaps(pts) {
  // don't draw a line across a long unknown gap
  const parts = [];
  let cur = [];
  for (let i = 0; i < pts.length; i++) {
    if (i > 0 && pts[i].t != null && pts[i - 1].t != null &&
        pts[i].t - pts[i - 1].t > 20 * 60 * 1000 &&
        C.haversine(pts[i - 1], pts[i]) > 20) {
      if (cur.length) parts.push(cur);
      cur = [];
    }
    cur.push(pts[i]);
  }
  if (cur.length) parts.push(cur);
  return parts;
}
function renderTrack(fit) {
  trackLayer.clearLayers();
  arrowLayer.clearLayers();
  hoverMarker.remove(); hoverTip.remove();
  const pts = currentPoints;
  if (!pts.length) return;
  const timed = pts.filter(p => p.t != null);
  const segPts = timed.length ? timed : pts;
  const drawOrder = segments.map((_, i) => i)
    .sort((a, b) => (a === selectedSeg ? 1 : 0) - (b === selectedSeg ? 1 : 0));
  for (const si of drawOrder) {
    const seg = segments[si];
    const sub = segPts.slice(seg.startIdx, seg.endIdx + 1);
    const selected = si === selectedSeg;
    const color = selected ? palette.selected : (seg.type === 'stay' ? palette.stay : palette.move);
    for (const part of splitOnGaps(sub)) {
      if (part.length < 2) continue;
      if (selected) {
        L.polyline(part.map(p => [p.lat, p.lon]), {
          color: '#111827', weight: 11, opacity: 0.9, interactive: false, lineCap: 'round'
        }).addTo(trackLayer);
      }
      L.polyline(part.map(p => [p.lat, p.lon]), {
        color: '#ffffff', weight: selected ? 8 : 7, opacity: 0.9, interactive: false, lineCap: 'round'
      }).addTo(trackLayer);
      const line = L.polyline(part.map(p => [p.lat, p.lon]), {
        color, weight: selected ? 5 : 3.5, opacity: seg.type === 'stay' && !selected ? 0.55 : 0.98,
        dashArray: seg.type === 'stay' && !selected ? '1 7' : null, lineCap: 'round'
      }).addTo(trackLayer);
      line.on('click', () => selectSegment(si));
      line.on('mousemove', e => showHover(e.latlng, sub));
      line.on('mouseout', () => { hoverMarker.remove(); hoverTip.remove(); });
    }
    if (seg.type === 'stay' && showStayPins) {
      const m = L.marker([seg.center.lat, seg.center.lon], {
        icon: L.divIcon({ className: '', html: `<div class="pin stay" style="background:${palette.stay}">停</div>`, iconSize: [18, 18], iconAnchor: [9, 9] })
      }).addTo(trackLayer);
      m.on('click', () => selectSegment(si));
    }
  }
  const first = pts[0], last = pts[pts.length - 1];
  L.marker([first.lat, first.lon], {
    icon: L.divIcon({ className: '', html: '<div class="pin start">始</div>', iconSize: [24, 24], iconAnchor: [12, 12] })
  }).addTo(trackLayer);
  L.marker([last.lat, last.lon], {
    icon: L.divIcon({ className: '', html: '<div class="pin end">終</div>', iconSize: [24, 24], iconAnchor: [12, 12] })
  }).addTo(trackLayer);
  drawArrows();
  if (fit) {
    const bb = C.bboxOf(pts);
    if (bb) {
      const center = [(bb.minLat + bb.maxLat) / 2, (bb.minLon + bb.maxLon) / 2];
      try {
        if (bb.maxLat - bb.minLat < 0.001 && bb.maxLon - bb.minLon < 0.001) {
          // move first, then zoom: a combined jump breaks the MapLibre layer
          map.setView(center, map.getZoom(), { animate: false });
          map.setZoom(16, { animate: false });
        } else {
          map.fitBounds([[bb.minLat, bb.minLon], [bb.maxLat, bb.maxLon]], { padding: [30, 30], animate: false });
        }
      } catch (e) {
        try { map.setView(center, 14, { animate: false }); } catch (e2) {}
      }
    }
  }
}
function drawArrows() {
  arrowLayer.clearLayers();
  if (!showArrows) return;
  if (!currentPoints.length || !segments.length) return;
  const timed = currentPoints.filter(p => p.t != null);
  const segPts = timed.length ? timed : currentPoints;
  // target one arrow roughly every 140px
  const center = map.getCenter();
  const p1 = map.latLngToContainerPoint(center);
  const p2 = L.point(p1.x + 230, p1.y);
  const spacing = Math.max(60, center.distanceTo(map.containerPointToLatLng(p2)));
  for (const seg of segments) {
    if (seg.type !== 'move') continue;
    const sub = segPts.slice(seg.startIdx, seg.endIdx + 1);
    for (const part of splitOnGaps(sub)) {
      let acc = spacing / 2;
      for (let i = 1; i < part.length; i++) {
        const d = C.haversine(part[i - 1], part[i]);
        acc += d;
        if (acc >= spacing && d > 0) {
          acc = 0;
          const b = C.bearing(part[i - 1], part[i]);
          L.marker([part[i].lat, part[i].lon], {
            interactive: false,
            icon: L.divIcon({
              className: '',
              html: `<div class="arrowIcon" style="color:${palette.arrow};transform:rotate(${b - 90}deg)">➤</div>`,
              iconSize: [16, 16], iconAnchor: [8, 8]
            })
          }).addTo(arrowLayer);
        }
      }
    }
  }
}
function showHover(latlng, sub) {
  let best = null, bestD = Infinity;
  for (const p of sub) {
    const d = C.haversine(p, { lat: latlng.lat, lon: latlng.lng });
    if (d < bestD) { bestD = d; best = p; }
  }
  if (!best || best.t == null) return;
  hoverMarker.setLatLng([best.lat, best.lon]).addTo(map);
  hoverTip.setLatLng([best.lat, best.lon]).setContent(C.fmtDateTime(best.t)).addTo(map);
}
function selectSegment(si) {
  selectedSeg = selectedSeg === si ? -1 : si;
  renderSegments();
  renderTrack(false); // viewport unchanged
}

/* ---------------- segment list + place names ---------------- */
let geoToken = 0;
function renderSegments() {
  const list = $('segList');
  list.innerHTML = '';
  $('segCount').textContent = segments.length ? `${segments.length}区間` : '';
  const token = ++geoToken;
  segments.forEach((seg, si) => {
    const div = document.createElement('div');
    div.className = 'seg ' + seg.type + (si === selectedSeg ? ' selected' : '');
    if (seg.startT == null) {
      div.innerHTML = '<span class="kind">移動</span> <span class="dur">時刻情報なし</span>';
    } else {
      const kind = seg.type === 'stay' ? '停止' : '移動';
      div.innerHTML = `${C.fmtTime(seg.startT)}–${C.fmtTime(seg.endT)} ` +
        `<span class="kind" style="color:${seg.type === 'stay' ? palette.stay : palette.move}">${kind}</span> <span class="dur">（${C.fmtDuration(seg.endT - seg.startT)}）</span>`;
      if (seg.type === 'stay' && geocodeEnabled) {
        const place = document.createElement('div');
        place.className = 'place';
        place.textContent = '場所名を取得中…';
        div.append(place);
        queueGeocode(seg.center, token, name => { place.textContent = name || ''; });
      }
    }
    div.onclick = () => selectSegment(si);
    list.append(div);
  });
}
/* Nominatim (free, no API key). Sequential, >=1.1s apart, cached in IndexedDB. */
const geoQueue = [];
let geoRunning = false;
function queueGeocode(center, token, cb) {
  geoQueue.push({ center, token, cb });
  if (!geoRunning) runGeoQueue();
}
async function runGeoQueue() {
  geoRunning = true;
  while (geoQueue.length) {
    const job = geoQueue.shift();
    if (job.token !== geoToken) continue;
    const key = job.center.lat.toFixed(5) + ',' + job.center.lon.toFixed(5);
    let name = await idbGet('geo', key).catch(() => undefined);
    if (name === undefined) {
      name = await fetchPlaceName(job.center);
      if (name !== null) idbPut('geo', name, key).catch(() => {});
      await new Promise(r => setTimeout(r, 1100));
    }
    if (job.token === geoToken) job.cb(name);
  }
  geoRunning = false;
}
async function fetchPlaceName(center) {
  try {
    const url = 'https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=18&addressdetails=1' +
      `&accept-language=ja&lat=${center.lat}&lon=${center.lon}`;
    const res = await fetch(url);
    if (!res.ok) return null;
    const data = await res.json();
    const a = data.address || {};
    const facility = data.name || a.amenity || a.shop || a.tourism || a.leisure || a.building || '';
    const town = [a.city || a.town || a.village || a.county, a.suburb || a.neighbourhood]
      .filter(Boolean).join(' ');
    if (facility && town && !town.includes(facility)) return `${facility}（${town}）`;
    return facility || town || (data.display_name || '').split(',').slice(0, 2).join(' ');
  } catch (e) { return null; }
}

/* ---------------- search ---------------- */
function setCircleMode(on) {
  circleMode = on;
  $('circleModeBtn').classList.toggle('active', on);
  if (on) { map.dragging.disable(); setStatus('範囲指定モード：地図上をドラッグして円を指定してください'); }
  else map.dragging.enable();
}
$('circleModeBtn').onclick = () => setCircleMode(!circleMode);
function drawSearchCircle() {
  if (searchCircle) { searchCircle.remove(); searchCircle = null; }
  if (circleCenter && circleRadius > 0) {
    searchCircle = L.circle(circleCenter, {
      radius: circleRadius, color: '#2563eb', weight: 2, dashArray: '6 4', fillOpacity: 0.08
    }).addTo(map);
    $('radiusInput').value = Math.round(circleRadius);
  }
}
$('clearCircleBtn').onclick = () => {
  circleCenter = null; circleRadius = 0;
  $('radiusInput').value = '';
  drawSearchCircle();
};
$('radiusInput').onchange = () => {
  const v = Number($('radiusInput').value);
  if (v > 0) {
    circleRadius = v;
    if (!circleCenter) setStatus('先に範囲指定モードで中心を指定してください');
    drawSearchCircle();
  }
};
map.on('mousedown', e => {
  if (!circleMode) return;
  draggingCircle = true;
  circleCenter = e.latlng;
  circleRadius = 0;
  drawSearchCircle();
});
map.on('mousemove', e => {
  if (!circleMode || !draggingCircle) return;
  circleRadius = circleCenter.distanceTo(e.latlng);
  drawSearchCircle();
});
map.on('mouseup', () => {
  if (draggingCircle) {
    draggingCircle = false;
    setStatus(`検索範囲：半径 ${Math.round(circleRadius)}m`);
  }
});
// touch: Leaflet maps touch drag to mouse events only when dragging is enabled;
// handle explicitly for range mode on mobile.
map.getContainer().addEventListener('touchstart', e => {
  if (!circleMode || e.touches.length !== 1) return;
  const t = e.touches[0];
  const rect = map.getContainer().getBoundingClientRect();
  circleCenter = map.containerPointToLatLng(L.point(t.clientX - rect.left, t.clientY - rect.top));
  circleRadius = 0; draggingCircle = true;
  drawSearchCircle();
}, { passive: true });
map.getContainer().addEventListener('touchmove', e => {
  if (!circleMode || !draggingCircle || e.touches.length !== 1) return;
  e.preventDefault();
  const t = e.touches[0];
  const rect = map.getContainer().getBoundingClientRect();
  const ll = map.containerPointToLatLng(L.point(t.clientX - rect.left, t.clientY - rect.top));
  circleRadius = circleCenter.distanceTo(ll);
  drawSearchCircle();
}, { passive: false });
map.getContainer().addEventListener('touchend', () => { draggingCircle = false; });

let searchToken = 0;
$('searchBtn').onclick = async () => {
  const start = $('searchStart').value || null;
  const end = $('searchEnd').value || null;
  const hasCircle = circleCenter && circleRadius > 0;
  if (!start && !end && !hasCircle) {
    setStatus('日付範囲か、地図上の円のどちらかを指定してください'); return;
  }
  if (!units.length) { setStatus('先にフォルダを開いてください'); return; }
  const token = ++searchToken;
  indexToken++; // pause background indexing
  // filename date may hold previous day's data, so include end+1 as candidate
  const candEnd = end ? C.addDays(end, 1) : null;
  const candidates = units.filter(u =>
    !u.date || ((!start || u.date >= start) && (!candEnd || u.date <= candEnd)));
  const hits = new Map(); // actual date -> unitId
  let done = 0;
  for (const u of candidates) {
    if (token !== searchToken) { setStatus('検索を中断しました'); return; }
    let points;
    try { points = await loadPoints(u); } catch (e) { done++; continue; }
    let considered = points;
    if (start || end) {
      considered = points.filter(p => {
        if (p.t == null) return u.date && (!start || u.date >= start) && (!end || u.date <= end);
        const d = C.fmtDate(p.t);
        return (!start || d >= start) && (!end || d <= end);
      });
    }
    let hit = considered.length > 0;
    if (hit && hasCircle) {
      const center = { lat: circleCenter.lat, lon: circleCenter.lng };
      hit = C.bboxIntersectsCircle(C.bboxOf(considered), center, circleRadius) &&
            C.trackHitsCircle(considered, center, circleRadius);
    }
    if (hit) {
      const firstTimed = considered.find(p => p.t != null);
      const date = firstTimed ? C.fmtDate(firstTimed.t) : u.date;
      if (date && !hits.has(date)) hits.set(date, u.id);
    }
    done++;
    if (done % 20 === 0 || done === candidates.length) {
      setStatus(`検索中 ${done}/${candidates.length}`, done / candidates.length);
      await new Promise(r => setTimeout(r, 0));
    }
  }
  searchRows = [...hits.entries()].sort((a, b) => a[0].localeCompare(b[0]))
    .map(([date, unitId]) => ({ date, unitId }));
  renderDateList();
  setStatus(`検索結果：${searchRows.length}日分`);
  closeMobilePanes();
  $('datePane').classList.add('open');
};
$('clearSearchBtn').onclick = () => {
  searchToken++;
  searchRows = null;
  renderDateList(true);
  setStatus('検索をクリアしました');
};

/* ---------------- opening files / folders ---------------- */
$('openFolderBtn').onclick = async () => {
  if (!window.showDirectoryPicker) {
    setStatus('このブラウザではフォルダを開けません。Chromeで開くか、「ファイルを開く」を使ってください');
    return;
  }
  try {
    const handle = await showDirectoryPicker({ mode: 'read' });
    await scanFolder(handle);
  } catch (e) {
    if (e.name !== 'AbortError') setStatus('フォルダを開けませんでした: ' + e.message);
  }
};
$('fileInput').onchange = async e => {
  const files = [...e.target.files];
  e.target.value = '';
  if (!files.length) return;
  try { await setUnits(await unitsFromFiles(files), 'ファイル'); }
  catch (err) { setStatus('ファイルを開けませんでした: ' + err.message); }
};
const dropZone = document.body;
dropZone.addEventListener('dragover', e => {
  e.preventDefault();
  $('empty').classList.add('dragover');
});
dropZone.addEventListener('dragleave', () => $('empty').classList.remove('dragover'));
dropZone.addEventListener('drop', async e => {
  e.preventDefault();
  $('empty').classList.remove('dragover');
  const items = [...(e.dataTransfer.items || [])];
  try {
    for (const item of items) {
      if (item.getAsFileSystemHandle) {
        const handle = await item.getAsFileSystemHandle();
        if (handle && handle.kind === 'directory') { await scanFolder(handle); return; }
      }
    }
    const files = [...e.dataTransfer.files].filter(f => /\.(kml|zip)$/i.test(f.name));
    if (files.length) await setUnits(await unitsFromFiles(files), 'ファイル');
    else setStatus('KML／ZIPファイル、またはフォルダをドロップしてください');
  } catch (err) { setStatus('読み込みに失敗しました: ' + err.message); }
});

/* mobile panes */
function closeMobilePanes() {
  $('datePane').classList.remove('open');
  $('segPane').classList.remove('open');
}
$('toggleDates').onclick = () => {
  $('segPane').classList.remove('open');
  $('datePane').classList.toggle('open');
  renderDateList(true);
};
$('toggleSegs').onclick = () => {
  $('datePane').classList.remove('open');
  $('segPane').classList.toggle('open');
};

async function saveSettings(patch) {
  try {
    const cur = (await idbGet('settings', 'ui')) || {};
    await idbPut('settings', { ...cur, ...patch }, 'ui');
  } catch (e) {}
}
map.on('baselayerchange', e => saveSettings({ baseLayer: e.name }));
document.querySelectorAll('input[name=palette]').forEach(radio => {
  radio.onchange = () => {
    palette = PALETTES[radio.value] || PALETTES.red;
    saveSettings({ palette: radio.value });
    renderSegments();
    renderTrack(false);
  };
});
(async () => {
  try {
    const saved = await idbGet('settings', 'ui');
    if (!saved) return;
    if (saved.palette && PALETTES[saved.palette]) {
      palette = PALETTES[saved.palette];
      const radio = document.querySelector(`input[name=palette][value="${saved.palette}"]`);
      if (radio) radio.checked = true;
      if (currentPoints.length) { renderSegments(); renderTrack(false); }
    }
    if (saved.geocode) {
      geocodeEnabled = true;
      $('toggleGeocode').checked = true;
      if (segments.length) renderSegments();
    }
    if (saved.baseLayer && baseLayers[saved.baseLayer]) {
      for (const layer of Object.values(baseLayers)) {
        if (map.hasLayer && map.hasLayer(layer) && layer !== baseLayers[saved.baseLayer]) {
          map.removeLayer(layer);
        }
      }
      if (!map.hasLayer || !map.hasLayer(baseLayers[saved.baseLayer])) {
        baseLayers[saved.baseLayer].addTo(map);
      }
    }
  } catch (e) {}
})();
$('toggleGeocode').onchange = e => {
  if (e.target.checked) {
    const ok = confirm(
      '停止場所名を取得するため、停止した地点の座標を外部サービス' +
      '（OpenStreetMap Nominatim）に送信します。\n' +
      '自宅など、知られたくない場所の座標も含まれる可能性があります。\n' +
      '取得結果はこのブラウザ内にキャッシュされます。\n\n' +
      '外部への問い合わせを有効にしますか？');
    if (!ok) { e.target.checked = false; return; }
  }
  geocodeEnabled = e.target.checked;
  saveSettings({ geocode: geocodeEnabled });
  geoToken++;
  renderSegments();
};
$('toggleArrows').onchange = e => { showArrows = e.target.checked; drawArrows(); };
$('toggleStayPins').onchange = e => { showStayPins = e.target.checked; renderTrack(false); };
refreshPastFolders();
if (window.self !== window.top) {
  setStatus('プレビュー内ではフォルダを開けません。「ファイルを開く」でKML／ZIPを1つ選ぶか、Chromeで開いてください');
} else if (!window.showDirectoryPicker) {
  setStatus('このブラウザではフォルダを開けないため、「ファイルを開く」からKML／ZIPを選んでください');
}
