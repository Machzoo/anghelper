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

async function fetchFromAdsbLolByHex(hex) {
  const cleanHex = String(hex || "").trim().toLowerCase();
  if (!/^[0-9a-f]{6}$/.test(cleanHex)) {
    return { data: null, error: null };
  }
  const url = `https://api.adsb.lol/v2/hex/${encodeURIComponent(cleanHex)}`;
  try {
    const res = await fetchWithTimeout(url, 4000);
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

async function fetchFromOpenSky(aliases, hex) {
  const { states, error } = await getOpenSkyStatesCached();
  if (error) return { data: null, error };
  if (!states || states.length === 0) return { data: null, error: "opensky: empty" };

  const cleanHex = String(hex || "").trim().toLowerCase();
  const targets = new Set(aliases.map((a) => a.replace(/\s+/g, "").toUpperCase()));

  const matched = states.find((row) => {
    const rowHex = String(row[0] || "").trim().toLowerCase();
    const rowCallsign = String(row[1] || "").replace(/\s+/g, "").toUpperCase();
    return (cleanHex && rowHex === cleanHex) || targets.has(rowCallsign);
  });

  if (!matched) {
    return { data: null, error: "opensky: not found" };
  }
  return { data: normalizeOpenSkyState(matched), error: null };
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

  // 1) 이미 확보된 hex가 있으면 adsb.lol hex 엔드포인트로 먼저 확인
  if (hex) {
    const hexResult = await fetchFromAdsbLolByHex(hex);
    if (hexResult.error) errors.push(hexResult.error);
    if (hexResult.data) {
      const payload = { statusInfo: hexResult.data, errors };
      memoryCache.set(cacheKey, { savedAt: now, payload });
      res.setHeader("Cache-Control", "s-maxage=30, stale-while-revalidate=30");
      return res.status(200).json({ ...payload, cached: false });
    }
  }

  // 2) 콜사인 별칭으로 adsb.lol 조회
  for (const alias of aliases) {
    const adsbResult = await fetchFromAdsbLolByCallsign(alias);
    if (adsbResult.error) errors.push(adsbResult.error);
    if (adsbResult.data) {
      const payload = { statusInfo: adsbResult.data, errors };
      memoryCache.set(cacheKey, { savedAt: now, payload });
      res.setHeader("Cache-Control", "s-maxage=30, stale-while-revalidate=30");
      return res.status(200).json({ ...payload, cached: false });
    }
  }

  // 3) 백업으로 OpenSky 캐시 상태 조회
  const skyResult = await fetchFromOpenSky(aliases, hex);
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
