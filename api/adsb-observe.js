// ADS-B 관찰 기록 (착륙 판단 규칙을 정하기 위한 데이터 수집용)
// - 1분에 한 번, 클락 공항 주변 항공기를 조회해 오늘 출발 조회에 잡힌 클락행 편(진에어·아시아나·제주항공·에어로케이·대한항공)의 고도·속도·거리를 Redis에 쌓는다
// - 대상 편은 출발 조회 저장본(인천 icn:cache, 청주·부산 kac:state)의 편명을 콜사인으로 바꿔 정한다 (저장본이 비어 있으면 항공사 접두어로 대신한다)
// - 클락 지상 수신이 되는지 확인할 수 있도록 매 조회의 커버리지 통계도 함께 쌓는다
// - 호출은 비행조회 페이지(1분 간격) 또는 외부 크론이 한다. Redis 잠금(50초)으로 1분에 한 번만 실제 조회한다
// - 결과 보기: /api/adsb-observe?view=summary[&day=YYYY-MM-DD]  /  ?view=raw[&cs=JNA45&limit=300]
// - 화면 표시나 착륙 판정에는 아직 쓰지 않는다 (기록만 한다)

import { LANDING_RULES, flightTimeToEpoch, isTargetActive, publicTrack, updateTracks, evaluateTrack } from "./_landing.js";
import { isProduction, kstDayKey, listPush, listRange, lockAcquire, redisEnabled, cacheGet, cacheSet, createBudget } from "./_redis.js";

const CRK = { lat: 15.186, lon: 120.56 };
const RADIUS_NM = 60;
const OBSERVE_START_MIN = 20 * 60; // 20:00 KST
const OBSERVE_END_MIN = 4 * 60; // 04:00 KST
const SOURCE_TIMEOUT_MS = 3000;
const DATA_TTL_SEC = 21 * 24 * 3600;
const LOCK_SEC = 50;
const MAX_SAMPLES_PER_POLL = 40;
const OUR_CALLSIGN = /^(JNA|AAR|JJA|EOK|KAL)\d/;
const TARGET_CACHE_MS = 5 * 60 * 1000;
// 비정상 반복 호출 방지용 하루 실행 상한 (정상은 1분에 1회, 하루 최대 약 480회)
const budget = createBudget("obs", { prodCap: 600, previewCap: 600 });

// 항공사 코드(IATA) ↔ 콜사인 접두어(ICAO). 항공사는 이 다섯 곳으로 고정
const IATA_TO_ICAO = { LJ: "JNA", OZ: "AAR", "7C": "JJA", RF: "EOK", KE: "KAL" };
const ICAO_TO_IATA = Object.fromEntries(Object.entries(IATA_TO_ICAO).map(([a, b]) => [b, a]));
const AIRLINE_NAME = { JNA: "진에어", AAR: "아시아나항공", JJA: "제주항공", EOK: "에어로케이", KAL: "대한항공" };

function toCallsign(code) {
  const m = /^([A-Z0-9]{2})0*(\d{1,4})$/.exec(String(code || "").trim().toUpperCase());
  if (!m || !IATA_TO_ICAO[m[1]]) return ""; // 앞자리 0은 지운다 (LJ045 → JNA45)
  return IATA_TO_ICAO[m[1]] + m[2];
}

// 항공기가 보내는 콜사인은 번호 앞에 0이 붙을 수 있어(JNA045) 비교할 때는 0을 뗀 형태(JNA45)로 맞춘다
function normCs(cs) {
  const m = /^([A-Z]{3})0*(\d{1,4})$/.exec(String(cs || "").trim().toUpperCase());
  return m ? m[1] + m[2] : String(cs || "").trim().toUpperCase();
}

function labelOf(callsign) {
  const m = /^([A-Z]{3})0*(\d+)$/.exec(callsign || "");
  if (!m || !ICAO_TO_IATA[m[1]]) return { fn: "", airline: "" };
  return { fn: ICAO_TO_IATA[m[1]] + m[2], airline: AIRLINE_NAME[m[1]] };
}

let targetCache = { day: "", at: 0, set: new Set(), info: new Map() };

// 오늘 출발 조회에 잡힌 클락행 편의 콜사인 집합과 편별 시각 정보
// (저장본을 읽고 몇 분간 인스턴스 메모리에 둔다) info: 콜사인 → { tk: 이륙 epoch ms | null, sched: 예정 epoch ms | null }
async function loadTargetInfo(now) {
  const flightDay = kstDayKey(now - 9 * 3600 * 1000).replace(/-/g, "");
  if (targetCache.day === flightDay && now - targetCache.at < TARGET_CACHE_MS && targetCache.set.size > 0) {
    return targetCache;
  }
  const [icn, kac] = await Promise.all([cacheGet(`icn:cache:${flightDay}`), cacheGet("kac:state")]);
  const set = new Set();
  const info = new Map();
  const put = (cs, sched, actual, origin) => {
    if (!cs) return;
    set.add(cs);
    const schedMs = flightTimeToEpoch(flightDay, sched);
    const tkMs = actual ? flightTimeToEpoch(flightDay, actual) : null;
    const prev = info.get(cs);
    info.set(cs, {
      sched: schedMs ?? prev?.sched ?? null,
      tk: tkMs ?? prev?.tk ?? null,
      // 공동운항 묶음 키: 출발지 + 예정시각이 같은 편은 한 비행기 (화면의 묶는 기준과 같다)
      grp: `${origin}|${sched || ""}`,
    });
  };
  for (const f of icn?.flights || []) {
    put(toCallsign(f?.flightNumber), f?.scheduledTime, f?.actualTakeoffTime, "ICN");
  }
  for (const entry of kac?.rows || []) {
    const row = Array.isArray(entry) ? entry[1] : null;
    if (!row) continue;
    if (String(row.CITY || "").toUpperCase() !== "CRK" || String(row.IO || "").toUpperCase() !== "O") continue;
    const d = String(row.FLIGHT_DATE || "").replace(/\D/g, "");
    if (d && d !== flightDay) continue;
    const std = String(row.STD || "").replace(/\D/g, "").slice(-4);
    const etd = String(row.ETD || "").replace(/\D/g, "").slice(-4);
    const rmk = `${row.RMK_KOR || ""} ${row.RMK_ENG || ""}`.toUpperCase();
    const departed = rmk.includes("출발") || rmk.includes("이륙") || rmk.includes("DEPARTED");
    put(toCallsign(row.AIR_FLN), std, departed ? etd || std : "", String(row.AIRPORT || "").toUpperCase());
  }
  if (set.size > 0) targetCache = { day: flightDay, at: now, set, info };
  return { day: flightDay, at: now, set, info };
}

async function loadTargets(now) {
  return (await loadTargetInfo(now)).set;
}

const UA = "AngHelper-observer/1.0 (non-commercial travel helper; contact via site)";

// airplanes.live는 Vercel 서버에서 403으로 막혀 있어(2026-12-15 확인) 쓰지 않는다
// adsb.fi를 먼저 조회한다(2026-12-17 관찰: 성공 100%, 더 낮은 고도까지 수신). 실패했을 때만 adsb.lol로 대신한다
const SOURCES = [
  {
    name: "adsb.fi",
    url: () => `https://opendata.adsb.fi/api/v3/lat/${CRK.lat}/lon/${CRK.lon}/dist/${RADIUS_NM}`,
  },
  {
    name: "adsb.lol",
    url: () => `https://api.adsb.lol/v2/point/${CRK.lat}/${CRK.lon}/${RADIUS_NM}`,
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
    st: String(ac.type || ""), // 신호 종류 (adsb_icao, mlat, mode_s 등) — 콜사인이 빠지는 이유 확인용
  };
}

function buildRecords(list, tSec, srcName, targets) {
  const all = list.map(normalize);
  const samples = [];
  const groundNear = [];
  const otherPrefix = [];
  let low10 = 0;

  for (const a of all) {
    // 저장본에서 대상 편을 찾았으면 그 편만, 못 찾았으면 항공사 접두어로 대신한다
    const isToday = targets.size > 0 && targets.has(normCs(a.cs));
    const isOurs = targets.size > 0 ? isToday : OUR_CALLSIGN.test(a.cs);
    // 접두어는 같지만 오늘 목록에 없는 콜사인은 이름만 남긴다 (편명 변환이 어긋났는지 확인용)
    if (targets.size > 0 && !isToday && OUR_CALLSIGN.test(a.cs) && otherPrefix.length < 10) otherPrefix.push(a.cs);
    // 콜사인이 빠진 저고도 근접 항공기도 함께 남긴다 (콜사인이 들쭉날쭉한지 확인용)
    const isLowNoCs =
      !a.cs && a.d !== null && a.d <= 30 && (a.alt === "ground" || (typeof a.alt === "number" && a.alt <= 8000));

    if (a.alt === "ground" && a.d !== null && a.d <= 3) groundNear.push(a.cs || a.hex);
    if (typeof a.alt === "number" && a.alt < 5000 && a.d !== null && a.d <= 10) low10 += 1;

    if (isOurs || isLowNoCs) samples.push({ t: tSec, src: srcName, ...a, ...(isToday ? { td: 1 } : {}) });
  }

  samples.sort((x, y) => (x.d ?? 999) - (y.d ?? 999));
  const stats = { t: tSec, src: srcName, total: all.length, groundNear, low10, targets: targets.size, otherPrefix };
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
  const day = serviceDay(now);
  const tInfo = await loadTargetInfo(now);
  const targets = tInfo.set;
  // 추적 결과는 화면의 기준일(09:00에 바뀜)과 같은 날짜 키를 쓴다 (06~09시에 열어도 어젯밤 결과가 보이게)
  const trackKey = `adsb:track:${kstDayKey(now - 9 * 3600 * 1000)}`;
  const trackState = (await cacheGet(trackKey)) || { tracks: {}, hexToCs: {} };
  // 편별 조회 구간(이륙 2시간 50분 뒤 ~ 4시간 30분 뒤, 착륙 판정 뒤 10분까지)에 든 편이 하나라도 있을 때만 조회한다
  // 대상 정보가 없으면(저장본 비어 있음) 기존 20:00~04:00 구간을 그대로 쓴다
  const tFor = (cs) => tInfo.info.get(cs) || { tk: null, sched: null, grp: "" };
  if (targets.size > 0) {
    let anyKnown = false;
    let anyActive = false;
    // 같은 묶음(공동운항)의 한 편이 착륙하면 묶음 전체를 착륙으로 본다
    // (KAL5xxx 같은 공동운항 번호는 하늘에 나타나지 않아 스스로는 착륙 판정이 나지 않는다)
    const groupLanded = new Map();
    for (const cs of targets) {
      const tr = trackState.tracks[cs];
      const inf = tFor(cs);
      const la = tr ? evaluateTrack(tr, now).landedAt : null;
      if (la && inf.grp && (!groupLanded.has(inf.grp) || la < groupLanded.get(inf.grp))) groupLanded.set(inf.grp, la);
    }
    for (const cs of targets) {
      const inf = tFor(cs);
      const landedAt = groupLanded.get(inf.grp) ?? null;
      const act = isTargetActive(inf, now, landedAt);
      if (act === null) continue;
      anyKnown = true;
      if (act) {
        anyActive = true;
        break;
      }
    }
    if (anyKnown && !anyActive) {
      return res.status(200).json({ ok: true, skipped: "no-flight-in-window" });
    }
  }

  const locked = await lockAcquire("adsb:observe", LOCK_SEC);
  if (!locked) {
    return res.status(200).json({ ok: true, skipped: "recent" });
  }

  if (!(await budget.reserve(1))) {
    return res.status(200).json({ ok: false, skipped: "daily-cap" });
  }

  const tSec = Math.floor(now / 1000);
  // adsb.fi를 먼저 조회하고, 실패했을 때만 adsb.lol로 대신한다 (호출 수 절반)
  const results = [];
  for (const src of SOURCES) {
    const r = await fetchSource(src);
    results.push(r);
    if (r.list) break;
  }
  const attempts = results.map((r) => ({
    name: r.name,
    status: r.status,
    ...(r.error ? { error: r.error } : {}),
    ms: r.ms,
  }));
  const okResults = results.filter((r) => r.list);
  const got = okResults.length > 0;

  const last = {
    t: tSec,
    day,
    attempts,
    ok: got,
    count: okResults.reduce((n, r) => Math.max(n, r.list.length), 0),
    targets: targets.size,
  };
  const writes = [];

  for (const r of okResults) {
    const { samples, stats } = buildRecords(r.list, tSec, r.name, targets);
    if (samples.length > 0) writes.push(listPush(`adsb:obs:${day}`, samples.map((x) => JSON.stringify(x)), DATA_TTL_SEC));
    writes.push(listPush(`adsb:stats:${day}`, [JSON.stringify(stats)], DATA_TTL_SEC));
  }
  if (!got || okResults.length < results.length) {
    // 실패한 소스는 원인(403·429 등)을 볼 수 있게 남긴다. 하나라도 성공했으면 partial로 표시한다
    writes.push(
      listPush(
        `adsb:fail:${day}`,
        [JSON.stringify({ t: tSec, attempts: attempts.filter((a) => a.status !== 200 || a.error), ...(got ? { partial: true } : {}) })],
        DATA_TTL_SEC
      )
    );
  }
  if (got) {
    // 대상 편의 최신 신호로 추적 상태를 갱신한다 (착륙 판정·진행률 계산용)
    const updated = updateTracks(trackState, okResults[0].list.map(normalize), tSec, targets);
    writes.push(cacheSet(trackKey, updated, DATA_TTL_SEC));
  }
  writes.push(cacheSet("adsb:last", last, DATA_TTL_SEC));
  await Promise.all(writes);

  return res.status(200).json({ ok: got, count: last.count, attempts });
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
      today: false,
      minAlt: null,
      minAltAt: 0,
      minDist: null,
      groundSeen: 0,
      lastAlt: null,
      lastDist: null,
      lastRate: null,
      lastSrc: "",
      bySrc: {},
      signals: new Set(),
    });
    f.hex.add(s.hex);
    if (s.td) f.today = true;
    if (s.reg) f.reg = s.reg;
    if (s.ty) f.type = s.ty;
    if (s.st) f.signals.add(s.st);
    const b = (f.bySrc[s.src] ||= { samples: 0, minAlt: null, lastAlt: null, lastT: 0 });
    b.samples += 1;
    if (typeof s.alt === "number" && (b.minAlt === null || s.alt < b.minAlt)) b.minAlt = s.alt;
    if (s.t >= b.lastT) {
      b.lastT = s.t;
      b.lastAlt = s.alt;
    }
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
      ...labelOf(cs),
      inTodayList: f.today,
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
      signalTypes: Array.from(f.signals),
      bySource: Object.fromEntries(
        Object.entries(f.bySrc).map(([k, b]) => [k, { samples: b.samples, minAltFt: b.minAlt, lastAlt: b.lastAlt, lastSeen: fmtKst(b.lastT) }])
      ),
    }))
    .sort((a, b) => (a.firstSeen < b.firstSeen ? -1 : 1));

  // 조회 간격이 3분 넘게 비는 구간 (탭이 꺼져 있던 시간 확인용)
  const times = Array.from(new Set(stats.map((s) => s.t))).sort((a, b) => a - b);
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
    polls: times.length,
    firstPoll: fmtKst(times[0]),
    lastPoll: fmtKst(times[times.length - 1]),
    gapsOver3min: gaps,
    sources: srcCount,
    failedPolls: fails.filter((f) => !f.partial).length,
    sourceFailures: fails.reduce((o, f) => {
      for (const a of f.attempts || []) o[`${a.name}:${a.error || a.status}`] = (o[`${a.name}:${a.error || a.status}`] || 0) + 1;
      return o;
    }, {}),
    lastFailures: fails.slice(-5).map((f) => ({ kst: fmtKst(f.t), attempts: f.attempts })),
    coverage: {
      avgAircraftInRadius: stats.length ? Math.round(stats.reduce((n, s) => n + s.total, 0) / stats.length) : 0,
      pollsWithGroundWithin3NM: groundPolls.length,
      groundWithin3NMIds: Array.from(groundIds),
      maxLowWithin10NM: stats.reduce((m, s) => Math.max(m, s.low10 || 0), 0),
    },
    todayTargetCount: stats.reduce((m, s) => Math.max(m, s.targets || 0), 0),
    // 접두어는 같지만 오늘 출발 조회 목록에 없던 콜사인 (편명 변환이 어긋났는지 확인용)
    prefixNotInTodayList: Array.from(new Set(stats.flatMap((s) => s.otherPrefix || []))),
    lastRun: last ? { ...last, kst: fmtKst(last.t) } : null,
    flights: flightList,
  });
}

export default async function handler(req, res) {
  try {
    if (req.query?.view) return await runView(req, res);
    // 프리뷰는 기록하지 않는다 (운영과 같은 Redis를 쓰므로 중복 기록·예산 소진을 막는다). 조회(view)만 가능.
    if (!isProduction()) {
      res.setHeader("Cache-Control", "no-store");
      return res.status(200).json({ ok: true, skipped: "preview" });
    }
    return await runObserve(req, res);
  } catch (e) {
    res.setHeader("Cache-Control", "no-store");
    return res.status(200).json({ ok: false, error: "observe-failed" });
  }
}
