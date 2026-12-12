const CACHE_TTL_MS = 2 * 60 * 1000; // 초기 빠른 표시용 캐시 유효시간(2분)
const CACHE_KEY_PREFIX = "crk_night_watchlist_v1_";

// 야간 출발 시간대 기준(기본 18:00 ~ 23:59, 필요 시 분 단위로 수정 가능)
export const NIGHT_DEPARTURE_WINDOW = {
  startMinutes: 18 * 60, // 18:00
  endMinutes: 23 * 60 + 59 // 23:59
};

export function getKstDateString(now = new Date()) {
  const kst = new Date(now.getTime() + 9 * 60 * 60 * 1000);
  const yyyy = kst.getUTCFullYear();
  const mm = String(kst.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(kst.getUTCDate()).padStart(2, "0");
  return `${yyyy}${mm}${dd}`;
}

function parseHhMmToMinutes(raw) {
  if (!raw) return null;
  const str = String(raw).trim();
  const colon = /(\d{1,2}):(\d{2})/.exec(str);
  if (colon) {
    return Number(colon[1]) * 60 + Number(colon[2]);
  }
  const digits = str.replace(/\D/g, "");
  if (digits.length >= 4) {
    const tail = digits.slice(-4);
    const hh = Number(tail.slice(0, 2));
    const mm = Number(tail.slice(2, 4));
    if (hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59) {
      return hh * 60 + mm;
    }
  }
  return null;
}

export function isNightDepartureTime(rawTime, windowCfg = NIGHT_DEPARTURE_WINDOW) {
  const mins = parseHhMmToMinutes(rawTime);
  if (mins === null) return true; // 시각 파싱 불가 시 누락 방지를 위해 통과
  if (windowCfg.startMinutes <= windowCfg.endMinutes) {
    return mins >= windowCfg.startMinutes && mins <= windowCfg.endMinutes;
  }
  // 자정을 걸치는 구간(예: 21:00 ~ 03:00) 지원
  return mins >= windowCfg.startMinutes || mins <= windowCfg.endMinutes;
}

function normalizeCode(code) {
  return String(code || "").replace(/\s+/g, "").trim().toUpperCase();
}

function canonicalCode(code) {
  const clean = normalizeCode(code);
  const m = /^([A-Z0-9]{2,3})0+(\d+)$/.exec(clean);
  return m ? `${m[1]}${m[2]}` : clean;
}

export function readCachedFlights(dateStr, city = "CRK") {
  try {
    const raw = sessionStorage.getItem(`${CACHE_KEY_PREFIX}${dateStr}_${city}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.flights)) return null;
    if (Date.now() - parsed.savedAt > CACHE_TTL_MS) return null;
    return parsed.flights;
  } catch {
    return null;
  }
}

export function writeCachedFlights(dateStr, city = "CRK", flights = []) {
  try {
    sessionStorage.setItem(
      `${CACHE_KEY_PREFIX}${dateStr}_${city}`,
      JSON.stringify({ savedAt: Date.now(), flights })
    );
  } catch {
    // 스토리지 용량 초과 등 무시
  }
}

/**
 * 대량 출발 목록(수천 건)에서 CRK행·대상편·야간 시간대만 빠르게 추려 반환
 * 실제 프로젝트의 프록시/API 엔드포인트(/api/flights 등)에 맞게 endpoint만 조정하세요.
 */
export async function fetchConsolidatedFlights({
  date,
  city = "CRK",
  watchlist = [],
  endpoint = "/api/flights"
}) {
  const targetSet = new Set((watchlist || []).map(canonicalCode));
  const allowedOrigins = new Set(["ICN", "PUS", "CJJ"]);

  const url = new URL(endpoint, window.location.origin);
  if (date) url.searchParams.set("date", date);
  if (city) url.searchParams.set("city", city);
  url.searchParams.set("timeWindow", "night");

  const response = await fetch(url.toString(), { cache: "no-store" });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }

  const payload = await response.json();
  const rawList = Array.isArray(payload)
    ? payload
    : Array.isArray(payload?.flights)
      ? payload.flights
      : [];

  // 5,000건 중 야간 + CRK/대상편/주요 출발공항만 1차 경량 필터링
  const filtered = [];
  for (let i = 0; i < rawList.length; i += 1) {
    const row = rawList[i];
    if (!row || typeof row !== "object") continue;

    const codeCanon = canonicalCode(row.fnumber || row.flightId || row.code || "");
    const origin = normalizeCode(row.airport || row.originCode || "");
    const dest = normalizeCode(row.city || row.airportCode || row.destCode || "");
    const schedRaw = row.stime || row.scheduleDateTime || row.takeoffTime || "";

    const matchesWatchlist = targetSet.size === 0 || targetSet.has(codeCanon);
    const matchesRoute = dest === normalizeCode(city) || allowedOrigins.has(origin);
    const matchesNight = isNightDepartureTime(schedRaw);

    if (matchesWatchlist && matchesRoute && matchesNight) {
      filtered.push(row);
    }
  }

  if (date) {
    writeCachedFlights(date, city, filtered);
  }

  return { flights: filtered };
}

/**
 * 콜사인 기준 무료 ADS-B 보조 조회(/api/adsb-landing)
 * 착륙/저고도/접근 신호가 잡히면 true 반환, 신호 없음/오류 시 false 반환
 */
export async function checkAdsbLandingSignal(callsign, endpoint = "/api/adsb-landing") {
  const cleanCallsign = normalizeCode(callsign);
  if (!cleanCallsign) return false;

  try {
    const url = new URL(endpoint, window.location.origin);
    url.searchParams.set("callsign", cleanCallsign);

    const res = await fetch(url.toString(), { cache: "no-store" });
    if (!res.ok) return false;

    const data = await res.json();
    if (typeof data?.landed === "boolean") return data.landed;
    if (typeof data?.nearLanding === "boolean") return data.nearLanding;

    // ac 배열 형태 응답 방어 처리
    const ac = Array.isArray(data?.ac) ? data.ac[0] : null;
    if (ac) {
      const altBaro = Number(ac.alt_baro ?? ac.alt_geom ?? NaN);
      const groundSpeed = Number(ac.gs ?? NaN);
      if (Number.isFinite(altBaro) && altBaro <= 2500) return true;
      if (Number.isFinite(groundSpeed) && groundSpeed < 90 && Number.isFinite(altBaro) && altBaro < 5000) {
        return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}
