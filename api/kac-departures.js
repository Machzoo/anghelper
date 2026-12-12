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

function cleanTime4(val, fallback) {
  if (val === null || val === undefined || String(val).trim() === "") {
    return fallback;
  }
  const digits = String(val).replace(/\D/g, "");
  if (!digits) return fallback;
  return digits.slice(-4).padStart(4, "0");
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "public, s-maxage=55, stale-while-revalidate=30");

  try {
    const query = req.query || {};
    const {
      date = "",
      dest = "",
      airport = "",
      flights: flightFilter = "",
      ioFilter = "O",
      lineType = "I",
      schStTime = "0000",
      schEdTime = "2359",
      numOfRows = "500",
      pageNo = "1",
      type = "json",
      rawParams = "",
      debug = "",
    } = query;

    const keyParam = buildServiceKeyParam(process.env.KAC_API_KEY);
    if (!keyParam) {
      return res.status(500).json({ error: "Missing KAC_API_KEY", flights: [] });
    }

    const searchDate = getEffectiveKacDate(date);
    const originAirport = String(airport || "").trim().toUpperCase();
    const targetCity = String(dest || "").trim().toUpperCase();
    const desiredIo = String(ioFilter || "O").trim().toUpperCase();
    const desiredLineType = String(lineType || "I").trim().toUpperCase();
    const watchFlights = new Set(
      String(flightFilter || "")
        .split(",")
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean)
    );

    const qs = new URLSearchParams();

    if (rawParams === "1") {
      if (query.schLineType) qs.set("schLineType", String(query.schLineType));
      if (query.schIOType) qs.set("schIOType", String(query.schIOType));
      if (query.schAirCode) qs.set("schAirCode", String(query.schAirCode));
      if (query.schStTime) qs.set("schStTime", String(query.schStTime));
      if (query.schEdTime) qs.set("schEdTime", String(query.schEdTime));
      if (query.numOfRows) qs.set("numOfRows", String(query.numOfRows));
      if (query.pageNo) qs.set("pageNo", String(query.pageNo));
      if (query.type) qs.set("type", String(query.type));
    } else {
      const upstreamIo = desiredIo === "ALL" ? "O" : desiredIo || "O";
      const upstreamLine = desiredLineType === "ALL" ? "I" : desiredLineType || "I";

      qs.set("schLineType", upstreamLine);
      qs.set("schIOType", upstreamIo);
      if (originAirport) qs.set("schAirCode", originAirport);
      qs.set("schStTime", cleanTime4(schStTime, "0000"));
      qs.set("schEdTime", cleanTime4(schEdTime, "2359"));
      qs.set("type", String(type || "json"));
      qs.set("numOfRows", String(numOfRows || "500"));
      qs.set("pageNo", String(pageNo || "1"));
    }

    const queryStr = qs.toString();
    const joiner = queryStr ? `&${queryStr}` : "";
    const endpoint = `https://apis.data.go.kr/B551178/flight-status/info?serviceKey=${keyParam}${joiner}`;
    const maskedEndpoint = `https://apis.data.go.kr/B551178/flight-status/info?serviceKey=MASKED${joiner}`;

    const upstream = await fetch(endpoint);
    const upstreamStatus = upstream.status;
    const bodyText = await upstream.text();

    let raw = null;
    try {
      raw = JSON.parse(bodyText);
    } catch {
      return res.status(502).json({
        error: "KAC non-JSON response",
        searchDate,
        totalCount: 0,
        flights: [],
        ...(debug === "1"
          ? { maskedEndpoint, upstreamStatus, bodyPreview: bodyText.slice(0, 1000) }
          : {}),
      });
    }

    const cmmMsgHeader = raw?.OpenAPI_ServiceResponse?.cmmMsgHeader || null;
    if (cmmMsgHeader) {
      return res.status(502).json({
        error: cmmMsgHeader.errMsg || "KAC gateway error",
        detail: cmmMsgHeader.returnAuthMsg || "",
        code: cmmMsgHeader.returnReasonCode || "",
        searchDate,
        totalCount: 0,
        flights: [],
        ...(debug === "1" ? { maskedEndpoint, upstreamStatus, cmmMsgHeader } : {}),
      });
    }

    const header = raw?.response?.header || {};
    const body = raw?.response?.body || {};
    const rawItems = body?.items?.item;
    const list = Array.isArray(rawItems) ? rawItems : rawItems ? [rawItems] : [];

    const flights = list
      .filter((it) => {
        const flightNumber = String(it.airFln || "").trim().toUpperCase();
        const depAirport = String(it.airport || "").trim().toUpperCase();
        const otherCity = String(it.city || "").trim().toUpperCase();
        const io = String(it.io || "").trim().toUpperCase();

        const matchesFlight = watchFlights.size === 0 || watchFlights.has(flightNumber);
        const matchesAirport = !originAirport || depAirport === originAirport;
        const matchesCity = !targetCity || otherCity === targetCity;
        const matchesIo = !desiredIo || desiredIo === "ALL" || io === desiredIo;

        return matchesFlight && matchesAirport && matchesCity && matchesIo;
      })
      .map((it) => {
        const scheduledTime = cleanTime4(it.std, "");
        const estimatedTime = cleanTime4(it.etd, "");
        const remarkKor = String(it.rmkKor || "").trim();
        const remarkEng = String(it.rmkEng || "").trim().toUpperCase();
        const io = String(it.io || "").trim().toUpperCase();
        const isDeparted =
          remarkKor.includes("출발") ||
          remarkEng.includes("DEPARTED");
        const actualTakeoffTime = isDeparted ? estimatedTime || scheduledTime : "";

        return {
          flightNumber: String(it.airFln || "").trim().toUpperCase(),
          flightDate: searchDate,
          airline: String(it.airlineKorean || "").trim(),
          airlineEng: String(it.airlineEnglish || "").trim(),
          origin: String(it.airport || "").trim().toUpperCase(),
          boardingKor: String(it.boardingKor || "").trim(),
          city: String(it.city || "").trim().toUpperCase(),
          arrivedKor: String(it.arrivedKor || "").trim(),
          io,
          line: String(it.line || "").trim(),
          gate: it.gate !== null && it.gate !== undefined ? String(it.gate).trim() : "",
          scheduledTime,
          estimatedTime,
          actualTakeoffTime,
          isDeparted,
          remark: remarkKor,
          remarkEng,
        };
      });

    return res.status(200).json({
      searchDate,
      totalCount: Number(body?.totalCount ?? list.length),
      flights,
      ...(debug === "1"
        ? {
            maskedEndpoint,
            upstreamStatus,
            upstreamHeader: header,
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
