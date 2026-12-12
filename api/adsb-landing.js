export default async function handler(req, res) {
  res.setHeader("Cache-Control", "public, s-maxage=170, stale-while-revalidate=30");

  try {
    const callsign = String(req.query.callsign || "").trim().toUpperCase();
    if (!callsign) {
      return res.status(400).json({ landed: false, error: "callsign required" });
    }

    // ICAO 콜사인 우선 조회 (adsb.lol -> adsb.fi 순 폴백)
    const endpoints = [
      `https://api.adsb.lol/v2/callsign/${encodeURIComponent(callsign)}`,
      `https://api.adsb.fi/v2/callsign/${encodeURIComponent(callsign)}`,
    ];

    for (const endpoint of endpoints) {
      const upstream = await fetch(endpoint, {
        headers: { "User-Agent": "CRK-Watchlist/1.0" },
      });
      if (!upstream.ok) continue;

      const data = await upstream.json();
      const acList = Array.isArray(data?.ac) ? data.ac : [];
      if (acList.length === 0) continue;

      const ac = acList[0];
      const altBaro = ac.alt_baro;
      const gs = Number(ac.gs ?? 0);

      // 지상 판정: 고도 "ground" 또는 500ft 이하 & 지상속도 60kt 미만
      const isGround =
        altBaro === "ground" ||
        (typeof altBaro === "number" && altBaro <= 500 && gs < 60);

      if (isGround) {
        return res.status(200).json({ landed: true, callsign, source: endpoint });
      }
      return res.status(200).json({ landed: false, callsign, source: endpoint });
    }

    return res.status(200).json({ landed: false, callsign, reason: "no_signal" });
  } catch (err) {
    return res.status(500).json({ landed: false, error: err.message });
  }
}
