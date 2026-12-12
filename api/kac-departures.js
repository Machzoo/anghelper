export default async function handler(req, res) {
  const { airport = "CJJ", arrAirport = "CRK", date = "" } = req.query;
  const serviceKey = process.env.KAC_API_KEY;

  if (!serviceKey) {
    return res.status(500).json({ error: "KAC_API_KEY 환경변수가 설정되지 않았습니다." });
  }

  try {
    // 필요 시 공공데이터포털 오퍼레이션 경로(예: `${baseUrl}/...`)로 맞춰주세요.
    const baseUrl = "https://apis.data.go.kr/B551178/flight-status";
    const url = new URL(baseUrl);

    url.searchParams.set("serviceKey", serviceKey);
    url.searchParams.set("schAirCode", String(airport).toUpperCase());
    url.searchParams.set("schArrvAirCode", String(arrAirport).toUpperCase());
    if (date) url.searchParams.set("schDate", String(date));
    url.searchParams.set("numOfRows", "100");
    url.searchParams.set("pageNo", "1");
    url.searchParams.set("returnType", "json");
    url.searchParams.set("_type", "json");

    const apiRes = await fetch(url.toString());
    const rawText = await apiRes.text();

    if (!apiRes.ok) {
      return res.status(apiRes.status).json({
        error: `KAC API HTTP ${apiRes.status}`,
        detail: rawText.slice(0, 300)
      });
    }

    let data;
    try {
      data = JSON.parse(rawText);
    } catch {
      return res.status(502).json({
        error: "JSON 파싱 실패 (XML 또는 포털 응답 포맷 확인 필요)",
        detail: rawText.slice(0, 300)
      });
    }

    const rawItems =
      data?.response?.body?.items?.item ||
      data?.body?.items?.item ||
      data?.items ||
      [];
    const list = Array.isArray(rawItems) ? rawItems : (rawItems ? [rawItems] : []);

    const flights = list.map((row) => {
      const statusText = String(row.rmkKor || row.status || row.stat || "");
      return {
        fnumber: row.airFln || row.flightId || row.fnumber || "",
        masterflight: row.masterFlight || "",
        stime: row.std || row.scheduleDateTime || row.stime || "",
        etime: row.etd || row.estimatedDateTime || row.etime || "",
        atime: row.atd || row.actualDateTime || row.atime || "",
        stattxt: statusText,
        isCancelled: /결항|취소|cancel/i.test(statusText) || row.cnclYn === "Y"
      };
    });

    return res.status(200).json({ flights });
  } catch (err) {
    return res.status(500).json({ error: err.message || "KAC 조회 실패" });
  }
}
