export default async function handler(req, res) {
  res.setHeader("Cache-Control", "public, s-maxage=55, stale-while-revalidate=30");

  try {
    const { date = "", dest = "CRK", airport = "PUS" } = req.query;
    const serviceKey = process.env.KAC_API_KEY;
    if (!serviceKey) {
      return res.status(500).json({ error: "Missing KAC_API_KEY", flights: [] });
    }

    const url = new URL(
      "https://openapi.airport.co.kr/service/rest/FlightStatusList/getFlightStatusList"
    );
    url.searchParams.set("serviceKey", serviceKey);
    url.searchParams.set("_type", "json");
    url.searchParams.set("schDeptCityCode", String(airport).toUpperCase());
    url.searchParams.set("schArrvCityCode", String(dest).toUpperCase());
    if (date) url.searchParams.set("schDate", date);

    const upstream = await fetch(url.toString());
    if (!upstream.ok) {
      return res.status(502).json({ error: "KAC upstream error", flights: [] });
    }

    const raw = await upstream.json();
    const rawItems = raw?.response?.body?.items?.item;
    const items = Array.isArray(rawItems) ? rawItems : rawItems ? [rawItems] : [];

    const flights = items.map((it) => ({
      flightNumber: String(it.airFln || "").trim().toUpperCase(),
      scheduledTime: String(it.std || "").padStart(4, "0").slice(0, 4),
      estimatedTime: String(it.etd || "").padStart(4, "0").slice(0, 4),
      actualTakeoffTime: String(it.atd || "").padStart(4, "0").slice(0, 4),
    }));

    return res.status(200).json({ flights });
  } catch (err) {
    return res.status(500).json({ error: err.message, flights: [] });
  }
}
