// ADS-B 관찰 기록 (착륙 판단 규칙을 정하기 위한 데이터 수집용)
// - 1분에 한 번, 클락 공항 주변 항공기를 조회해 우리 편(진에어·아시아나·제주항공·에어로케이)의 고도·속도·거리를 Redis에 쌓는다
// - 클락 지상 수신이 되는지 확인할 수 있도록 매 조회의 커버리지 통계도 함께 쌓는다
// - 호출은 비행조회 페이지(1분 간격) 또는 외부 크론이 한다. Redis 잠금(50초)으로 1분에 한 번만 실제 조회한다
// - 결과 보기: /api/adsb-observe?view=summary[&day=YYYY-MM-DD]  /  ?view=raw[&cs=JNA45&limit=300]
// - 화면 표시나 착륙 판정에는 아직 쓰지 않는다 (기록만 한다)

import { kstDayKey, listPush, listRange, lockAcquire, redisEnabled, cacheGet, cacheSet } from "./_redis.js";

const CRK = { lat: 15.186, lon: 120.56 };
const RADIUS_NM = 60;
const OBSERVE_START_MIN = 20 * 60; // 20:00 KST
const OBSERVE_END_MIN = 4 * 60; // 04:00 KST
const SOURCE_TIMEOUT_MS = 3000;
const DATA_TTL_SEC = 21 * 24 * 3600;
const LOCK_SEC = 50;
const MAX_SAMPLES_PER_POLL = 40;
const OUR_CALLSIGN = /^(JNA|AAR|JJA|EOK)\d/;
const UA = "AngHelper-observer/1.0 (non-commercial travel helper; contact via site)";

const SOURCES = [
  {
    name: "airplanes.live",
    url: () => `https://api.airplanes.live/v2/point/${CRK.lat}/${CRK.lon}/${RADIUS_NM}`,
  },
  {
    name: "adsb.lol",
    url: () => `https://api.adsb.lol/v2/point/${CRK.lat}/${CRK.lon}/${RADIUS_NM}`,
  },
  {
    name: "adsb.fi",
    url: () => `https://opendata.adsb.fi/api/v3/lat/${CRK.lat}/lon/${CRK.lon}/dist/${RADIUS_NM}`,
  },
];

function kstMinutes(now) {
  const k = new Date(now + 9 * 3600 * 1000);
  return k.getUTCHours() * 60 + k.getUTCMinutes();
}

function inObserveWindow(now) {
  const m = kstMinutes(now);
  return m >= OBSERVE_START_MIN || m < OBSERVE_END_MIN;
}

// 기록 기준일: 새벽(06시 전)은 전날로 묶는다
function serviceDay(now) {
  return kstDayKey(now - 6 * 3600 * 1000);
}

function fmtKst(epochSec) {
  if (!epochSec) return "";
  const k = new Date(epochSec * 1000 + 9 * 3600 * 1000);
  return k.toISOString().slice(5, 19).replace("T", " ");
}

function distNm(lat, lon) {
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat - CRK.lat);
  const dLon = toRad(lon - CRK.lon);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(CRK.lat)) * Math.cos(toRad(lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * 3440.065 * Math.asin(Math.min(1, Math.sqrt(a)));
}

async function fetchSource(src) {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SOURCE_TIMEOUT_MS);
  try {
    const res = await fetch(src.url(), {
      headers: { "User-Agent": UA, Accept: "application/json" },
      signal: controller.signal,
    });
    if (!res.ok) return { name: src.name, status: res.status, ms: Date.now() - started };
    const json = await res.json();
    const list = Array.isArray(json?.ac) ? json.ac : Array.isArray(json?.aircraft) ? json.aircraft : null;
    if (!list) return { name: src.name, status: res.status, error: "no-list", ms: Date.now() - started };
    return { name: src.name, status: res.status, list, ms: Date.now() - started };
  } catch (e) {
    return { name: src.name, status: 0, error: e?.name === "AbortError" ? "timeout" : "fetch-failed", ms: Date.now() - started };
  } finally {
    clearTimeout(timer);
  }
}

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function round(v, d = 1) {
  return v === null ? null : Number(v.toFixed(d));
}

function normalize(ac) {
  const lat = num(ac.lat);
  const lon = num(ac.lon);
  const alt = ac.alt_baro === "ground" ? "ground" : num(ac.alt_baro);
  return {
    cs: String(ac.flight || "").trim().toUpperCase(),
    hex: String(ac.hex || "").toLowerCase(),
    reg: String(ac.r || ""),
    ty: String(ac.t || ""),
    alt,
    gs: round(num(ac.gs), 0),
    br: num(ac.baro_rate),
    la: lat === null ? null : round(lat, 4),
    lo: lon === null ? null : round(lon, 4),
    d: lat !== null && lon !== null ? round(distNm(lat, lon), 1) : null,
    sn: round(num(ac.seen), 0),
    sp: round(num(ac.seen_pos), 0),
    rs: round(num(ac.rssi), 0),
  };
}

function buildRecords(list, tSec, srcName) {
  const all = list.map(normalize);
  const samples = [];
  const groundNear = [];
  let low10 = 0;

  for (const a of all) {
    const isOurs = OUR_CALLSIGN.test(a.cs);
    // 콜사인이 빠진 저고도 근접 항공기도 함께 남긴다 (콜사인이 들쭉날쭉한지 확인용)
    const isLowNoCs =
      !a.cs && a.d !== null && a.d <= 30 && (a.alt === "ground" || (typeof a.alt === "number" && a.alt <= 8000));

    if (a.alt === "ground" && a.d !== null && a.d <= 3) groundNear.push(a.cs || a.hex);
    if (typeof a.alt === "number" && a.alt < 5000 && a.d !== null && a.d <= 10) low10 += 1;

    if (isOurs || isLowNoCs) samples.push({ t: tSec, src: srcName, ...a });
  }

  samples.sort((x, y) => (x.d ?? 999) - (y.d ?? 999));
  const stats = { t: tSec, src: srcName, total: all.length, groundNear, low10 };
  return { samples: samples.slice(0, MAX_SAMPLES_PER_POLL), stats };
}

async function runObserve(req, res) {
  res.setHeader("Cache-Control", "public, s-maxage=55");
  const now = Date.now();

  if (!inObserveWindow(now)) {
    return res.status(200).json({ ok: true, skipped: "outside-window" });
  }
  if (!redisEnabled()) {
    return res.status(200).json({ ok: false, skipped: "no-redis" });
  }
  const locked = await lockAcquire("adsb:observe", LOCK_SEC);
  if (!locked) {
    return res.status(200).json({ ok: true, skipped: "recent" });
  }

  const tSec = Math.floor(now / 1000);
  const day = serviceDay(now);
  const attempts = [];
  let got = null;

  for (const src of SOURCES) {
    const r = await fetchSource(src);
    attempts.push({ name: r.name, status: r.status, ...(r.error ? { error: r.error } : {}), ms: r.ms });
    if (r.list) {
      got = r;
      break;
    }
  }

  const last = { t: tSec, day, attempts, ok: Boolean(got), count: got ? got.list.length : 0 };
  const writes = [];

  if (got) {
    const { samples, stats } = buildRecords(got.list, tSec, got.name);
    writes.push(listPush(`adsb:obs:${day}`, samples.map((s) => JSON.stringify(s)), DATA_TTL_SEC));
    writes.push(listPush(`adsb:stats:${day}`, [JSON.stringify(stats)], DATA_TTL_SEC));
  } else {
    // 전부 실패한 시도도 기록해 원인(403 등)을 볼 수 있게 한다
    writes.push(listPush(`adsb:fail:${day}`, [JSON.stringify({ t: tSec, attempts })], DATA_TTL_SEC));
  }
  writes.push(cacheSet("adsb:last", last, DATA_TTL_SEC));
  await Promise.all(writes);

  return res.status(200).json({ ok: Boolean(got), count: last.count, attempts });
}

function parseList(rows) {
  const out = [];
  for (const raw of rows || []) {
    try {
      out.push(JSON.parse(raw));
    } catch {
      /* 깨진 줄은 건너뛴다 */
    }
  }
  return out;
}

function validDay(v, now) {
  const s = String(v || "");
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : serviceDay(now);
}

async function runView(req, res) {
  res.setHeader("Cache-Control", "no-store");
  const now = Date.now();
  const view = String(req.query?.view || "summary");
  const day = validDay(req.query?.day, now);

  if (!redisEnabled()) return res.status(200).json({ ok: false, error: "no-redis" });

  if (view === "raw") {
    const cs = String(req.query?.cs || "").trim().toUpperCase();
    const limit = Math.min(1000, Math.max(1, Number(req.query?.limit) || 300));
    const rows = parseList(await listRange(`adsb:obs:${day}`, 0, -1));
    const picked = (cs ? rows.filter((r) => r.cs === cs || r.hex === cs.toLowerCase()) : rows).slice(-limit);
    return res.status(200).json({
      day,
      count: picked.length,
      samples: picked.map((r) => ({ ...r, kst: fmtKst(r.t) })),
    });
  }

  const [obsRaw, statRaw, failRaw, last] = await Promise.all([
    listRange(`adsb:obs:${day}`, 0, -1),
    listRange(`adsb:stats:${day}`, 0, -1),
    listRange(`adsb:fail:${day}`, 0, -1),
    cacheGet("adsb:last"),
  ]);
  const samples = parseList(obsRaw);
  const stats = parseList(statRaw);
  const fails = parseList(failRaw);

  // 편별 요약 (콜사인 기준, 콜사인이 없는 기록은 hex로 묶는다)
  const flights = {};
  for (const s of samples) {
    const key = s.cs || `(no-callsign) ${s.hex}`;
    const f = (flights[key] ||= {
      hex: new Set(),
      reg: "",
      type: "",
      first: s.t,
      last: s.t,
      samples: 0,
      minAlt: null,
      minAltAt: 0,
      minDist: null,
      groundSeen: 0,
      lastAlt: null,
      lastDist: null,
      lastRate: null,
      lastSrc: "",
    });
    f.hex.add(s.hex);
    if (s.reg) f.reg = s.reg;
    if (s.ty) f.type = s.ty;
    f.first = Math.min(f.first, s.t);
    f.samples += 1;
    if (s.alt === "ground") f.groundSeen += 1;
    if (typeof s.alt === "number" && (f.minAlt === null || s.alt < f.minAlt)) {
      f.minAlt = s.alt;
      f.minAltAt = s.t;
    }
    if (s.d !== null && (f.minDist === null || s.d < f.minDist)) f.minDist = s.d;
    if (s.t >= f.last) {
      f.last = s.t;
      f.lastAlt = s.alt;
      f.lastDist = s.d;
      f.lastRate = s.br;
      f.lastSrc = s.src;
    }
  }

  const flightList = Object.entries(flights)
    .map(([cs, f]) => ({
      callsign: cs,
      hex: Array.from(f.hex),
      reg: f.reg,
      type: f.type,
      firstSeen: fmtKst(f.first),
      lastSeen: fmtKst(f.last),
      samples: f.samples,
      minAltFt: f.minAlt,
      minAltAt: fmtKst(f.minAltAt),
      minDistNm: f.minDist,
      lastAlt: f.lastAlt,
      lastDistNm: f.lastDist,
      lastBaroRate: f.lastRate,
      groundSamples: f.groundSeen,
      lastSource: f.lastSrc,
    }))
    .sort((a, b) => (a.firstSeen < b.firstSeen ? -1 : 1));

  // 조회 간격이 3분 넘게 비는 구간 (탭이 꺼져 있던 시간 확인용)
  const times = stats.map((s) => s.t).sort((a, b) => a - b);
  const gaps = [];
  for (let i = 1; i < times.length; i++) {
    if (times[i] - times[i - 1] > 180) {
      gaps.push({ from: fmtKst(times[i - 1]), to: fmtKst(times[i]), minutes: Math.round((times[i] - times[i - 1]) / 60) });
    }
  }

  const srcCount = {};
  for (const s of stats) srcCount[s.src] = (srcCount[s.src] || 0) + 1;

  const groundPolls = stats.filter((s) => s.groundNear && s.groundNear.length > 0);
  const groundIds = new Set();
  for (const s of groundPolls) for (const id of s.groundNear) groundIds.add(id);

  return res.status(200).json({
    day,
    polls: stats.length,
    firstPoll: fmtKst(times[0]),
    lastPoll: fmtKst(times[times.length - 1]),
    gapsOver3min: gaps,
    sources: srcCount,
    failedPolls: fails.length,
    lastFailures: fails.slice(-5).map((f) => ({ kst: fmtKst(f.t), attempts: f.attempts })),
    coverage: {
      avgAircraftInRadius: stats.length ? Math.round(stats.reduce((n, s) => n + s.total, 0) / stats.length) : 0,
      pollsWithGroundWithin3NM: groundPolls.length,
      groundWithin3NMIds: Array.from(groundIds),
      maxLowWithin10NM: stats.reduce((m, s) => Math.max(m, s.low10 || 0), 0),
    },
    lastRun: last ? { ...last, kst: fmtKst(last.t) } : null,
    flights: flightList,
  });
}

export default async function handler(req, res) {
  try {
    if (req.query?.view) return await runView(req, res);
    return await runObserve(req, res);
  } catch (e) {
    res.setHeader("Cache-Control", "no-store");
    return res.status(200).json({ ok: false, error: "observe-failed" });
  }
}
