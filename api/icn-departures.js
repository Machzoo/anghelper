// 인천공항 출발편 조회 (공공데이터포털 하루 호출 한도 500건)
// - 조회 대상은 클락(CRK) 행으로 고정하고, 날짜 외의 쿼리는 무시한다 (임의 쿼리로 캐시를 우회해 한도를 소진하는 것 방지)
// - 서버에서 3분 간격으로만 갱신하고, 하루 호출 예산을 넘기면 저장된 값만 돌려준다
// - 조회 허용 시간(KST 19:30 ~ 익일 02:30) 밖에서는 공공 API를 호출하지 않는다

const BASE_URL = "https://apis.data.go.kr/B551177/StatusOfPassengerFlightsDeOdp";
const WATCH_DEST = "CRK";
const REFRESH_TTL_MS = 3 * 60 * 1000;
const FAIL_RETRY_MS = 30 * 1000;
const RATE_LIMIT_BACKOFF_MS = 15 * 60 * 1000; // 429/한도 초과를 받으면 15분간 공공 API 호출 중단
const DAILY_CALL_BUDGET = 450; // 하루 한도 500건 중 여유분을 남기는 인스턴스별 상한

const POLL_START_MIN = 19 * 60 + 30;
const POLL_END_MIN = 2 * 60 + 30;
const DAY_ROLLOVER_HOUR = 6; // 00:00~05:59 KST는 전날 기준

const cacheByDate = new Map(); // date -> { expiresAt, flights }
const inflightByDate = new Map();
let usage = { dayKey: "", calls: 0 };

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
    if (usage.calls >= DAILY_CALL_BUDGET) {
      return { ok: false, error: "daily call budget reached" };
    }
    usage.calls += 1;

    try {
      const upstream = await fetch(endpoint);
      if (upstream.status === 429) {
        return { ok: false, error: "ICN rate limited (HTTP 429)", rateLimited: true };
      }
      if (!upstream.ok) continue;
      const parsed = JSON.parse(await upstream.text());
      // 22: 서비스 요청 제한 횟수 초과 (하루 호출 한도)
      if (String(parsed?.OpenAPI_ServiceResponse?.cmmMsgHeader?.returnReasonCode || "") === "22") {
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
  const result = await fetchIcnFlights(serviceKey, searchDate);
  const now = Date.now();
  const prev = cacheByDate.get(searchDate);

  if (result.ok) {
    cacheByDate.set(searchDate, { expiresAt: now + REFRESH_TTL_MS, flights: result.flights });
    return { ok: true, flights: result.flights };
  }

  // 실패하면 잠시 쉬고, 이전 값이 있으면 그대로 보여준다
  const retryMs = result.rateLimited ? RATE_LIMIT_BACKOFF_MS : FAIL_RETRY_MS;
  cacheByDate.set(searchDate, { expiresAt: now + retryMs, flights: prev?.flights || [] });
  if (prev?.flights?.length) return { ok: true, flights: prev.flights, stale: true };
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
    if (usage.dayKey !== clock.dayKey) usage = { dayKey: clock.dayKey, calls: 0 };

    const searchDate = resolveSearchDate(req.query?.date, now);
    const cached = cacheByDate.get(searchDate);

    // 조회 허용 시간 밖이면 공공 API를 호출하지 않는다
    if (!isInPollWindow(clock.minutes)) {
      return res.status(200).json({ flights: cached?.flights || [], outsideWindow: true });
    }

    if (cached && cached.expiresAt > now) {
      return res.status(200).json({ flights: cached.flights, cached: true });
    }

    let pending = inflightByDate.get(searchDate);
    if (!pending) {
      pending = refreshDate(serviceKey, searchDate).finally(() => {
        inflightByDate.delete(searchDate);
      });
      inflightByDate.set(searchDate, pending);
    }

    const result = await pending;
    if (!result.ok) {
      return res.status(502).json({ error: result.error, rateLimited: Boolean(result.rateLimited), flights: [] });
    }
    return res.status(200).json({ flights: result.flights, ...(result.stale ? { stale: true } : {}) });
  } catch (err) {
    return res.status(500).json({ error: err.message, flights: [] });
  }
}
