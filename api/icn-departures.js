function getKstBusinessDateYmd(now = new Date()) {
  const kstMinus6h = new Date(now.getTime() + (9 - 6) * 60 * 60 * 1000);
  const y = kstMinus6h.getUTCFullYear();
  const m = String(kstMinus6h.getUTCMonth() + 1).padStart(2, "0");
  const d = String(kstMinus6h.getUTCDate()).padStart(2, "0");
  return `${y}${m}${d}`;
}

function normalizeFlightCode(code) {
  const clean = String(code || "").replace(/\s+/g, "").trim().toUpperCase();
  const match = /^([A-Z0-9]{2,3})0+(\d+)$/.exec(clean);
  return match ? `${match[1]}${match[2]}` : clean;
}

function encodeServiceKey(rawKey) {
  const trimmed = String(rawKey || "").trim();
  if (!trimmed) return "";
  return /%[0-9A-Fa-f]{2}/.test(trimmed) ? trimmed : encodeURIComponent(trimmed);
}

function normalizeIcnRow(row) {
  const rawFlightNumber = String(
    row.flightId ?? row.AIR_FLN ?? row.fnumber ?? ""
  )
    .replace(/\s+/g, "")
    .trim()
    .toUpperCase();

  const fnumber = normalizeFlightCode(rawFlightNumber);
  const city = String(row.airportCode ?? row.CITY ?? row.city ?? "")
    .trim()
    .toUpperCase();
  const stime = String(row.scheduleDateTime ?? row.STD ?? row.stime ?? "").trim();
  const etime = String(row.estimatedDateTime ?? row.ETD ?? row.etime ?? "").trim();
  const actualTakeoffTime = String(
    row.actualDateTime ?? row.ATD ?? row.actualTakeoffTime ?? ""
  ).trim();
  const gate = String(row.gatenumber ?? row.gate ?? row.GATE ?? "").trim();
  const stattxt = String(row.remark ?? row.RMK_KOR ?? row.RMK_ENG ?? "").trim();
  const flightDate = String(
    row.scheduleDate ??
      row.FLIGHT_DATE ??
      (stime.length >= 8 ? stime.slice(0, 8) : "")
  ).trim();

  return {
    ufid: String(row.fid ?? row.UFID ?? `${flightDate || ""}ICNO${rawFlightNumber}`).trim(),
    fnumber,
    rawFlightNumber,
    airline: String(row.airline ?? row.AIRLINE_KOREAN ?? "").trim(),
    airport: "ICN",
    boardingKor: "인천",
    arrivedKor: String(row.airport ?? row.ARRIVED_KOR ?? "").trim(),
    city,
    io: "O",
    flightDate,
    stime,
    etime,
    actualTakeoffTime,
    gate,
    stattxt,
    isCancelled: /결항|취소|cancel/i.test(stattxt)
  };
}

function buildIcnApiUrl(serviceKey, targetDate, targetCity, targetFlightNumber) {
  const baseUrl =
    "https://apis.data.go.kr/B551177/StatusOfPassengerFlightsDeOdp/getPassengerDeparturesDeOdp";
  const encodedKey = encodeServiceKey(serviceKey);

  const params = new URLSearchParams({
    type: "json",
    numOfRows: "200",
    pageNo: "1",
    from_time: "0000",
    to_time: "2400",
    inqtimechcd: "E",
    lang: "K"
  });

  if (targetDate) params.set("searchday", targetDate);
  if (targetCity) params.set("airport_code", targetCity);
  if (targetFlightNumber) params.set("flight_id", targetFlightNumber);

  return `${baseUrl}?serviceKey=${encodedKey}&${params.toString()}`;
}

export default async function handler(req, res) {
  const { city = "CRK", flightNumber = "", date = "" } = req.query || {};

  const serviceKey = String(process.env.ICN_API_KEY || "").trim();
  if (!serviceKey) {
    return res.status(500).json({ error: "ICN_API_KEY 환경변수가 설정되지 않았습니다." });
  }

  const targetDate = String(date || "").replace(/\D/g, "") || getKstBusinessDateYmd();
  const targetCity = String(city || "CRK").trim().toUpperCase();
  const targetFlightNumber = String(flightNumber || "").replace(/\s+/g, "").trim().toUpperCase();

  try {
    const apiUrl = buildIcnApiUrl(serviceKey, targetDate, targetCity, targetFlightNumber);
    const apiRes = await fetch(apiUrl);
    const rawText = await apiRes.text();

    if (!apiRes.ok) {
      return res.status(apiRes.status).json({
        error: `ICN API HTTP ${apiRes.status}`,
        detail: rawText.slice(0, 400)
      });
    }

    let data;
    try {
      data = JSON.parse(rawText);
    } catch {
      return res.status(500).json({
        error: "ICN API JSON 파싱 실패",
        detail: rawText.slice(0, 400)
      });
    }

    const headerCode = data?.response?.header?.resultCode;
    if (headerCode && headerCode !== "00") {
      return res.status(400).json({
        error: `ICN API 오류 (${headerCode})`,
        detail: data?.response?.header?.resultMsg || "공공데이터포털 오류"
      });
    }

    const rawItems =
      data?.response?.body?.items?.item ??
      data?.response?.body?.items ??
      [];
    const rows = Array.isArray(rawItems) ? rawItems : (rawItems ? [rawItems] : []);

    const normalizedTargetFlight = normalizeFlightCode(targetFlightNumber);
    const flights = rows
      .map(normalizeIcnRow)
      .filter((f) => {
        if (targetDate && f.flightDate && f.flightDate !== targetDate) return false;
        if (targetCity && f.city && f.city !== targetCity) return false;
        if (normalizedTargetFlight && f.fnumber !== normalizedTargetFlight) return false;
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
