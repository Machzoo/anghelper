export function isWithinWatchWindowKst(now = new Date()) {
  const kst = new Date(now.getTime() + 9 * 60 * 60 * 1000);
  const hour = kst.getUTCHours();
  // 20:00 ~ 01:59 KST (새벽 2시 전까지 6시간 구간)
  return hour >= 20 || hour < 2;
}

export function getKstDateString(now = new Date()) {
  const kst = new Date(now.getTime() + 9 * 60 * 60 * 1000);
  const y = kst.getUTCFullYear();
  const m = String(kst.getUTCMonth() + 1).padStart(2, "0");
  const d = String(kst.getUTCDate()).padStart(2, "0");
  return `${y}${m}${d}`;
}

export async function fetchConsolidatedFlights({
  date = getKstDateString(),
  city = "CRK",
  watchlist = []
}) {
  const kacUrl = `/api/kac-departures?date=${encodeURIComponent(date)}&city=${encodeURIComponent(city)}&io=O`;
  const icnUrl = `/api/icn-departures?date=${encodeURIComponent(date)}&city=${encodeURIComponent(city)}`;

  const [kacSettled, icnSettled] = await Promise.allSettled([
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
  ]);

  const kacFlights =
    kacSettled.status === "fulfilled" && Array.isArray(kacSettled.value?.flights)
      ? kacSettled.value.flights
      : [];

  const icnFlights =
    icnSettled.status === "fulfilled" && Array.isArray(icnSettled.value?.flights)
      ? icnSettled.value.flights
      : [];

  const mergedMap = new Map();
  for (const flight of [...kacFlights, ...icnFlights]) {
    const key =
      flight.ufid ||
      `${flight.flightDate || date}|${flight.airport}|${flight.fnumber}|${flight.stime}`;
    if (!mergedMap.has(key)) {
      mergedMap.set(key, flight);
    }
  }

  let flights = Array.from(mergedMap.values());

  if (Array.isArray(watchlist) && watchlist.length > 0) {
    const allowed = new Set(
      watchlist.map((code) => String(code).trim().toUpperCase())
    );
    flights = flights.filter((f) =>
      allowed.has(String(f.fnumber || "").trim().toUpperCase())
    );
  }

  flights.sort((a, b) => String(a.stime || "").localeCompare(String(b.stime || "")));

  return {
    date,
    city,
    flights,
    errors: {
      kac: kacSettled.status === "rejected" ? kacSettled.reason?.message : null,
      icn: icnSettled.status === "rejected" ? icnSettled.reason?.message : null
    }
  };
}

export function startWatchlistPolling({
  city = "CRK",
  watchlist = [],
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
      watchlist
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
