// api/flight-status.js (Vercel Serverless Function)
const POLL_CACHE_MS = 3 * 60 * 1000;
const CRK_COORDS = { lat: 15.1859, lon: 120.5600 };
const CRK_LANDING_RADIUS_KM = 20;

const ORIGIN_COORDS = {
  ICN: { lat: 37.4602, lon: 126.4407 },
  CJJ: { lat: 36.7166, lon: 127.4991 },
  PUS: { lat: 35.1795, lon: 128.9382 }
};

const memoryCache = new Map();

function distanceKm(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function getNextTakeoffMs(takeoffTimeStr, fromMs = Date.now()) {
  const match = /(\d{1,2}):(\d{2})/.exec(String(takeoffTimeStr || "").trim());
  if (!match) {
    return fromMs + 12 * 60 * 60 * 1000;
  }

  const nextDay = new Date(fromMs);
  nextDay.setDate(nextDay.getDate() + 1);
  nextDay.setHours(Number(match[1]), Number(match[2]), 0, 0);

  while (nextDay.getTime() <= fromMs) {
    nextDay.setDate(nextDay.getDate() + 1);
  }
  return nextDay.getTime();
}

function normalizeAircraft(ac, source, originCode = "") {
  if (!ac || typeof ac !== "object") return null;
  const lat = typeof ac.lat === "number" && Number.isFinite(ac.lat) ? ac.lat : null;
  const lon = typeof ac.lon === "number" && Number.isFinite(ac.lon) ? ac.lon : null;
  const hex = String(ac.hex || "").trim().toLowerCase();
  const callsign = String(ac.flight || "").replace(/\s+/g, "").toUpperCase();

  const altBaro = ac.alt_baro;
  const isGroundAlt = altBaro === "ground";
  const altFeet = typeof altBaro === "number"
    ? altBaro
    : (typeof ac.alt_geom === "number" ? ac.alt_geom : null);
  const speedKt = typeof ac.gs === "number" ? ac.gs : null;

  const isAirborne =
    !isGroundAlt &&
    lat !== null &&
    lon !== null &&
    ((speedKt !== null && speedKt > 35) || (altFeet !== null && altFeet > 300));

  const origin = ORIGIN_COORDS[String(originCode || "").toUpperCase()];
  const distFromOriginKm =
    origin && lat !== null && lon !== null
      ? distanceKm(lat, lon, origin.lat, origin.lon)
      : null;

  // 활주로 이동·택싱 오탐을 줄이기 위해 이륙 속도(130kt+), 고도(1,000ft+), 출발공항 반경(12km+) 이탈 중 하나 이상 충족 시 이륙 확정
  const isTakeoffConfirmed = Boolean(
    !isGroundAlt &&
    lat !== null &&
    lon !== null &&
    (
      (typeof speedKt === "number" && speedKt >= 130) ||
      (typeof altFeet === "number" && altFeet >= 1000) ||
      (typeof distFromOriginKm === "number" && distFromOriginKm >= 12 && isAirborne)
    )
  );

  const distToCrkKm =
    lat !== null && lon !== null
      ? distanceKm(lat, lon, CRK_COORDS.lat, CRK_COORDS.lon)
      : null;

  const isLandedAtCrk = Boolean(
    distToCrkKm !== null &&
    distToCrkKm <= CRK_LANDING_RADIUS_KM &&
    !isAirborne &&
    !isTakeoffConfirmed
  );

  return {
    source,
    icao24: hex,
    callsign,
    lat,
    lon,
    heading: typeof ac.track === "number" ? ac.track : null,
    altMeters: altFeet !== null ? altFeet * 0.3048 : null,
    speedKmh: speedKt !== null ? speedKt * 1.852 : null,
    altFeet,
    speedKt,
    distFromOriginKm,
    distToCrkKm,
    isAirborne,
    isTakeoffConfirmed,
    takeoffConfirmed: isTakeoffConfirmed,
    isLandedAtCrk,
    rawGround: isGroundAlt
  };
}

async function fetchWithTimeout(url, timeoutMs = 3500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      signal: controller.signal,
      headers: {
        "Accept": "application/json",
        "User-Agent": "anghelper-flight-tracker/1.0"
      }
    });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchFromAdsbLolByHex(hex, originCode) {
  const cleanHex = String(hex || "").trim().toLowerCase();
  if (!/^[0-9a-f]{6}$/.test(cleanHex)) {
    return { data: null, error: null };
  }
  const url = `https://api.adsb.lol/v2/hex/${encodeURIComponent(cleanHex)}`;
  try {
    const res = await fetchWithTimeout(url, 3500);
    if (!res.ok) {
      return { data: null, error: `adsb.lol(hex:${cleanHex}): HTTP ${res.status}` };
    }
    const json = await res.json();
    const list = Array.isArray(json.ac) ? json.ac : [];
    if (list.length === 0) {
      return { data: null, error: `adsb.lol(hex:${cleanHex}): ac[] empty` };
    }
    return { data: normalizeAircraft(list[0], "adsb.lol", originCode), error: null };
  } catch (err) {
    const reason = err.name === "AbortError" ? "timeout" : err.message;
    return { data: null, error: `adsb.lol(hex:${cleanHex}): ${reason}` };
  }
}

async function fetchFromAdsbLolByCallsign(callsign, originCode) {
  const clean = encodeURIComponent(callsign.replace(/\s+/g, "").toUpperCase());
  const url = `https://api.adsb.lol/v2/callsign/${clean}`;
  try {
    const res = await fetchWithTimeout(url, 3500);
    if (!res.ok) {
      return { data: null, error: `adsb.lol: HTTP ${res.status}` };
    }
    const json = await res.json();
    const list = Array.isArray(json.ac) ? json.ac : [];
    if (list.length === 0) {
      return { data: null, error: "adsb.lol: ac[] empty" };
    }
    const target = callsign.replace(/\s+/g, "").toUpperCase();
    const exact = list.find(
      (a) => String(a.flight || "").replace(/\s+/g, "").toUpperCase() === target
    );
    return { data: normalizeAircraft(exact || list[0], "adsb.lol", originCode), error: null };
  } catch (err) {
    const reason = err.name === "AbortError" ? "timeout" : err.message;
    return { data: null, error: `adsb.lol: ${reason}` };
  }
}

export default async function handler(req, res) {
  const rawAliases = String(req.query.aliases || "").trim();
  const hex = String(req.query.hex || "").trim().toLowerCase();
  const takeoffTime = String(req.query.takeoffTime || "").trim();
  const originCode = String(req.query.originCode || "").trim().toUpperCase();
  const aliases = rawAliases
    ? rawAliases.split(",").map((s) => s.trim().toUpperCase()).filter(Boolean)
    : [];

  if (aliases.length === 0 && !hex) {
    return res.status(400).json({ error: "aliases 또는 hex 파라미터가 필요합니다." });
  }

  const cacheKey = `${aliases.join("|")}#${hex}#${originCode}`;
  const now = Date.now();
  const cached = memoryCache.get(cacheKey);

  if (cached && now < cached.expiresAt) {
    const maxAgeSec = Math.max(10, Math.floor((cached.expiresAt - now) / 1000));
    res.setHeader("Cache-Control", `s-maxage=${maxAgeSec}, stale-while-revalidate=30`);
    return res.status(200).json({
      ...cached.payload,
      cached: true,
      nextPollAt: cached.expiresAt
    });
  }

  const errors = [];
  let matchedAircraft = null;

  if (hex) {
    const hexResult = await fetchFromAdsbLolByHex(hex, originCode);
    if (hexResult.error) errors.push(hexResult.error);
    if (hexResult.data && hexResult.data.lat !== null && hexResult.data.lon !== null) {
      matchedAircraft = hexResult.data;
    }
  }

  if (!matchedAircraft) {
    for (const alias of aliases) {
      const adsbResult = await fetchFromAdsbLolByCallsign(alias, originCode);
      if (adsbResult.error) errors.push(adsbResult.error);
      if (adsbResult.data && adsbResult.data.lat !== null && adsbResult.data.lon !== null) {
        matchedAircraft = adsbResult.data;
        break;
      }
    }
  }

  const isLanded = Boolean(matchedAircraft?.isLandedAtCrk);
  const expiresAt = isLanded
    ? getNextTakeoffMs(takeoffTime, now)
    : now + POLL_CACHE_MS;

  const statusInfo = matchedAircraft
    ? {
        ...matchedAircraft,
        isAirborne: Boolean(matchedAircraft.isTakeoffConfirmed || matchedAircraft.isAirborne),
        landed: isLanded,
        nextPollAt: isLanded ? expiresAt : null
      }
    : null;

  const payload = {
    statusInfo,
    landed: isLanded,
    updatedAt: now,
    errors
  };

  memoryCache.set(cacheKey, {
    savedAt: now,
    expiresAt,
    payload
  });

  const maxAgeSec = Math.max(10, Math.floor((expiresAt - now) / 1000));
  res.setHeader("Cache-Control", `s-maxage=${maxAgeSec}, stale-while-revalidate=30`);
  return res.status(200).json({
    ...payload,
    cached: false,
    nextPollAt: expiresAt
  });
}