export default async function handler(req, res) {
  res.setHeader("Cache-Control", "public, s-maxage=55, stale-while-revalidate=30");

  try {
    const { date = "", dest = "CRK" } = req.query;
    const serviceKey = process.env.ICN_API_KEY;
    if (!serviceKey) {
      return res.status(500).json({ error: "Missing ICN_API_KEY", flights: [] });
    }

    const baseUrl = "https://apis.data.go.kr/B551177/StatusOfPassengerFlightsDeOdp";
    const params = new URLSearchParams({
      type: "json",
      from_time: "0000",
      to_time: "2400",
      airport_code: String(dest || "CRK").toUpperCase(),
      // S: 예정시간 기준 조회 (기본값 E는 변경시간 기준이라 자정을 넘겨 지연된 편이 누락될 수 있음)
      inqtimechcd: "S",
      numOfRows: "100",
      pageNo: "1",
    });
    if (date) {
      params.set("searchday", String(date));
    }

    const decodedOrRawKey = (() => {
      try {
        return decodeURIComponent(serviceKey);
      } catch {
        return serviceKey;
      }
    })();

    const candidates = [
      `${baseUrl}/getPassengerDeparturesDeOdp?serviceKey=${encodeURIComponent(decodedOrRawKey)}&${params.toString()}`,
      `${baseUrl}?serviceKey=${encodeURIComponent(decodedOrRawKey)}&${params.toString()}`,
    ];

    let raw = null;
    for (const endpoint of candidates) {
      const upstream = await fetch(endpoint);
      if (!upstream.ok) continue;
      const text = await upstream.text();
      try {
        const parsed = JSON.parse(text);
        if (parsed?.response?.body) {
          raw = parsed;
          break;
        }
      } catch {
        // JSON이 아니면 다음 후보 시도
      }
    }

    if (!raw) {
      return res.status(502).json({ error: "ICN upstream error or non-JSON response", flights: [] });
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
      .filter(
        (it) =>
          String(it.airportCode || "").toUpperCase() ===
          String(dest || "CRK").toUpperCase()
      )
      .map((it) => {
        const scheduledTime = String(it.scheduleDateTime || "").slice(-4);
        const estimatedTime = String(it.estimatedDateTime || "").slice(-4);
        const remark = String(it.remark || "").trim();
        const actualTakeoffTime =
          remark === "출발" ? estimatedTime || scheduledTime : "";

        return {
          flightNumber: String(it.flightId || "").trim().toUpperCase(),
          scheduledTime,
          estimatedTime,
          actualTakeoffTime,
          remark,
        };
      });

    return res.status(200).json({ flights });
  } catch (err) {
    return res.status(500).json({ error: err.message, flights: [] });
  }
}
