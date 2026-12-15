// 인천공항 출발편 조회 (공공데이터포털 하루 호출 한도 500건)
// - 조회 대상은 클락(CRK) 행으로 고정하고, 날짜 외의 쿼리는 무시한다 (임의 쿼리로 캐시를 우회해 한도를 소진하는 것 방지)
// - 서버에서 3분 간격으로만 갱신하고, 하루 호출 예산을 넘기면 저장된 값만 돌려준다
// - 호출 예산·캐시·429 중단 표시는 Redis로 모든 인스턴스(운영/프리뷰)가 공유한다 (api/_redis.js)
// - 조회 허용 시간(KST 19:30 ~ 익일 02:30) 밖에서는 공공 API를 호출하지 않는다

import { cacheGet, cacheSet, createBudget, isProduction, lockAcquire, lockRelease } from "./_redis.js";

const BASE_URL = "https://apis.data.go.kr/B551177/StatusOfPassengerFlightsDeOdp";
const WATCH_DEST = "CRK";
const REFRESH_TTL_MS = 3 * 60 * 1000;
const FAIL_RETRY_MS = 30 * 1000;
const LIMITED_RECHECK_MS = 5 * 60 * 1000; // 한도에 막힌 동안 상태를 다시 확인하는 간격 (공공 API는 호출하지 않음)
const CACHE_TTL_SEC = 2 * 24 * 3600;

// 하루 호출 한도 500건. 운영은 200건, 프리뷰는 합계가 50건에 닿으면 멈춘다. 429를 받으면 그날은 호출을 중단한다.
const budget = createBudget("icn", { prodCap: 200, previewCap: 50 });

const POLL_START_MIN = 19 * 60 + 30;
const POLL_END_MIN = 2 * 60 + 30;
const DAY_ROLLOVER_HOUR = 9; // 00:00~08:59 KST는 전날 기준

const cacheByDate = new Map(); // date -> { expiresAt, flights, limited }
const inflightByDate = new Map();

// Redis 공유 캐시 → 인스턴스 메모리 순으로 가져온다
async function loadCache(searchDate) {
  const shared = await cacheGet(`icn:cache:${searchDate}`);
  if (shared && Array.isArray(shared.flights)) {
    cacheByDate.set(searchDate, shared);
    return shared;
  }
  return cacheByDate.get(searchDate) || null;
}

async function storeCache(searchDate, entry) {
  cacheByDate.set(searchDate, entry);
  await cacheSet(`icn:cache:${searchDate}`, entry, CACHE_TTL_SEC);
}

function getKstParts(now = Date.now()) {
  const kst = new Date(now + 9 * 3600 * 1000);
  return {
    minutes: kst.getUTCHours() * 60 + kst.getUTCMinutes(),
    hour: kst.getUTCHours(),
    dayKey: kst.toISOString().slice(0, 10),
    kst,
  };
}

function isInPollWindow(minutes) {
  return minutes >= POLL_START_MIN || minutes < POLL_END_MIN;
}

function resolveSearchDate(requested, now = Date.now()) {
  const cleaned = String(requested || "").replace(/\D/g, "");
  if (/^\d{8}$/.test(cleaned)) return cleaned;

  const { kst, hour } = getKstParts(now);
  const d = new Date(kst.getTime());
  if (hour < DAY_ROLLOVER_HOUR) d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10).replace(/-/g, "");
}

function normalizeServiceKey(serviceKey) {
  try {
    return decodeURIComponent(serviceKey);
  } catch {
    return serviceKey;
  }
}

function parseItems(raw) {
  const rawItems = raw?.response?.body?.items;
  return Array.isArray(rawItems)
    ? rawItems
    : Array.isArray(rawItems?.item)
      ? rawItems.item
      : rawItems?.item
        ? [rawItems.item]
        : [];
}

function toFlights(list) {
  return list
    .filter((it) => String(it.airportCode || "").toUpperCase() === WATCH_DEST)
    .map((it) => {
      const scheduledTime = String(it.scheduleDateTime || "").slice(-4);
      const estimatedTime = String(it.estimatedDateTime || "").slice(-4);
      const remark = String(it.remark || "").trim();
      const actualTakeoffTime = remark === "출발" ? estimatedTime || scheduledTime : "";

      return {
        flightNumber: String(it.flightId || "").trim().toUpperCase(),
        scheduledTime,
        estimatedTime,
        actualTakeoffTime,
        remark,
        // 공동운항 구분 확인용 (화면은 쓰지 않는다)
        codeshare: String(it.codeshare || "").trim(),
        masterflightid: String(it.masterflightid || "").trim().toUpperCase(),
      };
    });
}

async function fetchIcnFlights(serviceKey, searchDate) {
  const params = new URLSearchParams({
    type: "json",
    from_time: "0000",
    to_time: "2400",
    airport_code: WATCH_DEST,
    // S: 예정시간 기준 조회 (기본값 E는 변경시간 기준이라 자정을 넘겨 지연된 편이 누락될 수 있음)
    inqtimechcd: "S",
    numOfRows: "100",
    pageNo: "1",
    searchday: searchDate,
  });
  const key = encodeURIComponent(normalizeServiceKey(serviceKey));

  const candidates = [
    `${BASE_URL}/getPassengerDeparturesDeOdp?serviceKey=${key}&${params.toString()}`,
    `${BASE_URL}?serviceKey=${key}&${params.toString()}`,
  ];

  for (const endpoint of candidates) {
    if (!(await budget.reserve(1))) {
      return { ok: false, error: "daily call budget reached", rateLimited: true };
    }

    try {
      const upstream = await fetch(endpoint);
      if (upstream.status === 429) {
        await budget.block();
        return { ok: false, error: "ICN rate limited (HTTP 429)", rateLimited: true };
      }
      if (!upstream.ok) continue;
      const parsed = JSON.parse(await upstream.text());
      // 22: 서비스 요청 제한 횟수 초과 (하루 호출 한도)
      if (String(parsed?.OpenAPI_ServiceResponse?.cmmMsgHeader?.returnReasonCode || "") === "22") {
        await budget.block();
        return { ok: false, error: "ICN daily quota exceeded", rateLimited: true };
      }
      if (parsed?.response?.body) {
        return { ok: true, flights: toFlights(parseItems(parsed)) };
      }
    } catch {
      // JSON이 아니거나 네트워크 오류면 다음 후보 시도
    }
  }
  return { ok: false, error: "ICN upstream error or non-JSON response" };
}

async function refreshDate(serviceKey, searchDate) {
  const now = Date.now();
  const prev = cacheByDate.get(searchDate);

  // 오늘 이미 429/한도 초과를 받았다면 공공 API를 호출하지 않고 저장된 값만 쓴다
  let result;
  if (await budget.isBlocked()) {
    result = { ok: false, error: "daily quota reached", rateLimited: true };
  } else {
    result = await fetchIcnFlights(serviceKey, searchDate);
  }

  if (result.ok) {
    await storeCache(searchDate, { expiresAt: now + REFRESH_TTL_MS, flights: result.flights, limited: false });
    return { ok: true, flights: result.flights };
  }

  // 실패하면 잠시 쉬고, 이전 값이 있으면 그대로 보여준다
  const retryMs = result.rateLimited ? LIMITED_RECHECK_MS : FAIL_RETRY_MS;
  const keep = prev?.flights?.length ? prev.flights : (await loadCache(searchDate))?.flights || [];
  await storeCache(searchDate, {
    expiresAt: now + retryMs,
    flights: keep,
    limited: Boolean(result.rateLimited),
  });
  if (keep.length) return { ok: true, flights: keep, stale: true, limited: Boolean(result.rateLimited) };
  return { ok: false, error: result.error, rateLimited: Boolean(result.rateLimited) };
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "public, s-maxage=30, stale-while-revalidate=30");

  try {
    const serviceKey = process.env.ICN_API_KEY;
    if (!serviceKey) {
      return res.status(500).json({ error: "Missing ICN_API_KEY", flights: [] });
    }

    const now = Date.now();
    const clock = getKstParts(now);

    const searchDate = resolveSearchDate(req.query?.date, now);
    const cached = await loadCache(searchDate);

    // 조회 허용 시간 밖이면 공공 API를 호출하지 않는다
    if (!isInPollWindow(clock.minutes)) {
      return res.status(200).json({ flights: cached?.flights || [], outsideWindow: true });
    }

    // 프리뷰(비운영) 배포는 공공 API를 호출하지 않고, 공유 캐시를 읽기만 한다 (운영 캐시를 덮어쓰지 않음)
    if (!isProduction()) {
      return res.status(200).json({
        flights: cached?.flights || [],
        readOnly: true,
        ...(cached?.limited ? { limited: true } : {}),
      });
    }

    if (cached && cached.expiresAt > now) {
      return res.status(200).json({
        flights: cached.flights,
        cached: true,
        ...(cached.limited ? { limited: true } : {}),
      });
    }

    let pending = inflightByDate.get(searchDate);
    if (!pending) {
      pending = (async () => {
        // 인스턴스가 여러 개여도 한 곳만 갱신하고, 나머지는 공유된 값을 돌려준다
        const locked = await lockAcquire(`icn:refresh:${searchDate}`, 30);
        if (!locked) {
          const shared = await loadCache(searchDate);
          return { ok: true, flights: shared?.flights || [], ...(shared?.limited ? { limited: true } : {}) };
        }
        try {
          const again = await loadCache(searchDate); // 잠금을 잡는 사이 다른 인스턴스가 갱신했을 수 있다
          if (again && again.expiresAt > Date.now()) {
            return { ok: true, flights: again.flights, ...(again.limited ? { limited: true } : {}) };
          }
          return await refreshDate(serviceKey, searchDate);
        } finally {
          await lockRelease(`icn:refresh:${searchDate}`);
        }
      })().finally(() => {
        inflightByDate.delete(searchDate);
      });
      inflightByDate.set(searchDate, pending);
    }

    const result = await pending;
    if (!result.ok) {
      return res.status(502).json({ error: result.error, rateLimited: Boolean(result.rateLimited), flights: [] });
    }
    return res.status(200).json({
      flights: result.flights,
      ...(result.stale ? { stale: true } : {}),
      ...(result.limited ? { limited: true } : {}),
    });
  } catch (err) {
    return res.status(500).json({ error: err.message, flights: [] });
  }
}
