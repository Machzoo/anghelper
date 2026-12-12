export default async function handler(req, res) {
  res.setHeader("Cache-Control", "public, s-maxage=55, stale-while-revalidate=30");

  try {
    const { date = "", dest = "CRK", airport = "" } = req.query;
    const rawKey = String(process.env.KAC_API_KEY || "").trim();
    if (!rawKey) {
      return res.status(500).json({ error: "Missing KAC_API_KEY", flights: [] });
    }

    const origin = String(airport || "").trim().toUpperCase();
    const targetDest = String(dest || "CRK").trim().toUpperCase();

    const params = new URLSearchParams({
      type: "json",
      from_time: "0000",
      to_time: "2400",
      line: "I",
      numOfRows: "100",
      pageNo: "1",
    });
    if (date) params.set("searchday", String(date));
    if (origin) params.set("airport_code", origin);

    // Decoding 키(+, /, =, % 미포함)면 1회 인코딩, 이미 인코딩된 키면 그대로 사용
    const isAlreadyEncoded = /%[0-9A-Fa-f]{2}/.test(rawKey);
    const hasPlainSpecials = /[+/=]/.test(rawKey);
    const keyParam =
      !isAlreadyEncoded && hasPlainSpecials ? encodeURIComponent(rawKey) : rawKey;

    const baseUrl = "https://apis.data.go.kr/B551178/flight-status";
    const endpoints = [
      `${baseUrl}?serviceKey=${keyParam}&${params.toString()}`,
      `${baseUrl}/arrival?serviceKey=${keyParam}&${params.toString()}`,
    ];

    let raw = null;
    let lastStatus = 502;
    let lastDetail = "";

    for (const endpoint of endpoints) {
      const upstream = await fetch(endpoint);
      const bodyText = await upstream.text();
      lastStatus = upstream.status;
      lastDetail = bodyText.slice(0, 300);

      if (!upstream.ok) continue;

      try {
        const parsed = JSON.parse(bodyText);
        if (parsed?.response?.body) {
          raw = parsed;
          break;
        }
      } catch {
        // JSON 파싱 실패 시 다음 엔드포인트 시도
      }
    }

    if (!raw) {
      return res.status(502).json({
        error: `KAC upstream status ${lastStatus}`,
        detail: lastDetail,
        flights: [],
      });
    }

    const rawItems = raw?.response?.body?.items;
    const list = Array.isArray(rawItems)
      ? rawItems
      : Array.isArray(rawItems?.item)
        ? rawItems.item
        : rawItems?.item
          ? [rawItems.item]
          : [];

    const flights = list
      .filter((it) => {
        const depCode = String(it.depAirportCode || it.airportCode || "").trim().toUpperCase();
        const arrCode = String(it.arrAirportCode || "").trim().toUpperCase();
        const matchesOrigin = !origin || depCode === origin;
        const matchesDest = !arrCode || arrCode === targetDest;
        return matchesOrigin && matchesDest;
      })
      .map((it) => {
        const scheduledTime = String(it.scheduledatetime || it.scheduleDateTime || "")
          .replace(/\D/g, "")
          .slice(-4);
        const estimatedTime = String(it.estimateddatetime || it.estimatedDateTime || "")
          .replace(/\D/g, "")
          .slice(-4);
        const remark = String(it.rmkKor || it.remark || "").trim();
        const io = String(it.io || "").trim().toUpperCase();
        const isDeparted = remark.includes("출발") || (io === "OUT" && Boolean(estimatedTime));
        const actualTakeoffTime = isDeparted ? estimatedTime || scheduledTime : "";

        return {
          flightNumber: String(it.flightid || it.flightId || "").trim().toUpperCase(),
          scheduledTime,
          estimatedTime,
          actualTakeoffTime,
          remark,
          origin: String(it.depAirportCode || origin || "").trim().toUpperCase(),
        };
      });

    return res.status(200).json({ flights });
  } catch (err) {
    return res.status(500).json({
      error: err?.message || "KAC request error",
      flights: [],
    });
  }
}
