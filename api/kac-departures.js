function getEffectiveKacDate(requestedDate = "", now = new Date()) {
  const cleaned = String(requestedDate || "").replace(/\D/g, "").trim();
  if (/^\d{8}$/.test(cleaned)) {
    return cleaned;
  }

  // 현재 시각을 KST(UTC+9)로 변환
  const kst = new Date(now.getTime() + 9 * 60 * 60 * 1000);
  if (kst.getUTCHours() < 6) {
    kst.setUTCDate(kst.getUTCDate() - 1);
  }

  const yyyy = kst.getUTCFullYear();
  const mm = String(kst.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(kst.getUTCDate()).padStart(2, "0");
  return `${yyyy}${mm}${dd}`;
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "public, s-maxage=55, stale-while-revalidate=30");

  try {
    const {
      date = "",
      dest = "",
      airport = "",
      flights: flightFilter = "",
      ioFilter = "O",
      numOfRows = "300",
      pageNo = "1",
    } = req.query;

    const rawKey = String(process.env.KAC_API_KEY || "").trim();
    if (!rawKey) {
      return res.status(500).json({ error: "Missing KAC_API_KEY", flights: [] });
    }

    const searchDate = getEffectiveKacDate(date);
    const originAirport = String(airport || "").trim().toUpperCase();
    const targetCity = String(dest || "").trim().toUpperCase();
    const desiredIo = String(ioFilter || "").trim().toUpperCase();
    const watchFlights = new Set(
      String(flightFilter || "")
        .split(",")
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean)
    );

    const params = new URLSearchParams({
      type: "json",
      searchday: searchDate,
      numOfRows: String(numOfRows || "300"),
      pageNo: String(pageNo || "1"),
    });
    if (originAirport) {
      params.set("airport_code", originAirport);
    }

    const endpoint = `https://apis.data.go.kr/B551178/flight-status/info?serviceKey=${rawKey}&${params.toString()}`;

    const upstream = await fetch(endpoint);
    const bodyText = await upstream.text();

    if (!upstream.ok) {
      return res.status(502).json({
        error: `KAC upstream status ${upstream.status}`,
        detail: bodyText.slice(0, 300),
        searchDate,
        flights: [],
      });
    }

    let raw;
    try {
      raw = JSON.parse(bodyText);
    } catch {
      return res.status(502).json({
        error: "KAC non-JSON response",
        detail: bodyText.slice(0, 300),
        searchDate,
        flights: [],
      });
    }

    const headerCode = raw?.response?.header?.resultCode;
    if (headerCode && headerCode !== "00") {
      return res.status(502).json({
        error: `KAC API resultCode ${headerCode}`,
        detail: raw?.response?.header?.resultMsg || "",
        searchDate,
        flights: [],
      });
    }

    const rawItems = raw?.response?.body?.items?.item;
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
        const remark = String(it.rmkKor || "").trim();
        const io = String(it.io || "").trim().toUpperCase();
        const isDeparted =
          remark.includes("출발") || (io === "O" && Boolean(estimatedTime));
        const actualTakeoffTime = isDeparted ? estimatedTime || scheduledTime : "";

        return {
          flightNumber: String(it.airFln || "").trim().toUpperCase(),
          flightDate: searchDate,
          airline: String(it.airlineKorean || "").trim(),
          origin: String(it.airport || "").trim().toUpperCase(),
          city: String(it.city || "").trim().toUpperCase(),
          io,
          line: String(it.line || "").trim(),
          gate: it.gate ? String(it.gate).trim() : "",
          scheduledTime,
          estimatedTime,
          actualTakeoffTime,
          isDeparted,
          remark,
        };
      });

    return res.status(200).json({
      searchDate,
      totalCount: raw?.response?.body?.totalCount ?? list.length,
      flights,
    });
  } catch (err) {
    return res.status(500).json({
      error: err?.message || "KAC request error",
      flights: [],
    });
  }
}
