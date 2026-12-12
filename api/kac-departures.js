function getKstTodayYmd() {
  const kst = new Date(Date.now() + 9 * 60 * 60 * 1000);
  const y = kst.getUTCFullYear();
  const m = String(kst.getUTCMonth() + 1).padStart(2, "0");
  const d = String(kst.getUTCDate()).padStart(2, "0");
  return `${y}${m}${d}`;
}

async function fetchKacPage({ serviceKey, pageNo, numOfRows = 100 }) {
  const url = new URL("https://apis.data.go.kr/B551178/flight-status/detail");
  url.searchParams.set("serviceKey", serviceKey);
  url.searchParams.set("pageNo", String(pageNo));
  url.searchParams.set("numOfRows", String(numOfRows));
  url.searchParams.set("type", "json");

  const apiRes = await fetch(url.toString());
  const rawText = await apiRes.text();

  if (!apiRes.ok) {
    throw new Error(`KAC API HTTP ${apiRes.status} (page ${pageNo}): ${rawText.slice(0, 200)}`);
  }

  let data;
  try {
    data = JSON.parse(rawText);
  } catch {
    throw new Error(`JSON 파싱 실패 (page ${pageNo}): ${rawText.slice(0, 200)}`);
  }

  const resultCode =
    data?.response?.header?.resultCode ??
    data?.header?.resultCode ??
    null;
  const resultMsg =
    data?.response?.header?.resultMsg ??
    data?.header?.resultMsg ??
    "";

  if (resultCode && String(resultCode) !== "00" && String(resultCode) !== "0") {
    throw new Error(`KAC API 오류 (${resultCode}): ${resultMsg}`);
  }

  const body = data?.response?.body ?? data?.body ?? {};
  const totalCount = Number(body?.totalCount ?? 0);
  const rawItems = body?.items?.item ?? data?.items ?? [];
  const rows = Array.isArray(rawItems) ? rawItems : (rawItems ? [rawItems] : []);

  return { pageNo, rows, totalCount };
}

export default async function handler(req, res) {
  const {
    airport = "",
    city = "CRK",
    arrAirport = "",
    flightNumber = "",
    date = "",
    io = "O",
    maxPages = "51",
    concurrency = "6"
  } = req.query;

  const serviceKey = process.env.KAC_API_KEY;
  if (!serviceKey) {
    return res.status(500).json({ error: "KAC_API_KEY 환경변수가 설정되지 않았습니다." });
  }

  const targetDate = String(date || "").replace(/\D/g, "") || getKstTodayYmd();
  const targetCity = String(city || arrAirport || "CRK").trim().toUpperCase();
  const targetFlightNumber = String(flightNumber || "").trim().toUpperCase();
  const targetIo = String(io || "O").toUpperCase();
  const pageLimit = Math.max(1, Math.min(60, Number(maxPages) || 51));
  const batchSize = Math.max(1, Math.min(10, Number(concurrency) || 6));

  const allowedAirports = airport
    ? String(airport)
        .toUpperCase()
        .split(",")
        .map((s) => s.trim())
        .filter((code) => code === "CJJ" || code === "PUS")
    : ["CJJ", "PUS"];

  try {
    const firstPage = await fetchKacPage({ serviceKey, pageNo: 1, numOfRows: 100 });
    const totalCount = firstPage.totalCount || 0;
    const totalPagesNeeded = totalCount > 0 ? Math.ceil(totalCount / 100) : pageLimit;
    const finalPageLimit = Math.min(pageLimit, totalPagesNeeded);

    const allRows = [...firstPage.rows];

    for (let startPage = 2; startPage <= finalPageLimit; startPage += batchSize) {
      const endPage = Math.min(finalPageLimit, startPage + batchSize - 1);
      const pageNumbers = [];
      for (let p = startPage; p <= endPage; p += 1) {
        pageNumbers.push(p);
      }

      const results = await Promise.all(
        pageNumbers.map((pageNo) => fetchKacPage({ serviceKey, pageNo, numOfRows: 100 }))
      );

      for (const item of results) {
        if (item.rows.length > 0) {
          allRows.push(...item.rows);
        }
      }
    }

    const seen = new Set();

    const flights = allRows
      .map((row) => {
        const statusText = String(row.RMK_KOR ?? row.RMK_ENG ?? "").trim();

        return {
          ufid: String(row.UFID ?? "").trim(),
          fnumber: String(row.AIR_FLN ?? "").trim(),
          airline: String(row.AIRLINE_KOREAN ?? row.AIRLINE_ENGLISH ?? "").trim(),
          airport: String(row.AIRPORT ?? "").trim(),
          boardingKor: String(row.BOARDING_KOR ?? "").trim(),
          arrivedKor: String(row.ARRIVED_KOR ?? "").trim(),
          city: String(row.CITY ?? "").trim(),
          io: String(row.IO ?? "").trim(),
          flightDate: String(row.FLIGHT_DATE ?? "").trim(),
          stime: String(row.STD ?? "").trim(),
          etime: String(row.ETD ?? "").trim(),
          gate: String(row.GATE ?? "").trim(),
          stattxt: statusText,
          isCancelled: /결항|취소|cancel/i.test(statusText)
        };
      })
      .filter((f) => {
        if (targetIo !== "ALL" && f.io !== targetIo) return false;
        if (allowedAirports.length > 0 && !allowedAirports.includes(f.airport)) return false;
        if (f.flightDate !== targetDate) return false;
        if (targetCity && f.city !== targetCity) return false;
        if (targetFlightNumber && f.fnumber.toUpperCase() !== targetFlightNumber) return false;

        const dedupKey = f.ufid || `${f.flightDate}|${f.airport}|${f.io}|${f.fnumber}|${f.stime}`;
        if (seen.has(dedupKey)) return false;
        seen.add(dedupKey);
        return true;
      });

    return res.status(200).json({
      date: targetDate,
      airports: allowedAirports,
      city: targetCity,
      totalCount,
      fetchedRawCount: allRows.length,
      flights
    });
  } catch (err) {
    return res.status(500).json({ error: err.message || "KAC 조회 실패" });
  }
}
