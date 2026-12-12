function getKstTodayYmd() {
  const kst = new Date(Date.now() + 9 * 60 * 60 * 1000);
  const y = kst.getUTCFullYear();
  const m = String(kst.getUTCMonth() + 1).padStart(2, "0");
  const d = String(kst.getUTCDate()).padStart(2, "0");
  return `${y}${m}${d}`;
}

function normalizeFlightRow(row) {
  const fnumber = String(
    row.flightId ?? row.AIR_FLN ?? row.fnumber ?? ""
  ).trim();

  const city = String(
    row.airportCode ?? row.CITY ?? row.city ?? ""
  )
    .trim()
    .toUpperCase();

  const stime = String(
    row.scheduleDateTime ?? row.STD ?? row.stime ?? ""
  ).trim();

  const etime = String(
    row.estimatedDateTime ?? row.ETD ?? row.etime ?? ""
  ).trim();

  const gate = String(row.gate ?? row.GATE ?? "").trim();

  const stattxt = String(
    row.remark ?? row.RMK_KOR ?? row.RMK_ENG ?? ""
  ).trim();

  return {
    ufid: String(row.UFID ?? `${row.scheduleDate || ""}ICNO${fnumber}`).trim(),
    fnumber,
    airline: String(row.airline ?? row.AIRLINE_KOREAN ?? "").trim(),
    airport: "ICN",
    boardingKor: "인천",
    arrivedKor: String(row.airport ?? row.ARRIVED_KOR ?? "").trim(),
    city,
    io: "O",
    flightDate: String(row.scheduleDate ?? row.FLIGHT_DATE ?? "").trim(),
    stime,
    etime,
    gate,
    stattxt,
    isCancelled: /결항|취소|cancel/i.test(stattxt)
  };
}

export default async function handler(req, res) {
  const {
    city = "CRK",
    flightNumber = "",
    date = ""
  } = req.query;

  const serviceKey = process.env.ICN_API_KEY;
  if (!serviceKey) {
    return res.status(500).json({ error: "ICN_API_KEY 환경변수가 설정되지 않았습니다." });
  }

  const targetDate = String(date || "").replace(/\D/g, "") || getKstTodayYmd();
  const targetCity = String(city || "CRK").trim().toUpperCase();
  const targetFlightNumber = String(flightNumber || "").trim().toUpperCase();

  try {
    // 실제 활용신청한 인천공항 오퍼레이션 URL과 쿼리 키에 맞춰 조정하세요.
    const url = new URL(
      "https://apis.data.go.kr/B551177/statusOfPassengerFlights/getPassengerDepartures"
    );
    url.searchParams.set("serviceKey", serviceKey);
    url.searchParams.set("type", "json");
    url.searchParams.set("numOfRows", "200");
    url.searchParams.set("pageNo", "1");

    const apiRes = await fetch(url.toString());
    const rawText = await apiRes.text();

    if (!apiRes.ok) {
      return res.status(apiRes.status).json({
        error: `ICN API HTTP ${apiRes.status}`,
        detail: rawText.slice(0, 300)
      });
    }

    let data;
    try {
      data = JSON.parse(rawText);
    } catch {
      return res.status(500).json({
        error: "ICN API JSON 파싱 실패",
        detail: rawText.slice(0, 300)
      });
    }

    const rawItems =
      data?.response?.body?.items?.item ??
      data?.response?.body?.items ??
      [];
    const rows = Array.isArray(rawItems) ? rawItems : (rawItems ? [rawItems] : []);

    const flights = rows
      .map(normalizeFlightRow)
      .filter((f) => {
        if (targetDate && f.flightDate && f.flightDate !== targetDate) return false;
        if (targetCity && f.city !== targetCity) return false;
        if (targetFlightNumber && f.fnumber.toUpperCase() !== targetFlightNumber) return false;
        return Boolean(f.fnumber);
      });

    return res.status(200).json({
      date: targetDate,
      airport: "ICN",
      city: targetCity,
      flights
    });
  } catch (err) {
    return res.status(500).json({ error: err.message || "ICN 조회 실패" });
  }
}
