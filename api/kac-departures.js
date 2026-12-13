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

async function fetchKacDetail({ keyParam, origin, dest, searchDate }) {
  const qs = new URLSearchParams();
  qs.set("pageNo", "1");
  qs.set("numOfRows", "1000");
  qs.set("type", "json");
  if (origin) qs.set("schAirCode", origin);
  if (dest) qs.set("schArrvAirCode", dest);
  if (searchDate) qs.set("schDate", searchDate);

  const queryStr = qs.toString();
  const baseUrl = "https://apis.data.go.kr/B551178/flight-status/detail";
  const endpoint = `${baseUrl}?serviceKey=${keyParam}&${queryStr}`;
  const maskedEndpoint = `${baseUrl}?serviceKey=MASKED&${queryStr}`;

  const upstream = await fetch(endpoint);
  const bodyText = await upstream.text();

  let raw = null;
  try {
    raw = JSON.parse(bodyText);
  } catch {
    return {
      ok: false,
      maskedEndpoint,
      error: "KAC detail non-JSON response",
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
      items: [],
    };
  }

  const body = raw?.response?.body || raw?.body || {};
  const rawItems = body?.items?.item || raw?.items || [];
  const items = Array.isArray(rawItems) ? rawItems : rawItems ? [rawItems] : [];

  return {
    ok: true,
    maskedEndpoint,
    items,
  };
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  try {
    const query = req.query || {};
    const keyParam = buildServiceKeyParam(process.env.KAC_API_KEY);
    if (!keyParam) {
      return res.status(500).json({ error: "Missing KAC_API_KEY", flights: [] });
    }

    const searchDate = getEffectiveKacDate(query.date);
    // 기본 출발지: 청주(CJJ), 김해(PUS) / 기본 도착지: 클락(CRK)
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

    // 출발 공항별로 병렬 조회
    const originList = Array.from(allowedOrigins);
    const responses = await Promise.all(
      originList.map((origin) =>
        fetchKacDetail({
          keyParam,
          origin,
          dest: targetDest,
          searchDate,
        })
      )
    );

    const rawCombined = [];
    for (const r of responses) {
      if (r.ok && Array.isArray(r.items)) {
        rawCombined.push(...r.items);
      }
    }

    // 1. 출발지(CJJ/PUS), 도착지(CRK), 날짜(searchDate), 출발편(O), 시간대(2000~2359) 엄격 필터링
    const filtered = rawCombined.filter((row) => {
      const fln = String(row.AIR_FLN ?? row.airFln ?? "").trim().toUpperCase();
      const master = String(row.MASTER_FLIGHT ?? row.masterFlight ?? "").trim().toUpperCase();
      const origin = String(row.AIRPORT ?? row.airport ?? "").trim().toUpperCase();
      const city = String(row.CITY ?? row.city ?? "").trim().toUpperCase();
      const io = String(row.IO ?? row.io ?? "").trim().toUpperCase();
      const flightDate = String(row.FLIGHT_DATE ?? row.flightDate ?? "")
        .replace(/\D/g, "")
        .trim();
      const std = normalizeTime4(row.STD ?? row.std, "");

      if (flightDate && flightDate !== searchDate) return false;
      if (allowedOrigins.size > 0 && !allowedOrigins.has(origin)) return false;
      if (targetDest && city !== targetDest) return false;
      if (desiredIo && desiredIo !== "ALL" && io !== desiredIo) return false;
      if (std && (std < stTime || std > edTime)) return false;
      if (watchFlights.size > 0 && !watchFlights.has(fln) && !watchFlights.has(master)) {
        return false;
      }

      return true;
    });

    // 2. 공동운항 그룹화 (진에어/대한항공 등 마스터 편명 기준으로 1개 행에 통합)
    const groupMap = new Map();

    for (const row of filtered) {
      const fln = String(row.AIR_FLN ?? row.airFln ?? "").trim().toUpperCase();
      const master = String(row.MASTER_FLIGHT ?? row.masterFlight ?? "").trim().toUpperCase();
      const origin = String(row.AIRPORT ?? row.airport ?? "").trim().toUpperCase();
      const city = String(row.CITY ?? row.city ?? "").trim().toUpperCase();
      const std = normalizeTime4(row.STD ?? row.std, "");
      const etd = normalizeTime4(row.ETD ?? row.etd, "");
      const atd = normalizeTime4(row.ATD ?? row.atd, "");
      const airlineKor = String(row.AIRLINE_KOREAN ?? row.airlineKorean ?? "").trim();
      const airlineEng = String(row.AIRLINE_ENGLISH ?? row.airlineEnglish ?? "").trim();
      const remarkKor = String(row.RMK_KOR ?? row.rmkKor ?? "").trim();
      const remarkEng = String(row.RMK_ENG ?? row.rmkEng ?? "").trim().toUpperCase();
      const gate = String(row.GATE ?? row.gate ?? "").trim();
      const flightDate = String(row.FLIGHT_DATE ?? row.flightDate ?? searchDate)
        .replace(/\D/g, "")
        .trim();

      const groupKey = `${origin}_${city}_${std}_${master || fln}`;
      const isMasterRow = !master || fln === master;
      const isDeparted =
        Boolean(atd) ||
        remarkKor.includes("출발") ||
        remarkKor.includes("이륙") ||
        remarkEng.includes("DEPARTED");

      if (!groupMap.has(groupKey)) {
        groupMap.set(groupKey, {
          flightNumber: master || fln,
          flightNumbers: [],
          airlines: [],
          flightDate,
          airline: airlineKor,
          airlineEng,
          origin,
          boardingKor: String(row.BOARDING_KOR ?? row.boardingKor ?? "").trim(),
          city,
          arrivedKor: String(row.ARRIVED_KOR ?? row.arrivedKor ?? "").trim(),
          io: String(row.IO ?? row.io ?? "O").trim().toUpperCase(),
          gate,
          scheduledTime: std,
          estimatedTime: etd,
          actualTakeoffTime: atd || (isDeparted ? etd || std : ""),
          isDeparted,
          remark: remarkKor,
          remarkEng,
        });
      }

      const entry = groupMap.get(groupKey);

      if (fln && !entry.flightNumbers.includes(fln)) {
        if (isMasterRow) {
          entry.flightNumbers.unshift(fln);
          if (airlineKor) entry.airline = airlineKor;
          if (airlineEng) entry.airlineEng = airlineEng;
        } else {
          entry.flightNumbers.push(fln);
        }
      }

      const airlineObj = {
        code: fln.slice(0, 2),
        name: airlineKor || airlineEng,
        nameEng: airlineEng || airlineKor,
        flightNumber: fln,
        isMaster: isMasterRow,
      };

      if (airlineObj.name && !entry.airlines.some((a) => a.flightNumber === fln)) {
        if (isMasterRow) {
          entry.airlines.unshift(airlineObj);
        } else {
          entry.airlines.push(airlineObj);
        }
      }

      if (!entry.actualTakeoffTime && (atd || (isDeparted && (etd || std)))) {
        entry.actualTakeoffTime = atd || etd || std;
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
      origins: originList,
      dest: targetDest,
      totalCount: flights.length,
      flights,
      ...(query.debug === "1"
        ? {
            rawFetched: rawCombined.length,
            filteredBeforeGroup: filtered.length,
            endpoints: responses.map((r) => r.maskedEndpoint),
          }
        : {}),
    });
  } catch (err) {
    return res.status(500).json({
      error: err && err.message ? err.message : String(err),
      flights: [],
    });
  }
};
