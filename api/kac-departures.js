function getKstTodayYmd() {
  const kst = new Date(Date.now() + 9 * 60 * 60 * 1000);
  const y = kst.getUTCFullYear();
  const m = String(kst.getUTCMonth() + 1).padStart(2, "0");
  const d = String(kst.getUTCDate()).padStart(2, "0");
  return `${y}${m}${d}`;
}

async function fetchKacPage({ serviceKey, airportCode, arrAirport, targetDate, pageNo }) {
  const url = new URL("https://apis.data.go.kr/B551178/flight-status/detail");
  url.searchParams.set("serviceKey", serviceKey);
  url.searchParams.set("pageNo", String(pageNo));
  url.searchParams.set("numOfRows", "100");
  url.searchParams.set("type", "json");
  url.searchParams.set("schDate", targetDate);
  if (airportCode) url.searchParams.set("schAirCode", airportCode);
  if (arrAirport) url.searchParams.set("schArrvAirCode", arrAirport);

  const apiRes = await fetch(url.toString());
  const rawText = await apiRes.text();

  if (!apiRes.ok) {
    throw new Error(`KAC API HTTP ${apiRes.status} (${airportCode}): ${rawText.slice(0, 300)}`);
  }

  let data;
  try {
    data = JSON.parse(rawText);
  } catch {
    throw new Error(`JSON 파싱 실패 (${airportCode}): ${rawText.slice(0, 300)}`);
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
    throw new Error(`KAC API 오류 (${airportCode} / ${resultCode}): ${resultMsg}`);
  }

  const body = data?.response?.body ?? data?.body ?? {};
  const totalCount = Number(body?.totalCount ?? 0);
  const rawItems = body?.items?.item ?? data?.items ?? [];
  const rows = Array.isArray(rawItems) ? rawItems : (rawItems ? [rawItems] : []);

  return { rows, totalCount };
}

async function fetchKacByAirport({ serviceKey, airportCode, arrAirport, targetDate, maxPages = 10 }) {
  const all = [];
  for (let pageNo = 1; pageNo <= maxPages; pageNo += 1) {
    const { rows, totalCount } = await fetchKacPage({
      serviceKey,
      airportCode,
      arrAirport,
      targetDate,
      pageNo
    });
    if (rows.length === 0) break;
    all.push(...rows);
    if (rows.length < 100) break;
    if (totalCount > 0 && all.length >= totalCount) break;
  }
  return all;
}

export default async function handler(req, res) {
  const {
    airport = "",
    arrAirport = "",
    date = "",
    io = "O"
  } = req.query;
  const serviceKey = process.env.KAC_API_KEY;

  if (!serviceKey) {
    return res.status(500).json({ error: "KAC_API_KEY 환경변수가 설정되지 않았습니다." });
  }

  const targetDate = String(date || "").replace(/\D/g, "") || getKstTodayYmd();
  const targetArrAirport = String(arrAirport || "").trim().toUpperCase();

  const allowedAirports = airport
    ? String(airport)
        .toUpperCase()
        .split(",")
        .map((s) => s.trim())
        .filter((code) => code === "CJJ" || code === "PUS")
    : ["CJJ", "PUS"];

  if (allowedAirports.length === 0) {
    return res.status(200).json({ date: targetDate, airports: [], flights: [] });
  }

  try {
    const batches = await Promise.all(
      allowedAirports.map((code) =>
        fetchKacByAirport({
          serviceKey,
          airportCode: code,
          arrAirport: targetArrAirport,
          targetDate,
          maxPages: 10
        })
      )
    );

    const mergedRaw = batches.flat();
    const targetIo = String(io || "O").toUpperCase();

    const flights = mergedRaw
      .map((row) => {
        const statusText = String(
          row.RMK_KOR ?? row.rmkKor ?? row.RMK_ENG ?? row.status ?? ""
        ).trim();

        return {
          fnumber: String(row.AIR_FLN ?? row.airFln ?? row.fnumber ?? "").trim(),
          masterflight: String(row.MASTER_FLIGHT ?? row.masterFlight ?? "").trim(),
          airline: String(row.AIRLINE_KOREAN ?? row.AIRLINE_ENGLISH ?? "").trim(),
          airport: String(row.AIRPORT ?? "").trim(),
          city: String(row.CITY ?? "").trim(),
          io: String(row.IO ?? "").trim(),
          flightDate: String(row.FLIGHT_DATE ?? "").trim(),
          stime: String(row.STD ?? row.std ?? row.stime ?? "").trim(),
          etime: String(row.ETD ?? row.etd ?? row.etime ?? "").trim(),
          atime: String(row.ATD ?? row.atd ?? row.atime ?? "").trim(),
          stattxt: statusText,
          isCancelled: /결항|취소|cancel/i.test(statusText)
        };
      })
      .filter((f) => {
        if (targetIo !== "ALL" && f.io !== targetIo) return false;
        if (!allowedAirports.includes(f.airport)) return false;
        if (f.flightDate !== targetDate) return false;
        if (targetArrAirport && f.city !== targetArrAirport) return false;
        return true;
      });

    return res.status(200).json({
      date: targetDate,
      airports: allowedAirports,
      fetchedRawCount: mergedRaw.length,
      flights
    });
  } catch (err) {
    return res.status(500).json({ error: err.message || "KAC 조회 실패" });
  }
}
