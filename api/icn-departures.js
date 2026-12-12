export default async function handler(req, res) {
  // 20:00~24:00 1분 주기, 그 외 10분 주기에 맞춰 엣지 캐시 TTL 설정
  res.setHeader("Cache-Control", "public, s-maxage=55, stale-while-revalidate=30");

  try {
    const { date = "", dest = "CRK" } = req.query;
    const serviceKey = process.env.ICN_API_KEY;
    if (!serviceKey) {
      return res.status(500).json({ error: "Missing ICN_API_KEY", flights: [] });
    }

    const url = new URL(
      "https://apis.data.go.kr/B551177/statusOfPassengerFlightsDSOdp/getPassengerDeparturesDSOdp"
    );
    url.searchParams.set("serviceKey", serviceKey);
    url.searchParams.set("type", "json");
    if (date) url.searchParams.set("searchDate", date);

    const upstream = await fetch(url.toString());
    if (!upstream.ok) {
      return res.status(502).json({ error: "ICN upstream error", flights: [] });
    }

    const raw = await upstream.json();
    const items = raw?.response?.body?.items || [];

    const flights = items
      .filter((it) => String(it.airportCode || it.airport || "").toUpperCase() === String(dest).toUpperCase())
      .map((it) => ({
        flightNumber: String(it.flightId || "").trim().toUpperCase(),
        scheduledTime: String(it.scheduleDateTime || "").slice(-4),
        estimatedTime: String(it.estimatedDateTime || "").slice(-4),
        actualTakeoffTime: String(it.actualDateTime || "").slice(-4),
      }));

    return res.status(200).json({ flights });
  } catch (err) {
    return res.status(500).json({ error: err.message, flights: [] });
  }
}
