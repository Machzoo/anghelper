const DEFAULT_WATCHLIST = [
  "7C2187",
  "7C2107",
  "LJ45",
  "KE5655",
  "OZ707",
  "RF521",
  "LJ641"
];

// 기본 야간 출발 시간대(18:00 ~ 23:59, 분 단위)
const NIGHT_START_MIN = 18 * 60;
const NIGHT_END_MIN = 23 * 60 + 59;

// 인천공항 출발 여객편 API 엔드포인트
const ICN_DEPARTURES_URL =
  "https://apis.data.go.kr/B551177/StatusOfPassengerFlightsOdp/getPassengerDeparturesOdp";

// 한국공항공사(PUS, CJJ 등) 실시간 항공기 운항정보 API 엔드포인트
const KAC_FLIGHTS_URL =
  "https://apis.data.go.kr/B551178/flight-info/getFlightInfo";

let memoryCache = {
  key: "",
  expiresAt: 0,
  flights: []
};
const CACHE_TTL_MS = 60 * 1000;

function normalizeCode(code) {
  return String(code || "").replace(/\s+/g, "").trim().toUpperCase();
}

function canonicalCode(code) {
  const clean = normalizeCode(code);
  const match = /^([A-Z0-9]{2,3})0+(\d+)$/.exec(clean);
  return match ? `${match[1]}${match[2]}` : clean;
}

function parseMinutes(rawTime) {
  if (!rawTime) return null;
  const str = String(rawTime).trim();

  const colonMatch = /(\d{1,2}):(\d{2})/.exec(str);
  if (colonMatch) {
    const hh = Number(colonMatch[1]);
    const mm = Number(colonMatch[2]);
    if (hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59) {
      return hh * 60 + mm;
    }
  }

  const digits = str.replace(/\D/g, "");
  if (digits.length >= 4) {
    const tail = digits.slice(-4);
    const hh = Number(tail.slice(0, 2));
    const mm = Number(tail.slice(2, 4));
    if (hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59) {
      return hh * 60 + mm;
    }
  }

  return null;
}

function isNightDeparture(row, startMin = NIGHT_START_MIN, endMin = NIGHT_END_MIN) {
  const rawTime =
    row?.scheduleDateTime ||
    row?.estimatedDateTime ||
    row?.stime ||
    row?.etime ||
    row?.std ||
    row?.etd ||
    "";
  const mins = parseMinutes(rawTime);
  if (mins === null) return false;

  if (startMin <= endMin) {
    return mins >= startMin && mins <= endMin;
  }
  return mins >= startMin || mins <= endMin;
}

function extractItems(payload) {
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload?.flights)) return payload.flights;
  if (Array.isArray(payload?.data)) return payload.data;
  const item = payload?.response?.body?.items?.item;
  if (Array.isArray(item)) return item;
  if (item && typeof item === "object") return [item];
  return [];
}

function normalizeFlightRow(row, defaultOrigin) {
  const flightCode = normalizeCode(
    row.flightId || row.fnumber || row.airFln || row.schFln || row.code || ""
  );
  const origin = normalizeCode(
    row.airport || row.boardingKor || row.airPort || defaultOrigin || ""
  );
  const dest = normalizeCode(
    row.airportCode || row.city || row.arrAirport || row.arrCity || ""
  );

  return {
    ...row,
    fnumber: flightCode,
    airport: origin || defaultOrigin,
    city: dest,
    stime: row.scheduleDateTime || row.stime || row.std || "",
    etime: row.estimatedDateTime || row.etime || row.etd || "",
    stattxt: row.remark || row.stattxt || row.rmkKor || ""
  };
}

async function fetchJson(url) {
  const resp = await fetch(url.toString(), {
    headers: { Accept: "application/json" }
  });
  if (!resp.ok) {
    throw new Error(`HTTP ${resp.status}`);
  }
  return resp.json();
}

async function loadFromPublicApis(icnKey, kacKey, date, city) {
  const results = [];

  const effectiveIcnKey = icnKey || kacKey;
  if (effectiveIcnKey) {
    const icnUrl = new URL(ICN_DEPARTURES_URL);
    icnUrl.searchParams.set("serviceKey", effectiveIcnKey);
    icnUrl.searchParams.set("type", "json");
    icnUrl.searchParams.set("numOfRows", "1000");
    icnUrl.searchParams.set("pageNo", "1");
    if (city) icnUrl.searchParams.set("airport", city);

    try {
      const icnJson = await fetchJson(icnUrl);
      for (const row of extractItems(icnJson)) {
        results.push(normalizeFlightRow(row, "ICN"));
      }
    } catch (err) {
      console.warn("[api/flights] ICN fetch warning:", err.message);
    }
  }

  const effectiveKacKey = kacKey || icnKey;
  if (effectiveKacKey) {
    const kacOrigins = ["PUS", "CJJ"];
    for (const origin of kacOrigins) {
      const kacUrl = new URL(KAC_FLIGHTS_URL);
      kacUrl.searchParams.set("serviceKey", effectiveKacKey);
      kacUrl.searchParams.set("type", "json");
      kacUrl.searchParams.set("numOfRows", "500");
      kacUrl.searchParams.set("pageNo", "1");
      kacUrl.searchParams.set("schAirCode", origin);
      if (city) kacUrl.searchParams.set("schArrvAirCode", city);
      if (date) kacUrl.searchParams.set("schDate", date);

      try {
        const kacJson = await fetchJson(kacUrl);
        for (const row of extractItems(kacJson)) {
          results.push(normalizeFlightRow(row, origin));
        }
      } catch (err) {
        console.warn(`[api/flights] KAC(${origin}) fetch warning:`, err.message);
      }
    }
  }

  return results;
}

export default async function handler(req, res) {
  try {
    const date = String(req.query?.date || "").trim();
    const city = normalizeCode(req.query?.city || "CRK");
    const startMin = Number.isFinite(Number(req.query?.startMin))
      ? Number(req.query.startMin)
      : NIGHT_START_MIN;
    const endMin = Number.isFinite(Number(req.query?.endMin))
      ? Number(req.query.endMin)
      : NIGHT_END_MIN;

    const cacheKey = `${date}_${city}_${startMin}_${endMin}`;
    const now = Date.now();

    if (memoryCache.key === cacheKey && memoryCache.expiresAt > now) {
      res.setHeader("Cache-Control", "s-maxage=30, stale-while-revalidate=60");
      return res.status(200).json({
        flights: memoryCache.flights,
        cached: true,
        count: memoryCache.flights.length
      });
    }

    const icnKey = process.env.ICN_API_KEY || "";
    const kacKey = process.env.KCA_API_KEY || "";

    const rawList = await loadFromPublicApis(icnKey, kacKey, date, city);
    const targetSet = new Set(DEFAULT_WATCHLIST.map(canonicalCode));
    const filtered = [];

    for (let i = 0; i < rawList.length; i += 1) {
      const row = rawList[i];
      if (!row || typeof row !== "object") continue;

      const codeCanon = canonicalCode(row.fnumber || row.flightId || row.code || "");
      const dest = normalizeCode(row.city || row.airportCode || "");

      if (
        targetSet.has(codeCanon) &&
        (!city || dest === city) &&
        isNightDeparture(row, startMin, endMin)
      ) {
        filtered.push(row);
      }
    }

    memoryCache = {
      key: cacheKey,
      expiresAt: now + CACHE_TTL_MS,
      flights: filtered
    };

    res.setHeader("Cache-Control", "s-maxage=30, stale-while-revalidate=60");
    return res.status(200).json({
      flights: filtered,
      cached: false,
      totalScanned: rawList.length,
      count: filtered.length
    });
  } catch (err) {
    console.error("[api/flights] error:", err);
    return res.status(500).json({
      error: "Failed to load night flights",
      flights: []
    });
  }
}
