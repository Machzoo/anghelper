// api/flight-status.js (Vercel Serverless Function)
const CACHE_TTL_MS = 45 * 1000;
const OPENSKY_TTL_MS = 20 * 1000;
const memoryCache = new Map();
let openSkyCache = { savedAt: 0, states: null, error: null };

function normalizeAircraft(ac, source) {
  if (!ac || typeof ac !== "object") return null;
  const lat = typeof ac.lat === "number" ? ac.lat : null;
  const lon = typeof ac.lon === "number" ? ac.lon : null;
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

function normalizeOpenSkyState(stateRow) {
  if (!Array.isArray(stateRow) || stateRow.length < 10) return null;
  const hex = String(stateRow[0] || "").trim().toLowerCase();
  const callsign = String(stateRow[1] || "").replace(/\s+/g, "").toUpperCase();
  const lon = typeof stateRow[5] === "number" ? stateRow[5] : null;
  const lat = typeof stateRow[6] === "number" ? stateRow[6] : null;
  const baroAltM = typeof stateRow[7] === "number" ? stateRow[7] : null;
  const onGround = Boolean(stateRow[8]);
  const velMs = typeof stateRow[9] === "number" ? stateRow[9] : null;

  const altFeet = baroAltM !== null ? baroAltM / 0.3048 : null;
  const speedKt = velMs !== null ? velMs * 1.94384 : null;

  const isAirborne =
    !onGround &&
    lat !== null &&
    lon !== null &&
    ((speedKt !== null && speedKt > 35) || (altFeet !== null && altFeet > 300));

  return {
    source: "opensky",
    icao24: hex,
    callsign,
    lat,
    lon,
    altMeters: baroAltM,
    speedKmh: velMs !== null ? velMs * 3.6 : null,
    altFeet,
    speedKt,
    isAirborne,
    rawGround: onGround
  };
}

async function fetchWithTimeout(url, timeoutMs = 4500) {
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

async function fetchFromAdsbLol(callsign) {
  const clean = encodeURIComponent(callsign.replace(/\s+/g, "").toUpperCase());
  const url = `https://api.adsb.lol/v2/callsign/${clean}`;
  try {
    const res = await fetchWithTimeout(url, 4000);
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

async function getOpenSkyStatesCached() {
  const now = Date.now();
  if (openSkyCache.states && now - openSkyCache.savedAt < OPENSKY_TTL_MS) {
    return { states: openSkyCache.states, error: null };
  }
  try {
    const res = await fetchWithTimeout("https://opensky-network.org/api/states/all", 4500);
    if (!res.ok) {
      const errMsg = `opensky: HTTP ${res.status}`;
      openSkyCache = { savedAt: now, states: null, error: errMsg };
      return { states: null, error: errMsg };
    }
    const json = await res.json();
    const states = Array.isArray(json.states) ? json.states : [];
    openSkyCache = { savedAt: now, states, error: null };
    return { states, error: null };
  } catch (err) {
    const reason = err.name === "AbortError" ? "timeout" : err.message;
    const errMsg = `opensky: ${reason}`;
    openSkyCache = { savedAt: now, states: null, error: errMsg };
    return { states: null, error: errMsg };
  }
}

async function fetchFromOpenSky(aliases) {
  const { states, error } = await getOpenSkyStatesCached();
  if (error) return { data: null, error };
  if (!states || states.length === 0) return { data: null, error: "opensky: empty" };

  const targets = new Set(aliases.map((a) => a.replace(/\s+/g, "").toUpperCase()));
  const matched = states.find((row) =>
    targets.has(String(row[1] || "").replace(/\s+/g, "").toUpperCase())
  );
  if (!matched) {
    return { data: null, error: "opensky: not found" };
  }
  return { data: normalizeOpenSkyState(matched), error: null };
}

export default async function handler(req, res) {
  const rawAliases = String(req.query.aliases || "").trim();
  const aliases = rawAliases
    ? rawAliases.split(",").map((s) => s.trim().toUpperCase()).filter(Boolean)
    : [];

  if (aliases.length === 0) {
    return res.status(400).json({ error: "aliases 파라미터가 필요합니다." });
  }

  const cacheKey = aliases.join("|");
  const now = Date.now();
  const cached = memoryCache.get(cacheKey);
  if (cached && now - cached.savedAt < CACHE_TTL_MS) {
    res.setHeader("Cache-Control", "s-maxage=30, stale-while-revalidate=30");
    return res.status(200).json({ ...cached.payload, cached: true });
  }

  const errors = [];
  for (const alias of aliases) {
    const adsbResult = await fetchFromAdsbLol(alias);
    if (adsbResult.error) errors.push(adsbResult.error);
    if (adsbResult.data) {
      const payload = { statusInfo: adsbResult.data, errors };
      memoryCache.set(cacheKey, { savedAt: now, payload });
      res.setHeader("Cache-Control", "s-maxage=30, stale-while-revalidate=30");
      return res.status(200).json({ ...payload, cached: false });
    }
  }

  const skyResult = await fetchFromOpenSky(aliases);
  if (skyResult.error) errors.push(skyResult.error);
  if (skyResult.data) {
    const payload = { statusInfo: skyResult.data, errors };
    memoryCache.set(cacheKey, { savedAt: now, payload });
    res.setHeader("Cache-Control", "s-maxage=30, stale-while-revalidate=30");
    return res.status(200).json({ ...payload, cached: false });
  }

  const payload = { statusInfo: null, errors };
  memoryCache.set(cacheKey, { savedAt: now, payload });
  return res.status(200).json({ ...payload, cached: false });
}
