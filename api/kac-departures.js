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

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  try {
    const query = req.query || {};
    const {
      date = "",
      dest = "",
      airport = "",
      flights: flightFilter = "",
      ioFilter = "ALL",
      lineType = "",
      schStTime = "",
      schEdTime = "",
      numOfRows = "500",
      pageNo = "1",
      debug = "",
    } = query;

    const keyParam = buildServiceKeyParam(process.env.KAC_API_KEY);
    if (!keyParam) {
      return res.status(500).json({ error: "Missing KAC_API_KEY", flights: [] });
    }

    const searchDate = getEffectiveKacDate(date);
    const originAirport = String(airport || "").trim().toUpperCase();
    const targetCity = String(dest || "").trim().toUpperCase();
    const desiredIo = String(ioFilter || "").trim().toUpperCase();
    const desiredLineType = String(lineType || "").trim().toUpperCase();
    const watchFlights = new Set(
      String(flightFilter || "")
        .split(",")
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean)
    );

    const qs = new URLSearchParams({
      type: "json",
      numOfRows: String(numOfRows || "500"),
      pageNo: String(pageNo || "1"),
    });

    if (originAirport) {
      qs.set("schAirCode", originAirport);
    }
    if (desiredIo && desiredIo !== "ALL") {
      qs.set("schIOType", desiredIo);
    }
    if (desiredLineType && desiredLineType !== "ALL") {
      qs.set("schLineType", desiredLineType);
    }
    if (schStTime) {
      qs.set("schStTime", String(schStTime).replace(/\D/g, "").slice(0, 4));
    }
    if (schEdTime) {
      qs.set("schEdTime", String(schEdTime).replace(/\D/g, "").slice(0, 4));
    }

    const queryStr = qs.toString();
    const endpoint = `https://apis.data.go.kr/B551178/flight-status/info?serviceKey=${keyParam}&${queryStr}`;
    const maskedEndpoint = `https://apis.data.go.kr/B551178/flight-status/info?serviceKey=MASKED&${queryStr}`;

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
          ? {
              maskedEndpoint,
              upstreamStatus,
              rawPreview: bodyText.slice(0, 500),
            }
          : {}),
      });
    }

    const cmmMsgHeader = raw?.OpenAPI_ServiceResponse?.cmmMsgHeader || null;
    const header = raw?.response?.header || cmmMsgHeader || {};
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
        const scheduledTime = String(it.std || "").replace(/\D/g, "").slice(-4);
        const estimatedTime = String(it.etd || "").replace(/\D/g, "").slice(-4);
        const remarkKor = String(it.rmkKor || "").trim();
        const remarkEng = String(it.rmkEng || "").trim().toUpperCase();
        const io = String(it.io || "").trim().toUpperCase();
        const isDeparted =
          remarkKor.includes("출발") ||
          remarkEng.includes("DEPARTED") ||
          (io === "O" && Boolean(estimatedTime));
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
          gate: it.gate ? String(it.gate).trim() : "",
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
      totalCount: body?.totalCount ?? list.length,
      flights,
      ...(debug === "1"
        ? {
            maskedEndpoint,
            upstreamStatus,
            cmmMsgHeader,
            upstreamHeader: header,
            upstreamTotalCount: body?.totalCount ?? null,
            sampleItem: list[0] || null,
          }
        : {}),
    });
  } catch (err) {
    return res
