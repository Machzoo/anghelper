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

function normalizeTime4(val, fallback) {
  const digits = String(val ?? "").replace(/\D/g, "");
  if (!digits) return fallback;
  return digits.slice(-4).padStart(4, "0");
}

function parseLimit(rawLimit) {
  const parsed = Number.parseInt(String(rawLimit ?? "5500"), 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return 5500;
  return Math.min(parsed, 5500);
}

function makeFlightKey(it) {
  return [
    String(it.airFln || "").trim().toUpperCase(),
    String(it.airport || "").trim().toUpperCase(),
    String(it.city || "").trim().toUpperCase(),
    String(it.std || "").trim(),
    String(it.io || "").trim().toUpperCase(),
  ].join("|");
}

async function fetchKacPage({
  keyParam,
  schLineType,
  schIOType,
  originAirport,
  schStTime,
  schEdTime,
  type,
  pageNo,
}) {
  const qs = new URLSearchParams();
  qs.set("schLineType", schLineType);
  qs.set("schIOType", schIOType);
  if (originAirport) {
    qs.set("schAirCode", originAirport);
  }
  qs.set("schStTime", schStTime);
  qs.set("schEdTime", schEdTime);
  qs.set("type", type);
  if (pageNo && pageNo > 1) {
    qs.set("pageNo", String(pageNo));
  }

  const queryStr = qs.toString();
  const baseUrl = "https://apis.data.go.kr/B551178/flight-status/info";
  const endpoint = `${baseUrl}?serviceKey=${keyParam}&${queryStr}`;
  const maskedEndpoint = `${baseUrl}?serviceKey=MASKED&${queryStr}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 7000);

  try {
    const upstream = await fetch(endpoint, { signal: controller.signal });
    const bodyText = await upstream.text();

    let raw = null;
    try {
      raw = JSON.parse(bodyText);
    } catch {
      return {
        ok: false,
        pageNo,
        maskedEndpoint,
        error: "KAC non-JSON response",
        totalCount: 0,
        items: [],
      };
    }

    const cmmMsgHeader = raw?.OpenAPI_ServiceResponse?.cmmMsgHeader || null;
    if (cmmMsgHeader) {
      return {
        ok: false,
        pageNo,
        maskedEndpoint,
        error: cmmMsgHeader.errMsg || "KAC gateway error",
        code: cmmMsgHeader.returnReasonCode || "",
        totalCount: 0,
        items: [],
      };
    }

    const body = raw?.response?.body || {};
    const rawItems = body?.items?.item;
    const items = Array.isArray(rawItems) ? rawItems : rawItems ? [rawItems] : [];

    return {
      ok: true,
      pageNo,
      maskedEndpoint,
      totalCount: Number(body?.totalCount ?? items.length),
      items,
    };
  } catch (err) {
    return {
      ok: false,
      pageNo,
      maskedEndpoint,
      error: err && err.name === "AbortError" ? "KAC fetch timeout" : String(err?.message || err),
      totalCount: 0,
      items: [],
    };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  try {
    const query = req.query || {};
    const keyParam = buildServiceKeyParam(process.env.KAC_API_KEY);
    if (!keyParam) {
      return res.status(500).json({ error: "Missing KAC_API_KEY", flights: [] });
    }

    const searchDate = getEffectiveKacDate(query.date);
    const originAirport = String(query.airport || query.schAirCode || "")
      .trim()
      .toUpperCase();
    const targetCity = String(query.dest || "").trim().toUpperCase();
    const desiredIo = String(query.ioFilter || "ALL").trim().toUpperCase();
    const maxRows = parseLimit(query.numOfRows || query.limit || 5500);
    const watchFlights = new Set(
      String(query.flights || "")
        .split(",")
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean)
    );

    const rawLineType = String(query.schLineType || query.lineType || "I")
      .trim()
      .toUpperCase();
    const rawIOType = String(query.schIOType || "O").trim().toUpperCase();
    const schLineType = rawLineType === "ALL" ? "I" : rawLineType;
    const schIOType = rawIOType === "ALL" ? "O" : rawIOType;
    const schStTime = normalizeTime4(query.schStTime, "2000");
    const schEdTime = normalizeTime4(query.schEdTime, "2359");
    const type = String(query.type || "json").trim() || "json";

    const firstPage = await fetchKacPage({
      keyParam,
      schLineType,
      schIOType,
      originAirport,
      schStTime,
      schEdTime,
      type,
      pageNo: 1,
    });

    if (!firstPage.ok) {
      return res.status(502).json({
        error: firstPage.error || "KAC fetch failed",
        searchDate,
        schStTime,
        schEdTime,
        totalCount: 0,
        fetchedCount: 0,
        maxRows,
        flights: [],
        ...(query.debug === "1" ? { maskedEndpoint: firstPage.maskedEndpoint } : {}),
      });
    }

    const reportedTotal = Number(firstPage.totalCount || firstPage.items.length);
    const pageSize = firstPage.items.length || 10;

    // query.pages로 페이지 수를 직접 지정하거나, totalCount 기준으로 필요한 만큼 병렬 요청
    const requestedPages = Number.parseInt(String(query.pages || ""), 10);
    const maxPagesByRows = Math.ceil(maxRows / pageSize);
    const pagesByTotal = reportedTotal > 0 ? Math.ceil(Math.min(reportedTotal, maxRows) / pageSize) : 1;
    const targetPageCount = Number.isFinite(requestedPages) && requestedPages > 0
      ? Math.min(requestedPages, maxPagesByRows, 25)
      : Math.min(pagesByTotal, maxPagesByRows, 25);

    const extraPages = [];
    for (let p = 2; p <= targetPageCount; p += 1) {
      extraPages.push(p);
    }

    const allPages = [firstPage];
    if (extraPages.length > 0) {
      const rest = await Promise.all(
        extraPages.map((p) =>
          fetchKacPage({
            keyParam,
            schLineType,
            schIOType,
            originAirport,
            schStTime,
            schEdTime,
            type,
            pageNo: p,
          })
        )
      );
      allPages.push(...rest);
    }

    const collected = [];
    const seen = new Set();

    for (const pg of allPages) {
      if (!pg.ok) continue;
      for (const item of pg.items) {
        if (collected.length >= maxRows) break;
        const key = makeFlightKey(item);
        if (!seen.has(key)) {
          seen.add(key);
          collected.push(item);
        }
      }
    }

    const skipCounts = { flight: 0, airport: 0, city: 0, io: 0 };

    const flights = collected
      .filter((it) => {
        const flightNumber = String(it.airFln || "").trim().toUpperCase();
        const depAirport = String(it.airport || "").trim().toUpperCase();
        const otherCity = String(it.city || "").trim().toUpperCase();
        const io = String(it.io || "").trim().toUpperCase();

        if (watchFlights.size > 0 && !watchFlights.has(flightNumber)) {
          skipCounts.flight += 1;
          return false;
        }
        if (originAirport && depAirport !== originAirport) {
          skipCounts.airport += 1;
          return false;
        }
        if (targetCity && otherCity !== targetCity) {
          skipCounts.city += 1;
          return false;
        }
        if (desiredIo && desiredIo !== "ALL" && io !== desiredIo) {
          skipCounts.io += 1;
          return false;
        }

        return true;
      })
      .map((it) => {
        const scheduledTime = normalizeTime4(it.std, "");
        const estimatedTime = normalizeTime4(it.etd, "");
        const remarkKor = String(it.rmkKor || "").trim();
        const remarkEng = String(it.rmkEng || "").trim().toUpperCase();
        const io = String(it.io || "").trim().toUpperCase();
        const isDeparted = remarkKor.includes("출발") || remarkEng.includes("DEPARTED");
        const actualTakeoffTime = isDeparted ? estimatedTime || scheduledTime : "";

        return {
          flightNumber: String(it.airFln || "").trim().toUpperCase(),
          flightDate: searchDate,
          airline: String(it.airlineKorean || "").trim(),
          airlineEng: String(it.airlineEnglish || "").trim(),
          origin: String(it.airport || "").trim().toUpperCase(),
          boardingKor: String(it.boardingKor || "").trim(),
          city: String(it.city || "").trim().toUpperCase(),
          arrivedKor: String(it.arrivedKor || "").trim(),
          io,
          line: String(it.line || "").trim(),
          gate: it.gate !== null && it.gate !== undefined ? String(it.gate).trim() : "",
          scheduledTime,
          estimatedTime,
          actualTakeoffTime,
          isDeparted,
          remark: remarkKor,
          remarkEng,
        };
      });

    return res.status(200).json({
      searchDate,
      schStTime,
      schEdTime,
      totalCount: reportedTotal,
      fetchedCount: collected.length,
      pagesRequested: targetPageCount,
      maxRows,
      flights,
      ...(query.debug === "1"
        ? {
            maskedEndpoint: firstPage.maskedEndpoint,
            pageCounts: allPages.map((p) => ({
              pageNo: p.pageNo,
              ok: p.ok,
              count: p.items.length,
              error: p.error || null,
            })),
            skipCounts,
          }
        : {}),
    });
  } catch (err) {
    return res.status(500).json({
      error: err && err.message ? err.message : String(err),
      flights: [],
    });
  }
};
