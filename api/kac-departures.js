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

function normalizeTime4(val, fallback) {
  const digits = String(val ?? "").replace(/\D/g, "");
  if (!digits) return fallback;
  return digits.slice(-4).padStart(4, "0");
}

function parseLimit(rawLimit) {
  const parsed = Number.parseInt(String(rawLimit ?? "5500"), 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return 5500;
  return Math.min(parsed, 5500);
}

async function fetchKac({
  keyParam,
  schLineType,
  schIOType,
  originAirport,
  schStTime,
  schEdTime,
  type,
  pageNo,
  numOfRows,
}) {
  const qs = new URLSearchParams();
  qs.set("schLineType", schLineType);
  qs.set("schIOType", schIOType);
  if (originAirport) {
    qs.set("schAirCode", originAirport);
  }
  qs.set("schStTime", schStTime);
  qs.set("schEdTime", schEdTime);
  qs.set("type", type);
  if (pageNo) {
    qs.set("pageNo", String(pageNo));
  }
  if (numOfRows) {
    qs.set("numOfRows", String(numOfRows));
  }

  const queryStr = qs.toString();
  const endpoint = `https://apis.data.go.kr/B551178/flight-status/info?serviceKey=${keyParam}&${queryStr}`;
  const maskedEndpoint = `https://apis.data.go.kr/B551178/flight-status/info?serviceKey=MASKED&${queryStr}`;

  const upstream = await fetch(endpoint);
  const bodyText = await upstream.text();

  let raw = null;
  try {
    raw = JSON.parse(bodyText);
  } catch {
    return {
      ok: false,
      status: 502,
      payload: {
        error: "KAC non-JSON response",
        maskedEndpoint,
        upstreamStatus: upstream.status,
        bodyPreview: bodyText.slice(0, 800),
      },
    };
  }

  const cmmMsgHeader = raw?.OpenAPI_ServiceResponse?.cmmMsgHeader || null;
  if (cmmMsgHeader) {
    return {
      ok: false,
      status: 502,
      isGatewayHttpError: String(cmmMsgHeader.returnReasonCode || "") === "04",
      payload: {
        error: cmmMsgHeader.errMsg || "KAC gateway error",
        detail: cmmMsgHeader.returnAuthMsg || "",
        code: cmmMsgHeader.returnReasonCode || "",
        maskedEndpoint,
        upstreamStatus: upstream.status,
        cmmMsgHeader,
      },
    };
  }

  const body = raw?.response?.body || {};
  const rawItems = body?.items?.item;
  const items = Array.isArray(rawItems) ? rawItems : rawItems ? [rawItems] : [];

  return {
    ok: true,
    upstreamStatus: upstream.status,
    maskedEndpoint,
    totalCount: Number(body?.totalCount ?? items.length),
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
    const originAirport = String(query.airport || query.schAirCode || "")
      .trim()
      .toUpperCase();
    const targetCity = String(query.dest || "").trim().toUpperCase();
    const desiredIo = String(query.ioFilter || "ALL").trim().toUpperCase();
    const maxRows = parseLimit(query.numOfRows || query.limit || 5500);
    const watchFlights = new Set(
      String(query.flights || "")
        .split(",")
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean)
    );

    const rawLineType = String(query.schLineType || query.lineType || "I")
      .trim()
      .toUpperCase();
    const rawIOType = String(query.schIOType || "O").trim().toUpperCase();
    const schLineType = rawLineType === "ALL" ? "I" : rawLineType;
    const schIOType = rawIOType === "ALL" ? "O" : rawIOType;
    const schStTime = normalizeTime4(query.schStTime, "0000");
    const schEdTime = normalizeTime4(query.schEdTime, "2359");
    const type = String(query.type || "json").trim() || "json";
    const pageNo = String(query.pageNo || "1").trim() || "1";

    let result = await fetchKac({
      keyParam,
      schLineType,
      schIOType,
      originAirport,
      schStTime,
      schEdTime,
      type,
      pageNo,
      numOfRows: maxRows,
    });

    if (!result.ok && result.isGatewayHttpError) {
      result = await fetchKac({
        keyParam,
        schLineType,
        schIOType,
        originAirport,
        schStTime,
        schEdTime,
        type,
        pageNo,
        numOfRows: null,
      });
    }

    if (!result.ok) {
      return res.status(result.status || 502).json({
        ...result.payload,
        searchDate,
        totalCount: 0,
        flights: [],
      });
    }

    const cappedItems = result.items.slice(0, maxRows);

    const flights = cappedItems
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
        const scheduledTime = normalizeTime4(it.std, "");
        const estimatedTime = normalizeTime4(it.etd, "");
        const remarkKor = String(it.rmkKor || "").trim();
        const remarkEng = String(it.rmkEng || "").trim().toUpperCase();
        const io = String(it.io || "").trim().toUpperCase();
        const isDeparted = remarkKor.includes("출발") || remarkEng.includes("DEPARTED");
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
      totalCount: Number(result.totalCount || cappedItems.length),
      fetchedCount: cappedItems.length,
      maxRows,
      flights,
      ...(query.debug === "1"
        ? {
            maskedEndpoint: result.maskedEndpoint,
            upstreamStatus: result.upstreamStatus,
            sampleItem: cappedItems[0] || null,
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
