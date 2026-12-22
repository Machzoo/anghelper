import { cacheGet, cacheSet, createBudget, isProduction, lockAcquire, lockRelease } from "./_redis.js";
import { getExpectedToday, getScheduleCalendar } from "./_schedule.js";

function getEffectiveKacDate(requestedDate = "", now = new Date()) {
  const cleaned = String(requestedDate || "").replace(/\D/g, "").trim();
  if (/^\d{8}$/.test(cleaned)) {
    return cleaned;
  }

  const utcMs = now.getTime() + now.getTimezoneOffset() * 60000;
  const kst = new Date(utcMs + 9 * 3600 * 1000);
  if (kst.getHours() < 9) {
    kst.setDate(kst.getDate() - 1);
  }

  const yyyy = kst.getFullYear();
  const mm = String(kst.getMonth() + 1).padStart(2, "0");
  const dd = String(kst.getDate()).padStart(2, "0");
  return `${yyyy}${mm}${dd}`;
}

function buildServiceKeyParam(rawKey) {
  const trimmed = String(rawKey || "").trim();
  if (!trimmed) return "";
  if (/%[0-9A-Fa-f]{2}/.test(trimmed)) {
    return trimmed;
  }
  return encodeURIComponent(trimmed);
}

function normalizeTime4(val, fallback = "") {
  const digits = String(val ?? "").replace(/\D/g, "");
  if (!digits) return fallback;
  return digits.slice(-4).padStart(4, "0");
}

function parseAirportSet(rawValue, defaultAirports = []) {
  const tokens = String(rawValue || "")
    .split(",")
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean);
  return new Set(tokens.length > 0 ? tokens : defaultAirports);
}

async function fetchKacDetailPage({ keyParam, pageNo = 1, numOfRows = 100 }) {
  const qs = new URLSearchParams();
  qs.set("pageNo", String(pageNo));
  qs.set("numOfRows", String(numOfRows));
  qs.set("type", "json");

  const queryStr = qs.toString();
  const baseUrl = "https://apis.data.go.kr/B551178/flight-status/detail";
  const endpoint = `${baseUrl}?serviceKey=${keyParam}&${queryStr}`;
  const maskedEndpoint = `${baseUrl}?serviceKey=MASKED&${queryStr}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);

  try {
    const upstream = await fetch(endpoint, { signal: controller.signal });
    const bodyText = await upstream.text();

    if (!upstream.ok) {
      return {
        ok: false,
        maskedEndpoint,
        error: `KAC detail HTTP ${upstream.status}`,
        status: upstream.status,
        rateLimited: upstream.status === 429,
        totalCount: 0,
        items: [],
      };
    }

    let raw = null;
    try {
      raw = JSON.parse(bodyText);
    } catch {
      return {
        ok: false,
        maskedEndpoint,
        error: "KAC detail non-JSON response",
        totalCount: 0,
        items: [],
      };
    }

    const cmmMsgHeader = raw?.OpenAPI_ServiceResponse?.cmmMsgHeader || null;
    if (cmmMsgHeader) {
      return {
        ok: false,
        maskedEndpoint,
        error: cmmMsgHeader.errMsg || "KAC gateway error",
        code: cmmMsgHeader.returnReasonCode || "",
        // 22: 서비스 요청 제한 횟수 초과 (하루 호출 한도)
        rateLimited: String(cmmMsgHeader.returnReasonCode || "") === "22",
        totalCount: 0,
        items: [],
      };
    }

    const header = raw?.response?.header || {};
    const resultCode = header.resultCode;
    if (resultCode && String(resultCode) !== "00" && String(resultCode) !== "0") {
      return {
        ok: false,
        maskedEndpoint,
        error: header.resultMsg || `KAC API error (${resultCode})`,
        code: String(resultCode),
        rateLimited: String(resultCode) === "22",
        totalCount: 0,
        items: [],
      };
    }

    const body = raw?.response?.body || {};
    const rawItems = body?.items?.item;
    const items = Array.isArray(rawItems) ? rawItems : rawItems ? [rawItems] : [];

    return {
      ok: true,
      maskedEndpoint,
      totalCount: Number(body?.totalCount ?? items.length),
      items,
    };
  } catch (err) {
    return {
      ok: false,
      maskedEndpoint,
      error: err && err.name === "AbortError" ? "KAC detail fetch timeout" : String(err?.message || err),
      totalCount: 0,
      items: [],
    };
  } finally {
    clearTimeout(timer);
  }
}

// ─── 조회 대상과 호출 예산 ─────────────────────────────────────────────
// 한국공항공사 API는 날짜·공항 필터가 없고 numOfRows 최대 100건이며, 하루 호출 한도가 1,000건이다.
// 전체 목록(약 50페이지)을 매번 받으면 하루 20회가 한계라서, 우리 편(부산·청주 → 클락 출발)이
// 들어 있는 페이지만 기억해 두었다가 그 페이지(앞뒤 1페이지 포함)만 다시 조회한다.
const WATCH_ORIGINS = new Set(["CJJ", "PUS"]);
const WATCH_DEST = "CRK";
const PAGE_SIZE = 100;
const MAX_PAGES = 60;
const CONCURRENCY = 5;
const REFRESH_TTL_MS = 5 * 60 * 1000; // 서버 갱신 최소 간격
const FAIL_RETRY_MS = 30 * 1000; // 조회 실패 시 재시도 대기
const LIMITED_RECHECK_MS = 5 * 60 * 1000; // 한도에 막힌 동안 상태를 다시 확인하는 간격 (공공 API는 호출하지 않음)
const MIN_FULL_SCAN_GAP_MS = 30 * 60 * 1000; // 전체 재탐색 최소 간격
const MAX_FULL_SCANS_PER_DAY = 4; // 모든 인스턴스 합쳐 하루 전체 탐색 상한 (주기 재탐색 포함)
const PERIODIC_FULL_SCAN_MS = 90 * 60 * 1000; // 새 편(놓친 편·부정기편)을 찾기 위한 주기 전체 재탐색 간격
const NARROW_RADIUS = 1; // 평소 갱신: 기억한 페이지 앞뒤 1페이지
const WIDE_RADIUS = 4; // 편이 안 보일 때: 앞뒤 4페이지로 확장 (전체 탐색보다 훨씬 저렴)
const MAX_WIDE_REFRESH_PER_DAY = 8; // 모든 인스턴스 합쳐 하루 확장 갱신 상한

// 하루 호출 한도 1,000건. 카운터는 Redis로 모든 인스턴스(운영/프리뷰)가 공유한다.
// 운영은 600건, 프리뷰는 합계가 150건에 닿으면 멈춘다. 429를 받으면 그날은 호출을 중단한다.
const budget = createBudget("kac", { prodCap: 600, previewCap: 150 });
const STATE_KEY = "kac:state";
const LOCK_KEY = "kac:refresh";
const STATE_TTL_SEC = 2 * 24 * 3600;

// 서버 조회 허용 시간대(KST): 19:30 ~ 익일 02:30
const POLL_START_MIN = 19 * 60 + 30;
const POLL_END_MIN = 2 * 60 + 30;

function getKstClock(now = Date.now()) {
  const kst = new Date(now + 9 * 3600 * 1000);
  return {
    minutes: kst.getUTCHours() * 60 + kst.getUTCMinutes(),
    dayKey: kst.toISOString().slice(0, 10),
  };
}

function isInPollWindow(minutes) {
  return minutes >= POLL_START_MIN || minutes < POLL_END_MIN;
}

// 지금 조회 시간대가 시작된 시각(epoch ms): 19:30 이후면 오늘 19:30, 02:30 이전이면 어제 19:30
function currentPollWindowStartMs(now = Date.now()) {
  const kst = new Date(now + 9 * 3600 * 1000);
  const minutes = kst.getUTCHours() * 60 + kst.getUTCMinutes();
  const dayStartKst = Date.UTC(kst.getUTCFullYear(), kst.getUTCMonth(), kst.getUTCDate());
  const startKst = dayStartKst - (minutes < POLL_START_MIN ? 24 * 3600 * 1000 : 0) + POLL_START_MIN * 60 * 1000;
  return startKst - 9 * 3600 * 1000;
}

let watchState = {
  expiresAt: 0,
  rows: new Map(), // 우리 편 행 (UFID → row)
  pages: new Set(), // 우리 편이 들어 있는 페이지 번호
  totalPages: 0,
  totalCount: 0,
  lastFullScanAt: 0,
  maskedEndpoint: "",
  limited: false, // 한도/429로 최신 값을 못 받은 상태
};
let watchInflight = null;

// Redis에 저장된 공유 상태를 가져와 인스턴스 메모리에 반영한다 (Redis가 없으면 메모리 값을 그대로 쓴다)
async function loadSharedState() {
  const s = await cacheGet(STATE_KEY);
  if (!s || typeof s !== "object") return;
  watchState = {
    expiresAt: Number(s.expiresAt) || 0,
    rows: new Map(Array.isArray(s.rows) ? s.rows : []),
    pages: new Set(Array.isArray(s.pages) ? s.pages : []),
    totalPages: Number(s.totalPages) || 0,
    totalCount: Number(s.totalCount) || 0,
    lastFullScanAt: Number(s.lastFullScanAt) || 0,
    maskedEndpoint: String(s.maskedEndpoint || ""),
    limited: Boolean(s.limited),
  };
}

async function saveSharedState() {
  await cacheSet(
    STATE_KEY,
    {
      expiresAt: watchState.expiresAt,
      rows: Array.from(watchState.rows.entries()),
      pages: Array.from(watchState.pages),
      totalPages: watchState.totalPages,
      totalCount: watchState.totalCount,
      lastFullScanAt: watchState.lastFullScanAt,
      maskedEndpoint: watchState.maskedEndpoint,
      limited: watchState.limited,
    },
    STATE_TTL_SEC
  );
}

function isWatchedRow(row) {
  return (
    WATCH_ORIGINS.has(String(row.AIRPORT || "").trim().toUpperCase()) &&
    String(row.CITY || "").trim().toUpperCase() === WATCH_DEST &&
    String(row.IO || "").trim().toUpperCase() === "O"
  );
}

function rowKey(row) {
  const ufid = String(row.UFID || "").trim();
  if (ufid) return ufid;
  return [row.FLIGHT_DATE, row.AIR_FLN, row.AIRPORT, row.STD]
    .map((v) => String(v || "").trim())
    .join("_");
}

function rowFlightDate(row) {
  return String(row.FLIGHT_DATE || "").replace(/\D/g, "").trim();
}

const BUDGET_EXHAUSTED = {
  ok: false,
  budget: true,
  rateLimited: true,
  error: "daily call budget reached",
};

// 호출 수를 먼저 예약한 뒤 조회한다. 429/한도 초과 응답을 받으면 그날은 호출을 중단한다.
async function fetchPageBatch(keyParam, pages) {
  if (!(await budget.reserve(pages.length))) return null;
  const results = await Promise.all(
    pages.map(async (page) => ({
      page,
      ...(await fetchKacDetailPage({ keyParam, pageNo: page, numOfRows: PAGE_SIZE })),
    }))
  );
  if (results.some((r) => r.rateLimited)) await budget.block();
  return results;
}

function collectWatched(rows, foundPages, page, items) {
  for (const row of items) {
    if (isWatchedRow(row)) {
      rows.set(rowKey(row), row);
      foundPages.add(page);
    }
  }
}

// 전체 페이지를 훑어 우리 편이 있는 페이지를 학습한다 (약 50호출)
async function runFullScan(keyParam) {
  if (!(await budget.incrField("fullscans", MAX_FULL_SCANS_PER_DAY))) {
    return { ok: false, rateLimited: true, error: "daily full scan limit reached" };
  }
  const firstBatch = await fetchPageBatch(keyParam, [1]);
  if (!firstBatch) return { ...BUDGET_EXHAUSTED };
  const [first] = firstBatch;
  if (!first.ok) {
    return { ok: false, error: first.error, rateLimited: first.rateLimited, maskedEndpoint: first.maskedEndpoint };
  }

  const totalCount = Number(first.totalCount || first.items.length);
  const totalPages = Math.min(Math.ceil(totalCount / PAGE_SIZE), MAX_PAGES);
  const rows = new Map();
  const foundPages = new Set();
  collectWatched(rows, foundPages, 1, first.items);

  for (let startPage = 2; startPage <= totalPages; startPage += CONCURRENCY) {
    const batch = [];
    for (let p = startPage; p < startPage + CONCURRENCY && p <= totalPages; p += 1) {
      batch.push(p);
    }
    const results = await fetchPageBatch(keyParam, batch);
    if (!results) return { ...BUDGET_EXHAUSTED };
    const failed = results.find((r) => !r.ok);
    if (failed) {
      return { ok: false, error: failed.error, rateLimited: failed.rateLimited, maskedEndpoint: failed.maskedEndpoint };
    }
    for (const r of results) collectWatched(rows, foundPages, r.page, r.items);
  }

  return {
    ok: true,
    rows,
    pages: foundPages,
    totalPages,
    totalCount,
    maskedEndpoint: first.maskedEndpoint,
  };
}

// 기억해 둔 페이지(앞뒤 1페이지 포함)만 다시 조회한다 (보통 1~4호출)
async function runPartialRefresh(keyParam, radius = NARROW_RADIUS) {
  const pageSet = new Set();
  for (const p of watchState.pages) {
    for (let q = p - radius; q <= p + radius; q += 1) {
      if (q >= 1 && q <= watchState.totalPages) pageSet.add(q);
    }
  }
  const pages = Array.from(pageSet).sort((a, b) => a - b);

  const results = await fetchPageBatch(keyParam, pages);
  if (!results) return { ...BUDGET_EXHAUSTED };
  const failed = results.find((r) => !r.ok);
  if (failed) {
    return { ok: false, error: failed.error, rateLimited: failed.rateLimited, maskedEndpoint: failed.maskedEndpoint };
  }

  const rows = new Map();
  const foundPages = new Set();
  for (const r of results) collectWatched(rows, foundPages, r.page, r.items);

  return {
    ok: true,
    rows,
    pages: foundPages,
    totalCount: Number(results[0]?.totalCount || watchState.totalCount),
    maskedEndpoint: results[0]?.maskedEndpoint || watchState.maskedEndpoint,
  };
}

// 운항 시간표에 오늘 있는 편(청주·부산) 가운데 아직 못 찾은 편. 시간표를 못 쓰면 null
// 예정 시각이 지난 편은 더 찾지 않는다 (못 찾는 편 때문에 하루 종일 재탐색하는 것 방지)
function scheduledPassed(searchDate, time, now) {
  const m = /^(\d{4})(\d{2})(\d{2})$/.exec(searchDate);
  if (!m || !/^\d{4}$/.test(time)) return true;
  const epoch = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(time.slice(0, 2)), Number(time.slice(2))) - 9 * 3600 * 1000;
  return now > epoch;
}

function findMissingExpected(expected, searchDate, now) {
  if (!expected) return null;
  const missing = [];
  for (const e of expected) {
    if (scheduledPassed(searchDate, e.time, now)) continue;
    const found = Array.from(watchState.rows.values()).some(
      (row) =>
        rowFlightDate(row) === searchDate &&
        String(row.AIRPORT || "").trim().toUpperCase() === e.origin &&
        normalizeTime4(row.STD, "") === e.time
    );
    if (!found) missing.push(e);
  }
  return missing;
}

async function canFullScan(now) {
  if ((await budget.getField("fullscans")) >= MAX_FULL_SCANS_PER_DAY) return false;
  if (watchState.lastFullScanAt && now - watchState.lastFullScanAt < MIN_FULL_SCAN_GAP_MS) {
    return false;
  }
  return (await budget.remaining()) >= (watchState.totalPages || 50);
}

// 이전에 보이던 오늘 편이 사라졌거나 하나도 없으면 목록이 밀린 것으로 보고 재탐색한다
function needsRescan(result, searchDate) {
  if (result.rows.size === 0) return true;
  for (const row of watchState.rows.values()) {
    if (rowFlightDate(row) === searchDate && !result.rows.has(rowKey(row))) return true;
  }
  return false;
}

async function refreshWatched(keyParam, searchDate) {
  const now = Date.now();
  let result = null;
  let mode = "partial";

  // 오늘 이미 429/한도 초과를 받았다면 공공 API를 호출하지 않고 저장된 값만 쓴다
  if (await budget.isBlocked()) {
    watchState.limited = true;
    watchState.expiresAt = now + LIMITED_RECHECK_MS;
    return { ok: false, error: "daily quota reached", rateLimited: true, mode: "blocked" };
  }

  // 운항 시간표에 있는 오늘 편(청주·부산)을 다 찾았는지 본다. 시간표를 못 쓰면 null (기존 방식)
  const expected = await getExpectedToday(["CJJ", "PUS"], { allowFetch: false });

  // 하루 첫 조회: 어제 기억한 페이지는 믿지 않고 전체를 한 번 훑어 오늘 편의 위치를 새로 학습한다
  const needDailyScan = watchState.lastFullScanAt < currentPollWindowStartMs(now) && (await canFullScan(now));

  if (watchState.pages.size > 0 && !needDailyScan) {
    result = await runPartialRefresh(keyParam, NARROW_RADIUS);

    // 편이 안 보이면 목록이 밀린 것이므로, 전체 탐색 전에 범위를 넓혀 먼저 찾아본다
    if (result.ok && needsRescan(result, searchDate) && (await budget.incrField("wide", MAX_WIDE_REFRESH_PER_DAY))) {
      const wide = await runPartialRefresh(keyParam, WIDE_RADIUS);
      if (wide.ok) result = wide;
    }

    if (result.ok && needsRescan(result, searchDate) && (await canFullScan(now))) {
      result = null;
    }

    // 처음부터 못 찾은 편은 '사라진 편'이 아니라 위 조건에 걸리지 않으므로 전체를 다시 훑어 찾는다.
    // 시간표를 쓸 수 있으면 시간표의 오늘 편을 다 찾을 때까지만 재탐색하고(하루 상한·최소 간격은 그대로),
    // 못 쓰면 기존처럼 일정 시간마다 재탐색한다.
    if (result && result.ok) {
      const missing = findMissingExpected(expected, searchDate, now);
      const periodicDue = missing === null ? now - watchState.lastFullScanAt >= PERIODIC_FULL_SCAN_MS : missing.length > 0;
      if (periodicDue && (await canFullScan(now))) result = null;
    }
  }

  if (!result) {
    if (!(await canFullScan(now))) {
      watchState.expiresAt = now + FAIL_RETRY_MS;
      watchState.limited = true;
      return { ok: false, error: "full scan not allowed (limit or budget)", rateLimited: true, mode: "blocked" };
    }
    mode = "full";
    result = await runFullScan(keyParam);
  }

  if (!result.ok) {
    watchState.expiresAt = now + (result.rateLimited ? LIMITED_RECHECK_MS : FAIL_RETRY_MS);
    watchState.limited = Boolean(result.rateLimited) || watchState.limited;
    return {
      ok: false,
      error: result.error,
      rateLimited: Boolean(result.rateLimited),
      maskedEndpoint: result.maskedEndpoint,
      mode: "failed",
    };
  }

  if (mode === "full") {
    // 전체 탐색 결과로 교체하되, 이미 알고 있던 오늘 편(출발한 편 포함)이 이번 목록에서 안 보여도 지우지 않는다
    const kept = new Map();
    for (const [key, row] of watchState.rows) {
      if (rowFlightDate(row) === searchDate && !result.rows.has(key)) kept.set(key, row);
    }
    for (const [key, row] of result.rows) kept.set(key, row);
    result.rows = kept;
    watchState.rows = result.rows;
    watchState.pages = result.pages;
    watchState.totalPages = result.totalPages;
    watchState.lastFullScanAt = now;
  } else {
    // 다시 본 행은 갱신하고, 이번에 안 보인 행은 이전 값을 유지한다
    const merged = new Map(watchState.rows);
    for (const [key, row] of result.rows) merged.set(key, row);
    watchState.rows = merged;
    if (result.pages.size > 0) watchState.pages = result.pages;
  }
  watchState.totalCount = result.totalCount;
  watchState.maskedEndpoint = result.maskedEndpoint;
  watchState.expiresAt = now + REFRESH_TTL_MS;
  watchState.limited = false;
  return { ok: true, mode };
}

async function snapshotWatched(mode, { withUsage = false } = {}) {
  return {
    ok: true,
    mode,
    cached: mode === "cache",
    limited: watchState.limited,
    items: Array.from(watchState.rows.values()),
    totalCount: watchState.totalCount,
    maskedEndpoint: watchState.maskedEndpoint,
    trackedPages: Array.from(watchState.pages).sort((a, b) => a - b),
    ...(withUsage
      ? {
          callsToday: await budget.used(),
          callCap: budget.cap,
          fullScansToday: await budget.getField("fullscans"),
          wideRefreshesToday: await budget.getField("wide"),
        }
      : {}),
  };
}

// 우리 편 행을 반환한다. 조회 허용 시간 밖이면 공공 API를 호출하지 않고 저장된 값만 돌려준다.
// 인스턴스가 여러 개여도 Redis 잠금으로 한 곳만 갱신하고, 나머지는 공유된 값을 읽는다.
async function loadWatchedKacItems(keyParam, searchDate, { allowFetch, debug = false }) {
  await loadSharedState();

  if (!allowFetch) return snapshotWatched("outside", { withUsage: debug });
  if (watchState.expiresAt > Date.now()) return snapshotWatched("cache", { withUsage: debug });
  if (watchInflight) return watchInflight;

  watchInflight = (async () => {
    const locked = await lockAcquire(LOCK_KEY, 45);
    if (!locked) {
      // 다른 인스턴스가 갱신 중이면 공유된 값을 그대로 돌려준다
      return snapshotWatched("cache", { withUsage: debug });
    }
    try {
      await loadSharedState(); // 잠금을 잡는 사이 다른 인스턴스가 갱신했을 수 있다
      if (watchState.expiresAt > Date.now()) return snapshotWatched("cache", { withUsage: debug });

      const refreshed = await refreshWatched(keyParam, searchDate);
      await saveSharedState();
      if (!refreshed.ok && watchState.rows.size === 0) {
        return {
          ok: false,
          error: refreshed.error,
          rateLimited: Boolean(refreshed.rateLimited),
          maskedEndpoint: refreshed.maskedEndpoint || watchState.maskedEndpoint,
        };
      }
      // 실패해도 이전 값이 있으면 그대로 보여준다
      return snapshotWatched(refreshed.ok ? refreshed.mode : "stale", { withUsage: debug });
    } finally {
      await lockRelease(LOCK_KEY);
    }
  })().finally(() => {
    watchInflight = null;
  });

  return watchInflight;
}

export default async function handler(req, res) {
  // 공공 API는 서버에서 5분 간격으로만 갱신하고, 응답은 CDN에서 30초 공유
  res.setHeader("Cache-Control", "public, s-maxage=30, stale-while-revalidate=30");

  try {
    const query = req.query || {};
    const keyParam = buildServiceKeyParam(process.env.KAC_API_KEY);
    if (!keyParam) {
      return res.status(500).json({ error: "Missing KAC_API_KEY", flights: [] });
    }

    const searchDate = getEffectiveKacDate(query.date);
    const allowedOrigins = parseAirportSet(query.airport || query.schAirCode, ["CJJ", "PUS"]);
    const targetDest = String(query.dest || query.arrAirport || "CRK")
      .trim()
      .toUpperCase();
    const desiredIo = String(query.ioFilter || "O").trim().toUpperCase();
    const stTime = normalizeTime4(query.schStTime, "2000");
    const edTime = normalizeTime4(query.schEdTime, "2359");
    const watchFlights = new Set(
      String(query.flights || "")
        .split(",")
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean)
    );

    const inWindow = isInPollWindow(getKstClock().minutes);
    if (inWindow) {
      // 운항 시간표는 하루 한 번만 받아 저장한다 (이미 있으면 저장값만 읽고 공공 API는 호출하지 않는다)
      try {
        await getScheduleCalendar({ allowFetch: true });
      } catch {
        // 시간표를 못 받아도 기존 방식으로 계속 동작한다
      }
    }
    const loaded = await loadWatchedKacItems(keyParam, searchDate, {
      allowFetch: inWindow && isProduction(), // 프리뷰는 공유 상태를 읽기만 한다
      debug: query.debug === "1",
    });
    if (!loaded.ok) {
      return res.status(502).json({
        error: loaded.error || "KAC detail fetch failed",
        rateLimited: Boolean(loaded.rateLimited),
        searchDate,
        origins: Array.from(allowedOrigins),
        dest: targetDest,
        timeWindow: { from: stTime, to: edTime },
        totalCount: 0,
        flights: [],
        ...(query.debug === "1" ? { maskedEndpoint: loaded.maskedEndpoint } : {}),
      });
    }

    const allRawItems = loaded.items;
    const reportedTotal = loaded.totalCount;

    const filtered = allRawItems.filter((row) => {
      const fln = String(row.AIR_FLN || "").trim().toUpperCase();
      const origin = String(row.AIRPORT || "").trim().toUpperCase();
      const city = String(row.CITY || "").trim().toUpperCase();
      const io = String(row.IO || "").trim().toUpperCase();
      const flightDate = String(row.FLIGHT_DATE || "").replace(/\D/g, "").trim();
      const std = normalizeTime4(row.STD, "");

      if (flightDate && flightDate !== searchDate) return false;
      if (allowedOrigins.size > 0 && !allowedOrigins.has(origin)) return false;
      if (targetDest && city !== targetDest) return false;
      if (desiredIo && desiredIo !== "ALL" && io !== desiredIo) return false;
      if (std && (std < stTime || std > edTime)) return false;
      if (watchFlights.size > 0 && !watchFlights.has(fln)) return false;

      return true;
    });

    const groupMap = new Map();

    for (const row of filtered) {
      const ufid = String(row.UFID || "").trim();
      const fln = String(row.AIR_FLN || "").trim().toUpperCase();
      const origin = String(row.AIRPORT || "").trim().toUpperCase();
      const city = String(row.CITY || "").trim().toUpperCase();
      const std = normalizeTime4(row.STD, "");
      const etd = normalizeTime4(row.ETD, "");
      const io = String(row.IO || "O").trim().toUpperCase();
      const flightDate = String(row.FLIGHT_DATE || searchDate).replace(/\D/g, "").trim();
      const airlineKor = String(row.AIRLINE_KOREAN || "").trim();
      const airlineEng = String(row.AIRLINE_ENGLISH || "").trim();
      const remarkKor = String(row.RMK_KOR || "").trim();
      const remarkEng = String(row.RMK_ENG || "").trim().toUpperCase();
      const gate = String(row.GATE || "").trim();

      // 같은 날짜·출발지·도착지·예정시각·출도착구분 기준으로 공동운항 묶음(예: LJ641 + KE5765)
      const groupKey = `${flightDate}_${origin}_${city}_${std}_${io}`;
      // 변경시간(ETD)만 있는 지연편은 이륙이 아니므로 비고(출발/이륙/DEPARTED)로만 판정
      const isDeparted =
        remarkKor.includes("출발") ||
        remarkKor.includes("이륙") ||
        remarkEng.includes("DEPARTED");

      if (!groupMap.has(groupKey)) {
        groupMap.set(groupKey, {
          ufid,
          flightNumber: fln,
          flightNumbers: [],
          airlines: [],
          flightDate,
          airline: airlineKor,
          airlineEng,
          origin,
          boardingKor: String(row.BOARDING_KOR || "").trim(),
          boardingEng: String(row.BOARDING_ENG || "").trim(),
          city,
          arrivedKor: String(row.ARRIVED_KOR || "").trim(),
          arrivedEng: String(row.ARRIVED_ENG || "").trim(),
          io,
          line: String(row.LINE || "").trim(),
          lineCode: String(row.LINE_CODE || "").trim(),
          gate,
          scheduledTime: std,
          estimatedTime: etd,
          actualTakeoffTime: isDeparted ? etd || std : "",
          isDeparted,
          remark: remarkKor,
          remarkEng,
        });
      }

      const entry = groupMap.get(groupKey);

      if (fln && !entry.flightNumbers.includes(fln)) {
        entry.flightNumbers.push(fln);
      }

      const airlineObj = {
        code: fln.slice(0, 2),
        name: airlineKor || airlineEng,
        nameEng: airlineEng || airlineKor,
        flightNumber: fln,
        isMaster: entry.airlines.length === 0,
      };

      if (airlineObj.name && !entry.airlines.some((a) => a.flightNumber === fln)) {
        entry.airlines.push(airlineObj);
      }

      if (!entry.actualTakeoffTime && isDeparted) {
        entry.actualTakeoffTime = etd || std;
      }
      if (!entry.estimatedTime && etd) entry.estimatedTime = etd;
      if (!entry.remark && remarkKor) entry.remark = remarkKor;
      if (!entry.remarkEng && remarkEng) entry.remarkEng = remarkEng;
      if (isDeparted) entry.isDeparted = true;
    }

    const flights = Array.from(groupMap.values()).sort((a, b) =>
      a.scheduledTime.localeCompare(b.scheduledTime)
    );

    return res.status(200).json({
      searchDate,
      origins: Array.from(allowedOrigins),
      dest: targetDest,
      timeWindow: { from: stTime, to: edTime },
      totalCount: flights.length,
      outsideWindow: !inWindow,
      // 한도/429로 최신 값을 못 받아 저장된 값을 보여주는 경우 화면에서 안내 문구를 띄운다
      limited: Boolean(loaded.limited) || loaded.mode === "stale",
      flights,
      ...(query.debug === "1"
        ? {
            maskedEndpoint: loaded.maskedEndpoint,
            mode: loaded.mode,
            callsToday: loaded.callsToday,
            callCap: loaded.callCap,
            fullScansToday: loaded.fullScansToday,
            wideRefreshesToday: loaded.wideRefreshesToday,
            trackedPages: loaded.trackedPages,
            upstreamTotalCount: reportedTotal,
            rawFetched: allRawItems.length,
            filteredBeforeGroup: filtered.length,
            scheduleExpected: await getExpectedToday(["CJJ", "PUS"], { allowFetch: false }),
            scheduleMissing: findMissingExpected(
              await getExpectedToday(["CJJ", "PUS"], { allowFetch: false }),
              searchDate,
              Date.now()
            ),
          }
        : {}),
    });
  } catch (err) {
    return res.status(500).json({
      error: err && err.message ? err.message : String(err),
      flights: [],
    });
  }
}
