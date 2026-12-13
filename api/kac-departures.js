function getEffectiveKacDate(requestedDate = "", now = new Date()) {
  const cleaned = String(requestedDate || "").replace(/\D/g, "").trim();
  if (/^\d{8}$/.test(cleaned)) {
    return cleaned;
  }

  const utcMs = now.getTime() + now.getTimezoneOffset() * 60000;
  const kst = new Date(utcMs + 9 * 3600 * 1000);
  if (kst.getHours() < 6) {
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

const RAW_CACHE_TTL_MS = 60 * 1000;
const PAGE_SIZE = 100;
const MAX_PAGES = 60; // 최대 6,000건까지 탐색
const CONCURRENCY = 5; // 5페이지씩 병렬 호출

let rawCache = { expiresAt: 0, items: [], totalCount: 0, maskedEndpoint: "" };
let rawInflight = null;

// KAC 전체 목록을 받아 서버 메모리에 캐시 (부산·청주 동시 요청과 다수 사용자가 한 번의 조회를 공유)
async function loadAllKacItems(keyParam) {
  if (rawCache.expiresAt > Date.now()) {
    return { ok: true, cached: true, ...rawCache };
  }
  if (rawInflight) return rawInflight;

  rawInflight = (async () => {
    const first = await fetchKacDetailPage({ keyParam, pageNo: 1, numOfRows: PAGE_SIZE });
    if (!first.ok) {
      return { ok: false, error: first.error, maskedEndpoint: first.maskedEndpoint };
    }

    const items = [...first.items];
    const totalCount = Number(first.totalCount || items.length);
    const totalPages = Math.min(Math.ceil(totalCount / PAGE_SIZE), MAX_PAGES);

    for (let startPage = 2; startPage <= totalPages; startPage += CONCURRENCY) {
      const batchPages = [];
      for (let p = startPage; p < startPage + CONCURRENCY && p <= totalPages; p += 1) {
        batchPages.push(p);
      }

      const batchResults = await Promise.all(
        batchPages.map((p) => fetchKacDetailPage({ keyParam, pageNo: p, numOfRows: PAGE_SIZE }))
      );

      let emptyCount = 0;
      for (const r of batchResults) {
        if (r.ok && Array.isArray(r.items) && r.items.length > 0) {
          items.push(...r.items);
        } else {
          emptyCount += 1;
        }
      }

      // 배치 전체가 비어 있으면 더 이상 데이터가 없는 것이므로 조기 종료
      if (emptyCount === batchPages.length) {
        break;
      }
    }

    rawCache = {
      expiresAt: Date.now() + RAW_CACHE_TTL_MS,
      items,
      totalCount,
      maskedEndpoint: first.maskedEndpoint,
    };
    return { ok: true, cached: false, ...rawCache };
  })().finally(() => {
    rawInflight = null;
  });

  return rawInflight;
}

export default async function handler(req, res) {
  // 공공 API 원본은 서버에서 60초 캐시하고, 응답은 CDN에서 30초 공유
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

    const loaded = await loadAllKacItems(keyParam);
    if (!loaded.ok) {
      return res.status(502).json({
        error: loaded.error || "KAC detail fetch failed",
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
      flights,
      ...(query.debug === "1"
        ? {
            maskedEndpoint: loaded.maskedEndpoint,
            cachedRaw: Boolean(loaded.cached),
            upstreamTotalCount: reportedTotal,
            rawFetched: allRawItems.length,
            filteredBeforeGroup: filtered.length,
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
