export default async function handler(req, res) {
  res.setHeader("Cache-Control", "public, s-maxage=55, stale-while-revalidate=30");

  try {
    const { date = "", dest = "CRK", airport = "" } = req.query;
    const serviceKey = process.env.KAC_API_KEY || process.env.ICN_API_KEY;
    if (!serviceKey) {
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
    if (date) {
      params.set("searchday", String(date));
    }
    if (origin) {
      params.set("airport_code", origin);
    }

    const decodedOrRawKey = (() => {
      try {
        return decodeURIComponent(serviceKey);
      } catch {
        return serviceKey;
      }
    })();

    const endpoint = `https://apis.data.go.kr/B551178/flight-status/arrival?serviceKey=${encodeURIComponent(
      decodedOrRawKey
    )}&${params.toString()}`;

    const upstream = await fetch(endpoint);
    if (!upstream.ok) {
      return res.status(502).json({ error: `KAC upstream status ${upstream.status}`, flights: [] });
    }

    const raw = await upstream.json();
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
        const depCode = String(it.depAirportCode || "").trim().toUpperCase();
        const arrCode = String(it.arrAirportCode || "").trim().toUpperCase();
        const matchesOrigin = !origin || depCode === origin;
        const matchesDest = arrCode === targetDest;
        return matchesOrigin && matchesDest;
      })
      .map((it) => {
        const scheduledTime = String(it.scheduledatetime || "").replace(/\D/g, "").slice(-4);
        const estimatedTime = String(it.estimateddatetime || "").replace(/\D/g, "").slice(-4);
        const remark = String(it.rmkKor || "").trim();
        const io = String(it.io || "").trim().toUpperCase();

        // 출발 확정 여부: rmkKor이 '출발'이거나(또는 출도착 io가 'OUT'이고 실제/변경시간이 있는 경우)
        const isDeparted = remark.includes("출발") || (io === "OUT" && Boolean(estimatedTime));
        const actualTakeoffTime = isDeparted ? estimatedTime || scheduledTime : "";

        return {
          flightNumber: String(it.flightid || "").trim().toUpperCase(),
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
      cause: err?.cause?.code || err?.cause?.message || null,
      flights: [],
    });
  }
}
