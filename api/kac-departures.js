const DEFAULT_KAC_ORIGINS = ["PUS", "CJJ"];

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

function normalizeKcaRow(row, defaultOrigin) {
  const rawFlightNumber = String(
    row.airFln ?? row.flightId ?? row.fnumber ?? ""
  )
    .replace(/\s+/g, "")
    .trim()
    .toUpperCase();

  const fnumber = normalizeFlightCode(rawFlightNumber);
  const airport = String(row.schAirCode ?? row.airport ?? defaultOrigin ?? "")
    .trim()
    .toUpperCase();
  const city = String(row.schArrvAirCode ?? row.city ?? "")
    .trim()
    .toUpperCase();
  const flightDate = String(row.schDate ?? row.flightDate ?? "").trim();
  const stime = String(row.schStTime ?? row.stime ?? "").trim();
  const etime = String(row.etd ?? row.etime ?? "").trim();
  const actualTakeoffTime = String(row.atd ?? row.actualTakeoffTime ?? "").trim();
  const gate = String(row.gate ?? row.gatenumber ?? "").trim();
  const stattxt = String(row.rmkKor ?? row.rmkEng ?? row.stattxt ?? "").trim();

  return {
    ufid: String(
      row.ufid ?? `${flightDate || ""}${airport}O${rawFlightNumber}`
    ).trim(),
    fnumber,
    rawFlightNumber,
    airline: String(row.airKornm ?? row.airline ?? "").trim(),
    airport,
    boardingKor: String(row.boardingKor ?? airport).trim(),
    arrivedKor: String(row.arrivedKor ?? city).trim(),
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

function buildKcaApiUrl(serviceKey, targetDate, originAirport, targetCity) {
  const baseUrl =
    "https://apis.data.go.kr/B551178/flight-info/getFlightInfo";
  const encodedKey = encodeServiceKey(serviceKey);

  const params = new URLSearchParams({
    type: "json",
    numOfRows: "500",
    pageNo: "1"
  });

  if (targetDate) params.set("schDate", targetDate);
  if (originAirport) params.set("schAirCode", originAirport);
  if (targetCity) params.set("schArrvAirCode", targetCity);

  return `${baseUrl}?serviceKey=${encodedKey}&${params.toString()}`;
}

export default async function handler(req, res) {
  const {
    city = "CRK",
    airport = "",
    flightNumber = "",
    date = ""
  } = req.query || {};

  const serviceKey = String(
    process.env.KCA_API_KEY || process.env.ICN_API_KEY || ""
  ).trim();
  if (!serviceKey) {
    return res.status(500).json({ error: "KCA_API_KEY 환경변수가 설정되지 않았습니다." });
  }

  const targetDate = String(date || "").replace(/\D/g, "") || getKstBusinessDateYmd();
  const targetCity = String(city || "CRK").trim().toUpperCase();
  const targetFlightNumber = String(flightNumber || "").replace(/\s+/g, "").trim().toUpperCase();
  const normalizedTargetFlight = normalizeFlightCode(targetFlightNumber);

  const origins = airport
    ? [String(airport).trim().toUpperCase()]
    : DEFAULT_KAC_ORIGINS;

  try {
    const collected = [];

    for (const origin of origins) {
      const apiUrl = buildKcaApiUrl(serviceKey, targetDate, origin, targetCity);
      const apiRes = await fetch(apiUrl);
      const rawText = await apiRes.text();

      if (!apiRes.ok) {
        continue;
      }

      let data;
      try {
        data = JSON.parse(rawText);
      } catch {
        continue;
      }

      const headerCode = data?.response?.header?.resultCode;
      if (headerCode && headerCode !== "00") {
        continue;
      }

      const rawItems =
        data?.response?.body?.items?.item ??
        data?.response?.body?.items ??
        [];
      const rows = Array.isArray(rawItems) ? rawItems : (rawItems ? [rawItems] : []);

      for (const row of rows) {
        const norm = normalizeKcaRow(row, origin);
        if (targetDate && norm.flightDate && norm.flightDate !== targetDate) continue;
        if (targetCity && norm.city && norm.city !== targetCity) continue;
        if (normalizedTargetFlight && norm.fnumber !== normalizedTargetFlight) continue;
        if (norm.fnumber) {
          collected.push(norm);
        }
      }
    }

    return res.status(200).json({
      date: targetDate,
      airports: origins,
      city: targetCity,
      flights: collected
    });
  } catch (err) {
    return res.status(500).json({ error: err.message || "KAC 조회 실패" });
  }
}
