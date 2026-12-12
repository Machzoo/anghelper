export default async function handler(req, res) {
  const { airport = "CJJ", arrAirport = "CRK", date = "" } = req.query;
  const serviceKey = process.env.KAC_API_KEY;

  if (!serviceKey) {
    return res.status(500).json({ error: "KAC_API_KEY 환경변수가 설정되지 않았습니다." });
  }

  try {
    const url = new URL("https://apis.data.go.kr/B551178/flight-status/detail");
    url.searchParams.set("serviceKey", serviceKey);
    url.searchParams.set("pageNo", "1");
    url.searchParams.set("numOfRows", "100");
    url.searchParams.set("type", "json");

    // 공공데이터포털 명세의 실제 조회 파라미터명에 맞춰 필요 시 조정하세요.
    if (airport) url.searchParams.set("schAirCode", String(airport).toUpperCase());
    if (arrAirport) url.searchParams.set("schArrvAirCode", String(arrAirport).toUpperCase());
    if (date) url.searchParams.set("schDate", String(date));

    const apiRes = await fetch(url.toString());
    const rawText = await apiRes.text();

    if (!apiRes.ok) {
      return res.status(apiRes.status).json({
        error: `KAC API HTTP ${apiRes.status}`,
        requestUrl: url.toString().replace(serviceKey, "REDACTED"),
        detail: rawText.slice(0, 500)
      });
    }

    let data;
    try {
      data = JSON.parse(rawText);
    } catch {
      return res.status(502).json({
        error: "JSON 파싱 실패 (XML 또는 기타 응답 확인 필요)",
        requestUrl: url.toString().replace(serviceKey, "REDACTED"),
        detail: rawText.slice(0, 500)
      });
    }

    // 포털 응답 header 에러 체크
    const resultCode =
      data?.response?.header?.resultCode ??
      data?.header?.resultCode ??
      null;
    const resultMsg =
      data?.response?.header?.resultMsg ??
      data?.header?.resultMsg ??
      "";

    if (resultCode && String(resultCode) !== "00" && String(resultCode) !== "0") {
      return res.status(502).json({
        error: `KAC API 오류 (${resultCode})`,
        message: resultMsg,
        raw: data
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

    return res.status(200).json({
      flights,
      sampleRaw: list[0] || null
    });
  } catch (err) {
    return res.status(500).json({ error: err.message || "KAC 조회 실패" });
  }
}
