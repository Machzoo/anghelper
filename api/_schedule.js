// 클락행 운항 시간표(스케줄) 조회와 달력 계산
// - 한국공항공사(청주·부산 → 클락)와 인천공항공사(인천 → 클락)의 운항 스케줄 API를 하루 한 번만 조회해 Redis에 저장한다
// - 날짜 범위 + 요일 표시로 앞뒤 2주(총 5주, 일~토)의 운항일을 계산한다
// - 하나라도 실패·누락되거나 오늘 편이 0건이면 달력을 내지 않는다 (화면은 달력을 숨기고 기존 방식으로만 동작)
// - 파일 이름이 _로 시작하므로 Vercel API 경로로 노출되지 않는다

import { cacheGet, cacheSet, createBudget, lockAcquire, lockRelease } from "./_redis.js";
import {
  AIRLINE_NAMES,
  AIRLINE_ORDER,
  CODESHARE_HIDE_AIRLINES,
  ICN_SCHEDULE_DAILY_CAP,
  KAC_SCHEDULE_DAILY_CAP,
  MAX_PAGES_PER_ROUTE,
  MAX_TRIES_PER_DAY,
  ORIGIN_NAMES,
  ORIGIN_ORDER,
  PAGE_SIZE,
  RETRY_GAP_MS,
  SCHEDULE_RULES,
} from "./_schedule-config.js";

const DEST = "CRK";
const DAY_MS = 24 * 3600 * 1000;
const WEEKS_BEFORE = 2;
const WEEKS_AFTER = 2;
const STATE_TTL_SEC = 3 * 24 * 3600;
const LOCK_KEY = "schedule:refresh";
const KAC_ORIGINS = ["CJJ", "PUS"];
const DAY_ROLLOVER_HOUR = 9; // 00:00~08:59 KST는 전날 기준 (다른 조회와 같은 기준일)

const kacBudget = createBudget("ksch", { prodCap: KAC_SCHEDULE_DAILY_CAP, previewCap: KAC_SCHEDULE_DAILY_CAP });
const icnBudget = createBudget("isch", { prodCap: ICN_SCHEDULE_DAILY_CAP, previewCap: ICN_SCHEDULE_DAILY_CAP });

// ─── 날짜 계산 ─────────────────────────────────────────────────────────

export function isoToDay(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ""));
  if (!m) return NaN;
  return Math.floor(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / DAY_MS);
}

export function dayToIso(day) {
  return new Date(day * DAY_MS).toISOString().slice(0, 10);
}

function compactToIso(compact) {
  const d = String(compact || "").replace(/\D/g, "");
  return /^\d{8}$/.test(d) ? `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}` : "";
}

// 기준일(KST, 09:00 이전은 전날)
export function effectiveDateIso(now = Date.now()) {
  const kst = new Date(now + 9 * 3600 * 1000);
  const base = Date.UTC(kst.getUTCFullYear(), kst.getUTCMonth(), kst.getUTCDate());
  const day = Math.floor(base / DAY_MS) - (kst.getUTCHours() < DAY_ROLLOVER_HOUR ? 1 : 0);
  return dayToIso(day);
}

// 기준일이 속한 주(일요일 시작)에서 앞뒤 2주를 더한 35일
export function buildWindow(todayIso) {
  const today = isoToDay(todayIso);
  const dow = new Date(today * DAY_MS).getUTCDay(); // 0 = 일요일
  const weekStart = today - dow;
  const first = weekStart - WEEKS_BEFORE * 7;
  const total = (WEEKS_BEFORE + 1 + WEEKS_AFTER) * 7;
  const days = [];
  for (let i = 0; i < total; i += 1) days.push(first + i);
  return { today, weekStart, first, last: first + total - 1, days };
}

// ─── 편명·시각 정리 ─────────────────────────────────────────────────────

export function normalizeFlight(value) {
  const s = String(value || "").trim().toUpperCase().replace(/\s+/g, "");
  const m = /^([A-Z0-9]{2})0*(\d+)$/.exec(s);
  return m ? `${m[1]}${m[2]}` : s;
}

function airlineCodeOf(flight) {
  return String(flight || "").slice(0, 2);
}

function time4(value) {
  const digits = String(value ?? "").replace(/\D/g, "");
  return digits ? digits.slice(-4).padStart(4, "0") : "";
}

const FLAG_KEYS_KAC = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d) => `international${d}`);
const FLAG_KEYS_ICN = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

function flagOn(v) {
  return String(v ?? "").trim().toUpperCase() === "Y";
}

// ─── 응답 → 공통 행 ─────────────────────────────────────────────────────
// 공통 행: { origin, flight, airlineCode, airlineName, time, start, end, dow[7] } (start/end는 일 번호)

export function parseKacRows(items, origin) {
  const rows = [];
  for (const it of items) {
    if (String(it.airportCode || "").toUpperCase() !== origin) continue;
    if (String(it.cityCode || "").toUpperCase() !== DEST) continue;
    const io = String(it.internationalIoType || "").toUpperCase();
    if (io && io !== "OUT") continue;
    const flight = normalizeFlight(it.internationalNum);
    const start = isoToDay(it.internationalStdate);
    const end = isoToDay(it.internationalEddate);
    const time = time4(it.internationalTime);
    if (!flight || !time || Number.isNaN(start) || Number.isNaN(end)) continue;
    rows.push({
      origin,
      flight,
      airlineCode: airlineCodeOf(flight),
      airlineName: String(it.airlineKorean || "").trim(),
      time,
      start,
      end,
      dow: FLAG_KEYS_KAC.map((k) => flagOn(it[k])),
    });
  }
  return rows;
}

export function parseIcnRows(items) {
  const rows = [];
  for (const it of items) {
    if (String(it.airportcode || "").toUpperCase() !== DEST) continue;
    const flight = normalizeFlight(it.flightid);
    const start = isoToDay(compactToIso(it.firstdate));
    const end = isoToDay(compactToIso(it.lastdate));
    const time = time4(it.st);
    if (!flight || !time || Number.isNaN(start) || Number.isNaN(end)) continue;
    rows.push({
      origin: "ICN",
      flight,
      airlineCode: airlineCodeOf(flight),
      airlineName: String(it.airline || "").trim(),
      time,
      start,
      end,
      dow: FLAG_KEYS_ICN.map((k) => flagOn(it[k])),
    });
  }
  return rows;
}

// ─── 달력 계산 ──────────────────────────────────────────────────────────

function dowKey(row) {
  return row.dow.map((v) => (v ? "1" : "0")).join("");
}

// 같은 출발지·시각·기간·요일에 다른 항공사 편이 겹치면 공동운항으로 보고 설정된 항공사(대한항공) 쪽을 숨긴다
function dropCodeshares(rows) {
  const hide = new Set(CODESHARE_HIDE_AIRLINES);
  return rows.filter((row) => {
    if (!hide.has(row.airlineCode)) return true;
    return !rows.some(
      (other) =>
        other !== row &&
        !hide.has(other.airlineCode) &&
        other.origin === row.origin &&
        other.time === row.time &&
        other.start === row.start &&
        other.end === row.end &&
        dowKey(other) === dowKey(row)
    );
  });
}

function applyRules(rows, rules) {
  const out = rows.map((r) => ({ ...r }));
  for (const rule of rules) {
    if (rule.type !== "fillDailyThrough") continue;
    const flight = normalizeFlight(rule.flight);
    const through = isoToDay(rule.through);
    const matched = out.filter((r) => r.origin === rule.origin && r.flight === flight && r.time === rule.time);
    // through 이전에 시작하는 행이 있으면 그 시작일부터 through까지 매일 운항으로 채운다.
    // 기존 행은 건드리지 않으므로 through 이후는 API 값 그대로 나온다.
    let minStart = Infinity;
    for (const r of matched) {
      if (r.start <= through) minStart = Math.min(minStart, r.start);
    }
    if (minStart !== Infinity && matched.length > 0) {
      out.push({ ...matched[0], start: minStart, end: through, dow: [true, true, true, true, true, true, true] });
    }
  }
  return out;
}

function sortRows(a, b) {
  const oa = ORIGIN_ORDER.indexOf(a.origin);
  const ob = ORIGIN_ORDER.indexOf(b.origin);
  if (oa !== ob) return (oa < 0 ? 99 : oa) - (ob < 0 ? 99 : ob);
  const la = AIRLINE_ORDER.indexOf(a.airlineCode);
  const lb = AIRLINE_ORDER.indexOf(b.airlineCode);
  if (la !== lb) return (la < 0 ? 99 : la) - (lb < 0 ? 99 : lb);
  if (a.airlineCode !== b.airlineCode) return a.airlineCode.localeCompare(b.airlineCode);
  return a.time.localeCompare(b.time);
}

// rawRows: 세 경로를 합친 공통 행. 반환: 달력 데이터 (보여줄 행이 없으면 rows가 빈 배열)
export function buildCalendar(rawRows, todayIso, rules = SCHEDULE_RULES) {
  const win = buildWindow(todayIso);
  const relevant = rawRows.filter((r) => r.end >= win.first && r.start <= win.last);
  const adjusted = applyRules(dropCodeshares(relevant), rules);

  // 같은 출발지·항공사·시각은 한 행으로 합친다 (예: 제주 7C2107과 7C2187의 20:45)
  const merged = new Map();
  for (const r of adjusted) {
    const key = `${r.origin}|${r.airlineCode}|${r.time}`;
    let entry = merged.get(key);
    if (!entry) {
      entry = {
        origin: r.origin,
        airlineCode: r.airlineCode,
        airline: AIRLINE_NAMES[r.airlineCode] || r.airlineName || r.airlineCode,
        time: r.time,
        cells: new Array(win.days.length).fill(false),
        cellFlights: win.days.map(() => new Set()),
        flights: new Set(),
      };
      merged.set(key, entry);
    }
    win.days.forEach((day, i) => {
      if (day < r.start || day > r.end) return;
      const dow = new Date(day * DAY_MS).getUTCDay();
      if (r.dow[dow]) {
        entry.cells[i] = true;
        entry.cellFlights[i].add(r.flight);
        entry.flights.add(r.flight);
      }
    });
  }

  // 5주 동안 한 번도 안 뜨는 행만 숨긴다 (주를 넘길 때 표가 흔들리지 않게)
  const rows = Array.from(merged.values())
    .filter((e) => e.cells.some(Boolean))
    .sort(sortRows)
    .map((e) => ({
      origin: e.origin,
      originName: ORIGIN_NAMES[e.origin] || e.origin,
      airlineCode: e.airlineCode,
      airline: e.airline,
      time: e.time,
      cells: e.cells.map((v) => (v ? "1" : "0")).join(""),
      flights: Array.from(e.flights).sort(),
      // 칸별 편명 (마우스를 올렸을 때만 보여준다). 운항하지 않는 칸은 빈 문자열
      cellFlights: e.cellFlights.map((set) => Array.from(set).sort().join(", ")),
    }));

  const todayIdx = win.days.indexOf(win.today);
  const todayCount = todayIdx >= 0 ? rows.filter((r) => r.cells[todayIdx] === "1").length : 0;

  return {
    today: dayToIso(win.today),
    weekStart: dayToIso(win.weekStart),
    days: win.days.map(dayToIso),
    todayIndex: todayIdx,
    todayCount,
    rows,
  };
}

// ─── 공공 API 조회 ──────────────────────────────────────────────────────

function normalizeKey(raw) {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return "";
  try {
    return encodeURIComponent(decodeURIComponent(trimmed));
  } catch {
    return encodeURIComponent(trimmed);
  }
}

function pickItems(raw) {
  const rawItems = raw?.response?.body?.items;
  if (Array.isArray(rawItems)) return rawItems;
  if (Array.isArray(rawItems?.item)) return rawItems.item;
  if (rawItems?.item) return [rawItems.item];
  return [];
}

async function fetchJsonPage(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 9000);
  try {
    const res = await fetch(url, { signal: controller.signal });
    const text = await res.text();
    if (!res.ok) {
      return { ok: false, error: `HTTP ${res.status}`, rateLimited: res.status === 429 };
    }
    let raw;
    try {
      raw = JSON.parse(text);
    } catch {
      return { ok: false, error: "non-JSON response" };
    }
    const gw = raw?.OpenAPI_ServiceResponse?.cmmMsgHeader;
    if (gw) {
      return {
        ok: false,
        error: gw.errMsg || "gateway error",
        rateLimited: String(gw.returnReasonCode || "") === "22",
      };
    }
    const code = raw?.response?.header?.resultCode;
    if (code && String(code) !== "00" && String(code) !== "0") {
      return { ok: false, error: raw?.response?.header?.resultMsg || `API error ${code}`, rateLimited: String(code) === "22" };
    }
    const body = raw?.response?.body || {};
    const items = pickItems(raw);
    return { ok: true, items, totalCount: Number(body.totalCount ?? items.length) };
  } catch (err) {
    return { ok: false, error: err && err.name === "AbortError" ? "timeout" : String(err?.message || err) };
  } finally {
    clearTimeout(timer);
  }
}

// 한 경로의 모든 페이지를 받는다. totalCount만큼 받을 때까지 이어서 요청하고, 한 번이라도 실패하거나 상한에 걸리면 실패로 본다
async function fetchAllPages(buildUrl, budget) {
  const all = [];
  let totalCount = Infinity;
  for (let page = 1; page <= MAX_PAGES_PER_ROUTE; page += 1) {
    if (!(await budget.reserve(1))) return { ok: false, error: "schedule call budget reached" };
    const r = await fetchJsonPage(buildUrl(page));
    if (!r.ok) {
      if (r.rateLimited) await budget.block();
      return { ok: false, error: r.error };
    }
    all.push(...r.items);
    totalCount = r.totalCount;
    if (all.length >= totalCount) return { ok: true, items: all, totalCount };
    if (r.items.length === 0) break; // 더 받을 게 없는데 totalCount에 못 미침 → 불완전
  }
  return { ok: false, error: "incomplete pages" };
}

async function fetchKacRoute(origin, key) {
  const base = "https://apis.data.go.kr/B551178/flight-schedule/int";
  const r = await fetchAllPages(
    (page) =>
      `${base}?serviceKey=${key}&pageNo=${page}&numOfRows=${PAGE_SIZE}&schDeptCityCode=${origin}&schArrvCityCode=${DEST}&type=json`,
    kacBudget
  );
  return r.ok ? { ok: true, rows: parseKacRows(r.items, origin) } : r;
}

async function fetchIcnRoute(key) {
  const base = "https://apis.data.go.kr/B551177/PaxFltSched/getPaxFltSchedDepartures";
  const r = await fetchAllPages(
    (page) => `${base}?serviceKey=${key}&numOfRows=${PAGE_SIZE}&pageNo=${page}&lang=K&airport=${DEST}&type=json`,
    icnBudget
  );
  return r.ok ? { ok: true, rows: parseIcnRows(r.items) } : r;
}

// ─── 하루 한 번 조회 + Redis 저장 ───────────────────────────────────────

// 저장하는 것은 API에서 받아 거른 클라크행 행(rows)이다. 달력은 요청 때마다 이 행으로 계산하므로 보정 규칙을 고치면 바로 반영된다.
// (v1은 완성된 달력을 저장하던 옛 형식이라 읽지 않는다)
const stateKey = (date) => `sched:v2:${date}`;

let memo = { date: "", at: 0, state: null };

async function readState(date) {
  const fresh = Date.now() - memo.at < 60 * 1000 && memo.date === date;
  if (fresh) return memo.state;
  const shared = await cacheGet(stateKey(date));
  memo = { date, at: Date.now(), state: shared };
  return shared;
}

async function writeState(date, state) {
  memo = { date, at: Date.now(), state };
  await cacheSet(stateKey(date), state, STATE_TTL_SEC);
}

async function refreshState(date, prev) {
  const kacKey = normalizeKey(process.env.KAC_API_KEY || process.env.KCA_API_KEY);
  const icnKey = normalizeKey(process.env.ICN_API_KEY);
  const tries = (prev?.tries || 0) + 1;
  const fail = (error) => ({ status: "fail", tries, lastTryAt: Date.now(), error });

  if (!kacKey || !icnKey) return fail("missing API key");
  if ((await kacBudget.isBlocked()) || (await icnBudget.isBlocked())) return fail("daily quota reached");

  const [cjj, pus, icn] = await Promise.all([
    fetchKacRoute("CJJ", kacKey),
    fetchKacRoute("PUS", kacKey),
    fetchIcnRoute(icnKey),
  ]);
  const failed = [cjj, pus, icn].find((r) => !r.ok);
  if (failed) return fail(failed.error || "fetch failed");

  const rows = [...cjj.rows, ...pus.rows, ...icn.rows];
  const calendar = buildCalendar(rows, date);
  if (calendar.todayCount === 0) return fail("no flights today in schedule");

  return { status: "ok", tries, fetchedAt: Date.now(), rows };
}

// 오늘의 달력 상태를 돌려준다. 필요하면 하루 한 번 새로 받아 Redis에 저장한다 (운영·프리뷰가 같은 저장값을 공유하므로 호출은 하루 3회 안팎).
export async function getScheduleCalendar({ allowFetch = true } = {}) {
  const date = effectiveDateIso();
  let state = await readState(date);

  const needsFetch =
    !state ||
    (state.status === "fail" &&
      state.tries < MAX_TRIES_PER_DAY &&
      Date.now() - (state.lastTryAt || 0) >= RETRY_GAP_MS);

  if (allowFetch && needsFetch) {
    const locked = await lockAcquire(LOCK_KEY, 60);
    if (locked) {
      try {
        const latest = await cacheGet(stateKey(date)); // 잠금을 잡는 사이 다른 인스턴스가 받았을 수 있다
        const stillNeeded =
          !latest ||
          (latest.status === "fail" &&
            latest.tries < MAX_TRIES_PER_DAY &&
            Date.now() - (latest.lastTryAt || 0) >= RETRY_GAP_MS);
        if (stillNeeded) {
          state = await refreshState(date, latest || state);
          await writeState(date, state);
        } else {
          state = latest;
          memo = { date, at: Date.now(), state };
        }
      } finally {
        await lockRelease(LOCK_KEY);
      }
    } else {
      state = (await cacheGet(stateKey(date))) || state;
    }
  }

  if (state && state.status === "ok" && Array.isArray(state.rows)) {
    return { ok: true, date, fetchedAt: state.fetchedAt, calendar: buildCalendar(state.rows, date) };
  }
  return { ok: false, date, error: state?.error || "no schedule data" };
}

// 오늘 운항 예정인 편 목록(추적 종료 조건용). 달력을 쓸 수 없으면 null
export async function getExpectedToday(origins, { allowFetch = false } = {}) {
  const result = await getScheduleCalendar({ allowFetch });
  if (!result.ok) return null;
  const cal = result.calendar;
  const idx = cal.todayIndex;
  if (idx < 0) return null;
  const want = new Set(origins);
  return cal.rows
    .filter((r) => want.has(r.origin) && r.cells[idx] === "1")
    .map((r) => ({ origin: r.origin, time: r.time, airlineCode: r.airlineCode, flights: r.flights }));
}
