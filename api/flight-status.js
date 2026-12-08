// api/flight-status.js (Vercel Serverless Function)
const CACHE_TTL_MS = 45 * 1000;
const memoryCache = new Map();

function normalizeAircraft(ac, source) {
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

  return {
    source,
    icao24: hex,
    callsign,
    lat,
    lon,
    altMeters: altFeet !== null ? altFeet * 0.3048 : null,
    speedKmh: speedKt !== null ? speedKt * 1.852 : null,
    altFeet,
    speedKt,
    isAirborne,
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

async function fetchFromAdsbLolByHex(hex) {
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
    return { data: normalizeAircraft(list[0], "adsb.lol"), error: null };
  } catch (err) {
    const reason = err.name === "AbortError" ? "timeout" : err.message;
    return { data: null, error: `adsb.lol(hex:${cleanHex}): ${reason}` };
  }
}

async function fetchFromAdsbLolByCallsign(callsign) {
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
    return { data: normalizeAircraft(exact || list[0], "adsb.lol"), error: null };
  } catch (err) {
    const reason = err.name === "AbortError" ? "timeout" : err.message;
    return { data: null, error: `adsb.lol: ${reason}` };
  }
}

export default async function handler(req, res) {
  const rawAliases = String(req.query.aliases || "").trim();
  const hex = String(req.query.hex || "").trim().toLowerCase();
  const aliases = rawAliases
    ? rawAliases.split(",").map((s) => s.trim().toUpperCase()).filter(Boolean)
    : [];

  if (aliases.length === 0 && !hex) {
    return res.status(400).json({ error: "aliases 또는 hex 파라미터가 필요합니다." });
  }

  const cacheKey = `${aliases.join("|")}#${hex}`;
  const now = Date.now();
  const cached = memoryCache.get(cacheKey);
  if (cached && now - cached.savedAt < CACHE_TTL_MS) {
    res.setHeader("Cache-Control", "s-maxage=30, stale-while-revalidate=30");
    return res.status(200).json({ ...cached.payload, cached: true });
  }

  const errors = [];

  if (hex) {
    const hexResult = await fetchFromAdsbLolByHex(hex);
    if (hexResult.error) errors.push(hexResult.error);
    if (hexResult.data && hexResult.data.lat !== null && hexResult.data.lon !== null) {
      const payload = { statusInfo: hexResult.data, errors };
      memoryCache.set(cacheKey, { savedAt: now, payload });
      res.setHeader("Cache-Control", "s-maxage=30, stale-while-revalidate=30");
      return res.status(200).json({ ...payload, cached: false });
    }
  }

  for (const alias of aliases) {
    const adsbResult = await fetchFromAdsbLolByCallsign(alias);
    if (adsbResult.error) errors.push(adsbResult.error);
    if (adsbResult.data && adsbResult.data.lat !== null && adsbResult.data.lon !== null) {
      const payload = { statusInfo: adsbResult.data, errors };
      memoryCache.set(cacheKey, { savedAt: now, payload });
      res.setHeader("Cache-Control", "s-maxage=30, stale-while-revalidate=30");
      return res.status(200).json({ ...payload, cached: false });
    }
  }

  const payload = { statusInfo: null, errors };
  memoryCache.set(cacheKey, { savedAt: now, payload });
  return res.status(200).json({ ...payload, cached: false });
}
