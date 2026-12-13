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

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  try {
    const query = req.query || {};
    const keyParam = buildServiceKeyParam(process.env.KAC_API_KEY);
    if (!keyParam) {
      return res.status(500).json({ error: "Missing KAC_API_KEY", flights: [] });
    }

    const searchDate = getEffectiveKacDate(query.date);
    const originAirport = String(query.airport || query.schAirCode || "")
      .trim()
      .toUpperCase();
    const targetCity = String(query.dest || query.arrAirport || "CRK")
      .trim()
      .toUpperCase();
    const desiredIo = String(query.ioFilter || "O").trim().toUpperCase();
    const watchFlights = new Set(
      String(query.flights || "")
        .split(",")
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean)
    );

    const qs = new URLSearchParams();
    qs.set("pageNo", "1");
    qs.set("numOfRows", "100");
    qs.set("type", "json");
    if (originAirport) qs.set("schAirCode", originAirport);
    if (targetCity) qs.set("schArrvAirCode", targetCity);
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
      return res.status(502).json({
        error: "KAC detail non-JSON response",
        flights: [],
        ...(query.debug === "1" ? { maskedEndpoint, bodyPreview: bodyText.slice(0, 800) } : {}),
      });
    }

    const cmmMsgHeader = raw?.OpenAPI_ServiceResponse?.cmmMsgHeader || null;
    if (cmmMsgHeader) {
      return res.status(502).json({
        error: cmmMsgHeader.errMsg || "KAC gateway error",
        detail: cmmMsgHeader.returnAuthMsg || "",
        code: cmmMsgHeader.returnReasonCode || "",
        flights: [],
        ...(query.debug === "1" ? { maskedEndpoint, cmmMsgHeader } : {}),
      });
    }

    const body = raw?.response?.body || raw?.body || {};
    const rawItems = body?.items?.item || raw?.items || [];
    const list = Array.isArray(rawItems) ? rawItems : rawItems ? [rawItems] : [];

    // 1. 기본 필터링 (출발편 IO === "O", 지정 편명 등)
    const filtered = list.filter((row) => {
      const fln = String(row.AIR_FLN ?? row.airFln ?? "").trim().toUpperCase();
      const master = String(row.MASTER_FLIGHT ?? row.masterFlight ?? "").trim().toUpperCase();
      const io = String(row.IO ?? row.io ?? "").trim().toUpperCase();

      if (desiredIo && desiredIo !== "ALL" && io && io !== desiredIo) {
        return false;
      }
      if (watchFlights.size > 0 && !watchFlights.has(fln) && !watchFlights.has(master)) {
        return false;
      }
      return true;
    });

    // 2. 공동운항 그룹화 (MASTER_FLIGHT 또는 출발공항+도착공항+예정시각 기준)
    const groupMap = new Map();

    for (const row of filtered) {
      const fln = String(row.AIR_FLN ?? row.airFln ?? "").trim().toUpperCase();
      const master = String(row.MASTER_FLIGHT ?? row.masterFlight ?? "").trim().toUpperCase();
      const origin = String(row.AIRPORT ?? row.airport ?? originAirport).trim().toUpperCase();
      const city = String(row.CITY ?? row.city ?? targetCity).trim().toUpperCase();
      const std = normalizeTime4(row.STD ?? row.std, "");
      const etd = normalizeTime4(row.ETD ?? row.etd, "");
      const atd = normalizeTime4(row.ATD ?? row.atd, "");
      const airlineKor = String(row.AIRLINE_KOREAN ?? row.airlineKorean ?? "").trim();
      const airlineEng = String(row.AIRLINE_ENGLISH ?? row.airlineEnglish ?? "").trim();
      const remarkKor = String(row.RMK_KOR ?? row.rmkKor ?? "").trim();
      const remarkEng = String(row.RMK_ENG ?? row.rmkEng ?? "").trim().toUpperCase();
      const gate = String(row.GATE ?? row.gate ?? "").trim();
      const flightDate = String(row.FLIGHT_DATE ?? row.flightDate ?? searchDate).trim();

      // 운항사(마스터 편명) 기준으로 묶기
      const groupKey = master
        ? `${origin}_${city}_${std}_${master}`
        : `${origin}_${city}_${std}_${fln}`;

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

      // 마스터 운항편이면 맨 앞에, 공동운항편이면 뒤에 추가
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

      // 상세 상태나 실제 이륙시간이 채워진 행이 있으면 업데이트
      if (!entry.actualTakeoffTime && atd) entry.actualTakeoffTime = atd;
      if (!entry.estimatedTime && etd) entry.estimatedTime = etd;
      if (!entry.remark && remarkKor) entry.remark = remarkKor;
      if (!entry.remarkEng && remarkEng) entry.remarkEng = remarkEng;
      if (isDeparted) entry.isDeparted = true;
    }

    const flights = Array.from(groupMap.values());

    return res.status(200).json({
      searchDate,
      totalCount: Number(body?.totalCount ?? list.length),
      flights,
      ...(query.debug === "1"
        ? {
            maskedEndpoint,
            rawCount: list.length,
            sampleItem: list[0] || null,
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
