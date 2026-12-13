// 클락 인근 태풍 현황 (GDACS 열대성 저기압 목록 사용, 키 불필요)
// 응답은 30분 캐시. 예보 진로는 포함하지 않고 현재 위치/거리/방위/풍속만 돌려준다.

const CLARK = { lat: 15.145, lng: 120.588 };
const GDACS_URL = "https://www.gdacs.org/gdacsapi/api/events/geteventlist/SEARCH";
const RELEVANT_RADIUS_KM = 2500; // 이 거리 안의 태풍만 표시
const LOOKBACK_DAYS = 10;
const ACTIVE_WITHIN_HOURS = 36; // 마지막 갱신이 이 시간 이내면 진행 중으로 간주

const CACHE_TTL_MS = 30 * 60 * 1000;
let cache = { at: 0, body: null };
let inflight = null;

function toRad(d) {
  return (d * Math.PI) / 180;
}

function distanceKm(lat1, lng1, lat2, lng2) {
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

// 클락에서 태풍 위치를 본 방위 (8방위)
function bearingText(lat1, lng1, lat2, lng2) {
  const y = Math.sin(toRad(lng2 - lng1)) * Math.cos(toRad(lat2));
  const x =
    Math.cos(toRad(lat1)) * Math.sin(toRad(lat2)) -
    Math.sin(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.cos(toRad(lng2 - lng1));
  const deg = ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
  const names = ["북", "북동", "동", "남동", "남", "남서", "서", "북서"];
  return names[Math.round(deg / 45) % 8];
}

function fmtDate(d) {
  return d.toISOString().slice(0, 10);
}

function parseMs(v) {
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : null;
}

function normalize(feature) {
  const p = feature?.properties || {};
  const coords = feature?.geometry?.coordinates;
  if (!Array.isArray(coords) || coords.length < 2) return null;
  const lng = Number(coords[0]);
  const lat = Number(coords[1]);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;

  const modifiedMs = parseMs(p.datemodified) ?? parseMs(p.todate);
  const affected = Array.isArray(p.affectedcountries) ? p.affectedcountries : [];
  const affectsPH =
    affected.some((c) => c?.iso3 === "PHL" || c?.iso2 === "PH") ||
    /philippines/i.test(String(p.country || ""));

  const sev = p.severitydata || {};
  const windKmh = sev.severityunit === "km/h" && Number.isFinite(Number(sev.severity))
    ? Math.round(Number(sev.severity))
    : null;

  return {
    name: String(p.eventname || p.name || "").replace(/^Tropical Cyclone\s+/i, ""),
    alertLevel: p.alertlevel || p.episodealertlevel || "Green",
    lat,
    lng,
    distanceKm: Math.round(distanceKm(CLARK.lat, CLARK.lng, lat, lng)),
    direction: bearingText(CLARK.lat, CLARK.lng, lat, lng),
    windKmh,
    severityText: sev.severitytext || "",
    affectsPH,
    isCurrent: String(p.iscurrent).toLowerCase() === "true",
    updatedAt: modifiedMs ? new Date(modifiedMs).toISOString() : null,
    modifiedMs,
    reportUrl: p.url?.report || null
  };
}

const ALERT_LEVELS = ["Green", "Orange", "Red"]; // GDACS는 alertlevel을 하나씩만 받는다
const FETCH_TIMEOUT_MS = 8000;

async function fetchLevel(level, from, to) {
  const url =
    `${GDACS_URL}?eventlist=TC&alertlevel=${level}` +
    `&fromDate=${fmtDate(from)}&toDate=${fmtDate(to)}&pageSize=100&pageNumber=1`;
  const res = await fetch(url, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
  });
  if (!res.ok) throw new Error(`GDACS ${level} HTTP ${res.status}`);
  const text = await res.text();
  if (!text.trim()) return [];
  const data = JSON.parse(text);
  return Array.isArray(data?.features) ? data.features : [];
}

async function loadFromGdacs() {
  const now = new Date();
  const from = new Date(now.getTime() - LOOKBACK_DAYS * 24 * 60 * 60 * 1000);

  const results = await Promise.allSettled(ALERT_LEVELS.map((l) => fetchLevel(l, from, now)));
  const ok = results.filter((r) => r.status === "fulfilled");
  if (ok.length === 0) {
    throw new Error(results[0].reason?.message || "GDACS request failed");
  }
  const features = ok.flatMap((r) => r.value);

  const activeAfter = now.getTime() - ACTIVE_WITHIN_HOURS * 60 * 60 * 1000;
  const storms = features
    .map(normalize)
    .filter(Boolean)
    .filter((s) => s.isCurrent || (s.modifiedMs && s.modifiedMs >= activeAfter))
    .filter((s) => s.affectsPH || s.distanceKm <= RELEVANT_RADIUS_KM)
    .sort((a, b) => a.distanceKm - b.distanceKm)
    .map(({ modifiedMs, ...rest }) => rest);

  return { ok: true, fetchedAt: now.toISOString(), storms };
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "public, s-maxage=1800, stale-while-revalidate=1800");

  const now = Date.now();
  if (cache.body && now - cache.at < CACHE_TTL_MS) {
    return res.status(200).json(cache.body);
  }

  try {
    if (!inflight) {
      inflight = loadFromGdacs().finally(() => {
        inflight = null;
      });
    }
    const body = await inflight;
    cache = { at: Date.now(), body };
    return res.status(200).json(body);
  } catch (err) {
    // 실패 시 오래된 값이 있으면 그대로 돌려준다
    if (cache.body) return res.status(200).json({ ...cache.body, stale: true });
    res.setHeader("Cache-Control", "no-store");
    return res.status(502).json({ ok: false, error: String(err.message || err) });
  }
}
