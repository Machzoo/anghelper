function getEffectiveKacDate(requestedDate = "", now = new Date()) {
  const cleaned = String(requestedDate || "").replace(/\D/g, "").trim();
  if (/^\d{8}$/.test(cleaned)) {
    return cleaned;
  }

  const utcMs = now.getTime() + now.getTimezoneOffset() * 60000;
  const kst = new Date(utcMs + 9 * 3600 * 1000);
  if (kst.getHours() < 6) {
    kst.setDate(kst.getDate() - 1);
  }

  const yyyy = kst.getFullYear();
  const mm = String(kst.getMonth() + 1).padStart(2, "0");
  const dd = String(kst.getDate()).padStart(2, "0");
  return `${yyyy}${mm}${dd}`;
}

function buildServiceKeyParam(rawKey) {
  const trimmed = String(rawKey || "").trim();
  if (!trimmed) return "";
  if (/%[0-9A-Fa-f]{2}/.test(trimmed)) {
    return trimmed;
  }
  return encodeURIComponent(trimmed);
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  try {
    const query = req.query || {};
    const {
      date = "",
      airport = "",
      ioFilter = "ALL",
      lineType = "",
      schStTime = "",
      schEdTime = "",
      numOfRows = "500",
      pageNo = "1",
      debug = "",
    } = query;

    const keyParam = buildServiceKeyParam(process.env.KAC_API_KEY);
    if (!keyParam) {
      return res.status(500).json({ error: "Missing KAC_API_KEY", flights: [] });
    }

    const searchDate = getEffectiveKacDate(date);
    const originAirport = String(airport || "").trim().toUpperCase();
    const desiredIo = String(ioFilter || "").trim().toUpperCase();
    const desiredLineType = String(lineType || "").trim().toUpperCase();

    const qs = new URLSearchParams({
      type: "json",
      numOfRows: String(numOfRows || "500"),
      pageNo: String(pageNo || "1"),
    });

    if (originAirport) qs.set("schAirCode", originAirport);
    if (desiredIo && desiredIo !== "ALL") qs.set("schIOType", desiredIo);
    if (desiredLineType && desiredLineType !== "ALL") qs.set("schLineType", desiredLineType);
    if (schStTime) qs.set("schStTime", String(schStTime).replace(/\D/g, "").slice(0, 4));
    if (schEdTime) qs.set("schEdTime", String(schEdTime).replace(/\D/g, "").slice(0, 4));

    const queryStr = qs.toString();
    const endpoint = `https://apis.data.go.kr/B551178/flight-status/info?serviceKey=${keyParam}&${queryStr}`;
    const maskedEndpoint = `https://apis.data.go.kr/B551178/flight-status/info?serviceKey=MASKED&${queryStr}`;

    const upstream = await fetch(endpoint);
    const upstreamStatus = upstream.status;
    const bodyText = await upstream.text();

    return res.status(200).json({
      searchDate,
      upstreamStatus,
      maskedEndpoint,
      bodyPreview: bodyText.slice(0, 1000),
      debug: debug === "1",
      flights: [],
    });
  } catch (err) {
    return res.status(500).json({
      error: err && err.message ? err.message : String(err),
      stack: err && err.stack ? err.stack.split("\n").slice(0, 4) : [],
      flights: [],
    });
  }
};
