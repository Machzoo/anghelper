export function isWithinWatchWindowKst(now = new Date()) {
  const kst = new Date(now.getTime() + 9 * 60 * 60 * 1000);
  const hour = kst.getUTCHours();
  // 20:00 ~ 01:59 KST (밤 8시 ~ 새벽 2시)
  return hour >= 20 || hour < 2;
}

export function getKstDateString(now = new Date()) {
  const kst = new Date(now.getTime() + 9 * 60 * 60 * 1000);
  const y = kst.getUTCFullYear();
  const m = String(kst.getUTCMonth() + 1).padStart(2, "0");
  const d = String(kst.getUTCDate()).padStart(2, "0");
  return `${y}${m}${d}`;
}

function normalizeFlightCode(code) {
  const clean = String(code || "").replace(/\s+/g, "").trim().toUpperCase();
  const match = /^([A-Z0-9]{2,3})0+(\d+)$/.exec(clean);
  return match ? `${match[1]}${match[2]}` : clean;
}

/**
 * KAC와 ICN 출발편을 기본 목록으로 합치고,
 * ADS-B 실시간 데이터(있을 경우)를 편명 기준으로 병합합니다.
 */
export function mergeDepartureAndAdsbFlights({
  kacFlights = [],
  icnFlights = [],
  adsbFlights = [],
  watchlist = []
}) {
  const byFlightCode = new Map();

  // 1) KAC + ICN 출발편을 기본 목록으로 먼저 적재
  for (const item of [...kacFlights, ...icnFlights]) {
    const code = normalizeFlightCode(
      item.fnumber || item.flightId || item.flightNumber || item.callsign
    );
    if (!code) continue;

    byFlightCode.set(code, {
      ...item,
      fnumber: code,
      airport: String(item.airport || "").trim().toUpperCase(),
      city: String(item.city || item.airportCode || "CRK").trim().toUpperCase(),
      stime: String(item.stime || item.scheduleDateTime || "").trim(),
      etime: String(item.etime || item.estimatedDateTime || "").trim(),
      stattxt: String(item.stattxt || item.remark || "").trim(),
      adsb: null,
      isAirborne: false
    });
  }

  // 2) ADS-B 데이터가 있으면 기존 행에 붙이거나, 목록에 없던 편도 추가
  for (const live of Array.isArray(adsbFlights) ? adsbFlights : []) {
    const code = normalizeFlightCode(
      live.fnumber || live.flightId || live.flightNumber || live.callsign || live.flight
    );
    if (!code) continue;

    const existing = byFlightCode.get(code) || {
      ufid: live.ufid || `ADSB_${code}`,
      fnumber: code,
      airline: live.airline || "",
      airport: String(live.airport || live.origin || "").trim().toUpperCase(),
      boardingKor: live.boardingKor || "",
      arrivedKor: live.arrivedKor || "클락필드/클라크필드",
      city: String(live.city || live.airportCode || live.destination || "CRK").trim().toUpperCase(),
      io: "O",
      flightDate: live.flightDate || getKstDateString(),
      stime: live.stime || live.scheduleDateTime || "",
      etime: live.etime || live.estimatedDateTime || "",
      gate: live.gate || live.gatenumber || "",
      stattxt: live.stattxt || live.remark || "비행중",
      isCancelled: false
    };

    const isAirborne = Boolean(
      live.isAirborne ??
        (typeof live.lat === "number" && typeof live.lon === "number")
    );

    byFlightCode.set(code, {
      ...existing,
      airport: existing.airport || String(live.airport || live.origin || "").trim().toUpperCase(),
      city: existing.city || String(live.city || live.airportCode || live.destination || "CRK").trim().toUpperCase(),
      stattxt: live.stattxt || live.remark || (isAirborne ? "비행중" : existing.stattxt),
      adsb: live,
      isAirborne
    });
  }

  let list = Array.from(byFlightCode.values());

  // 3) watchlist가 지정된 경우에만 필터링 (비어 있으면 전체 유지)
  if (Array.isArray(watchlist) && watchlist.length > 0) {
    const allowed = new Set(watchlist.map(normalizeFlightCode).filter(Boolean));
    list = list.filter((f) => allowed.has(normalizeFlightCode(f.fnumber)));
  }

  list.sort((a, b) => String(a.stime || "").localeCompare(String(b.stime || "")));
  return list;
}

/**
 * KAC, ICN, 그리고 선택적 ADS-B 조회 함수를 받아 통합 목록을 반환합니다.
 * fetchAdsb가 없거나 실패해도 KAC/ICN 목록은 그대로 반환됩니다.
 */
export async function fetchConsolidatedFlights({
  date = getKstDateString(),
  city = "CRK",
  watchlist = [],
  fetchAdsb = null
}) {
  const kacUrl = `/api/kac-departures?date=${encodeURIComponent(date)}&city=${encodeURIComponent(city)}&io=O`;
  const icnUrl = `/api/icn-departures?date=${encodeURIComponent(date)}&city=${encodeURIComponent(city)}`;

  const requests = [
    fetch(kacUrl).then(async (res) => {
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "KAC 조회 오류");
      return data;
    }),
    fetch(icnUrl).then(async (res) => {
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "ICN 조회 오류");
      return data;
    })
  ];

  if (typeof fetchAdsb === "function") {
    requests.push(Promise.resolve().then(() => fetchAdsb({ date, city, watchlist })));
  }

  const [kacSettled, icnSettled, adsbSettled] = await Promise.allSettled(requests);

  const kacFlights =
    kacSettled.status === "fulfilled" && Array.isArray(kacSettled.value?.flights)
      ? kacSettled.value.flights
      : [];

  const icnFlights =
    icnSettled.status === "fulfilled" && Array.isArray(icnSettled.value?.flights)
      ? icnSettled.value.flights
      : [];

  const adsbRaw = adsbSettled?.status === "fulfilled" ? adsbSettled.value : [];
  const adsbFlights = Array.isArray(adsbRaw)
    ? adsbRaw
    : Array.isArray(adsbRaw?.flights)
      ? adsbRaw.flights
      : [];

  const flights = mergeDepartureAndAdsbFlights({
    kacFlights,
    icnFlights,
    adsbFlights,
    watchlist
  });

  return {
    date,
    city,
    flights,
    errors: {
      kac: kacSettled.status === "rejected" ? kacSettled.reason?.message : null,
      icn: icnSettled.status === "rejected" ? icnSettled.reason?.message : null,
      adsb: adsbSettled?.status === "rejected" ? adsbSettled.reason?.message : null
    }
  };
}

export function startWatchlistPolling({
  city = "CRK",
  watchlist = [],
  fetchAdsb = null,
  intervalMs = 60_000,
  onUpdate,
  onSkip
}) {
  let timerId = null;
  let stopped = false;

  async function tick() {
    if (stopped) return;

    if (!isWithinWatchWindowKst()) {
      if (typeof onSkip === "function") {
        onSkip({ reason: "OUTSIDE_WINDOW_20_TO_02_KST", checkedAt: new Date().toISOString() });
      }
      return;
    }

    const result = await fetchConsolidatedFlights({
      date: getKstDateString(),
      city,
      watchlist,
      fetchAdsb
    });

    if (typeof onUpdate === "function") {
      onUpdate(result);
    }
  }

  tick();
  timerId = setInterval(tick, intervalMs);

  return () => {
    stopped = true;
    if (timerId) clearInterval(timerId);
  };
}
