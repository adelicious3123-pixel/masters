/* =====================================================================
   Laguna Lake Water Quality Map  –  Leaflet + Chart.js + JSON
   Flow: init() loads JSON → buildControls() → refresh() redraws markers,
   legend, list and (if a station is selected) the detail panel/chart.
   ===================================================================== */

/* ---------- 1. CLASSIFICATION RULES (DENR AO 2016-08 / 2021-19) ----------
   Each classifier returns {level, label}. level 0..4 indexes LEVELS below.
   Some parameters only distinguish "A–C" / "D" / "Fail" in the official legend. */
const band = (v, lim) => {                       // 4 limits → A, B, C, D, Fail
  const i = lim.findIndex(l => v <= l);
  return i < 0 ? { level: 4, label: "Fail" } : { level: i, label: "ABCD"[i] };
};
const grouped = (v, acMax, dMax) =>              // 3 groups → A–C, D, Fail
  v <= acMax ? { level: 2, label: "A–C" } : v <= dMax ? { level: 3, label: "D" } : { level: 4, label: "Fail" };

const PARAMS = {
  do:  { name: "Dissolved oxygen", unit: "mg/L", classify: v => v >= 5 ? { level: 2, label: "A–C" } : v > 2 ? { level: 3, label: "D" } : { level: 4, label: "Fail" } },
  ph:  { name: "pH", unit: "", classify: v => v >= 6.5 && v <= 8.5 ? { level: 1, label: "A–B" } : v >= 6.5 && v <= 9 ? { level: 2, label: "C" } : v >= 6 && v <= 9 ? { level: 3, label: "D" } : { level: 4, label: "Fail" } },
  bod: { name: "BOD", unit: "mg/L", classify: v => band(v, [3, 5, 7, 15]) },
  nh3: { name: "Ammonia", unit: "mg/L", classify: v => grouped(v, 0.06, 0.3) },
  no3: { name: "Nitrate", unit: "mg/L", classify: v => grouped(v, 7, 15) },
  po4: { name: "Phosphate", unit: "mg/L", classify: v => grouped(v, 0.025, 0.05) },
  tss: { name: "Total suspended solids", unit: "mg/L", classify: v => band(v, [50, 65, 80, 110]) },
  fc:  { name: "Fecal coliform (geomean)", unit: "MPN/100mL", classify: v => band(v, [49.99, 100, 200, 400]) }
};
// Colours + short text for each level (text keeps the map readable without colour vision)
const LEVELS = [
  { c: "#1f78b4", t: "#fff", name: "Class A (best)" },
  { c: "#6bb36b", t: "#000", name: "Class B" },
  { c: "#f2d34f", t: "#000", name: "Class C (or A–C group)" },
  { c: "#f08a3c", t: "#000", name: "Class D" },
  { c: "#b3261e", t: "#fff", name: "Failed guidelines" }
];
const NO_DATA = { c: "#c4ccce", t: "#333" };

/* ---------- 2. STATE ---------- */
const S = { stations: [], quarters: [], qid: null, period: "avg", param: "bod", selected: null };
let map, markers = {}, chart;
const $ = id => document.getElementById(id);

/* ---------- 3. LOADING JSON (no public API exists, so we fetch static files) ---------- */
async function getJSON(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return r.json();
}
async function init() {
  try {
    const [index, stations, boundary] = await Promise.all([
      getJSON("data/index.json"), getJSON("data/stations.json"), getJSON("data/lake_boundary.geojson")]);
    S.stations = stations;
    // One JSON file per quarter; index.json is the manifest. Add a file + manifest entry to add a quarter.
    S.quarters = await Promise.all(index.quarters.map(q => getJSON("data/" + q.file).then(d => ({ ...q, ...d }))));
    S.qid = S.quarters[S.quarters.length - 1].id;     // newest quarter by default
    buildMap(boundary); buildControls(); refresh();
  } catch (e) {
    // fetch() fails on file:// – the app must be served over http (see README)
    document.querySelector("main").innerHTML = `<p class="err">Could not load data (${e.message}). Run a local server, e.g. <code>python -m http.server</code>, then open http://localhost:8000.</p>`;
  }
}

/* ---------- 4. MAP ---------- */
function buildMap(boundary) {
  map = L.map("map").setView([14.36, 121.28], 10);
  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 18, attribution: "© OpenStreetMap contributors" }).addTo(map);
  L.geoJSON(boundary, { style: { color: "#0b6e8a", weight: 2, fillOpacity: 0.08 } }).addTo(map);  // lake outline
  S.stations.forEach(st => {
    // One marker per station; its icon is swapped in refresh() when filters change
    markers[st.id] = L.marker([st.lat, st.lng], { keyboard: false, title: `Station ${st.id} ${st.name}` })
      .addTo(map).on("click", () => select(st.id));
  });
}

/* ---------- 5. DATA HELPERS ---------- */
const quarter = () => S.quarters.find(q => q.id === S.qid);
// Value for a station/parameter in the chosen period. "avg" ignores missing months (null).
function valueOf(id, key, period = S.period) {
  const arr = quarter().stations[id]?.[key];
  if (!arr) return null;
  if (period !== "avg") return arr[period];
  const ok = arr.filter(v => v !== null);
  return ok.length ? ok.reduce((a, b) => a + b, 0) / ok.length : null;
}
const classOf = (key, v) => v === null ? null : PARAMS[key].classify(v);
function fmt(v, key) {
  if (v === null) return "no data";
  const d = key === "fc" || key === "tss" || key === "bod" || key === "do" ? 0 : key === "po4" || key === "nh3" ? 3 : 1;
  return v.toLocaleString(undefined, { maximumFractionDigits: d }) + (PARAMS[key].unit ? " " + PARAMS[key].unit : "");
}
const badge = c => c ? `<span class="badge" style="background:${LEVELS[c.level].c};color:${LEVELS[c.level].t}">${c.label}</span>` : "–";

/* ---------- 6. CONTROLS ---------- */
function buildControls() {
  $("selQuarter").innerHTML = S.quarters.map(q => `<option value="${q.id}">${q.label}</option>`).join("");
  $("selQuarter").value = S.qid;
  $("selParam").innerHTML = Object.entries(PARAMS).map(([k, p]) => `<option value="${k}">${p.name}</option>`).join("");
  $("selParam").value = S.param;
  fillPeriods();
  $("selQuarter").onchange = e => { S.qid = e.target.value; fillPeriods(); refresh(); };
  $("selPeriod").onchange = e => { S.period = e.target.value === "avg" ? "avg" : +e.target.value; refresh(); };
  $("selParam").onchange = e => { S.param = e.target.value; refresh(); };
}
function fillPeriods() {          // "Quarter average" + each month of the selected quarter
  $("selPeriod").innerHTML = `<option value="avg">Quarter average</option>` +
    quarter().months.map((m, i) => `<option value="${i}">${m}</option>`).join("");
  S.period = "avg";
}

/* ---------- 7. REDRAW EVERYTHING ---------- */
function refresh() {
  const key = S.param, counts = [0, 0, 0, 0, 0], list = [];
  $("paramName").textContent = PARAMS[key].name;
  $("qNote").textContent = quarter().note || "";   // per-quarter caveats (missing data, phosphate type)
  S.stations.forEach(st => {
    const v = valueOf(st.id, key), c = classOf(key, v);
    const style = c ? LEVELS[c.level] : NO_DATA;
    if (c) counts[c.level]++;
    markers[st.id].setIcon(L.divIcon({
      className: "", iconSize: [34, 34],
      html: `<div class="pin${S.selected === st.id ? " sel" : ""}" style="background:${style.c};color:${style.t}">${c ? c.label : "–"}</div>`
    }));
    markers[st.id].bindPopup(popupHtml(st, v, c));
    list.push(`<li><button data-id="${st.id}" aria-pressed="${S.selected === st.id}"><span class="swatch" style="background:${style.c}"></span>${st.id} ${st.name}</button></li>`);
  });
  $("stationList").innerHTML = list.join("");
  $("stationList").querySelectorAll("button").forEach(b => b.onclick = () => { select(b.dataset.id); map.flyTo(markers[b.dataset.id].getLatLng(), 11); });
  $("legend").innerHTML = LEVELS.map((l, i) => `<li><span class="swatch" style="background:${l.c}"></span>${l.name} – ${counts[i]} station${counts[i] === 1 ? "" : "s"}</li>`).join("");
  if (S.selected) renderDetail();
}
const popupHtml = (st, v, c) =>
  `<strong>${st.id} – ${st.name}</strong><br>${st.bay}<br>${PARAMS[S.param].name}: ${fmt(v, S.param)} ${badge(c)}`;

/* ---------- 8. STATION DETAIL: table of all parameters + trend chart ---------- */
function select(id) { S.selected = id; refresh(); }
function renderDetail() {
  const st = S.stations.find(s => s.id === S.selected);
  $("detailHint").hidden = true; $("detailBody").hidden = false;
  $("detailTitle").textContent = `${st.id} – ${st.name} (${quarter().label}, ${S.period === "avg" ? "quarter average" : quarter().months[S.period]})`;
  $("detailTable").innerHTML = `<tr><th>Parameter</th><th>Value</th><th>Class</th></tr>` +
    Object.keys(PARAMS).map(k => { const v = valueOf(st.id, k); return `<tr><td>${PARAMS[k].name}</td><td>${fmt(v, k)}</td><td>${badge(classOf(k, v))}</td></tr>`; }).join("");
  drawChart(st.id);
}
// Monthly series across ALL loaded quarters for the selected map layer (gaps where no data/quarter)
function drawChart(id) {
  const key = S.param, labels = [], data = [];
  S.quarters.forEach(q => q.months.forEach((m, i) => {
    labels.push(`${m} ${q.year}`);
    data.push(q.stations[id]?.[key]?.[i] ?? null);
  }));
  chart?.destroy();
  chart = new Chart($("chart"), {
    type: "line",
    data: { labels, datasets: [{ label: `${PARAMS[key].name} ${PARAMS[key].unit}`, data, borderColor: "#0b6e8a", spanGaps: false,
      // Point colour = DENR class of that month's value
      pointBackgroundColor: data.map(v => v === null ? "#999" : LEVELS[PARAMS[key].classify(v).level].c), pointRadius: 5 }] },
    options: { maintainAspectRatio: false, plugins: { legend: { display: true } }, scales: { y: { beginAtZero: key !== "ph" } } }
  });
}

init();
