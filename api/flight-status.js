// api/flight-status.js (Vercel Serverless Function)
const CACHE_TTL_MS = 45 * 1000;
const memoryCache = new Map();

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

async function fetchOneCallsign(callsign) {
  const clean = encodeURIComponent(callsign.replace(/\s+/g, "").toUpperCase());
  const endpoints = [
    { name: "adsb.lol", url: `https://api.adsb.lol/v2/callsign/${clean}` },
    { name: "airplanes.live", url: `https://api.airplanes.live/v2/callsign/${clean}` }
  ];

  const errors = [];
  for (const ep of endpoints) {
    try {
      const res = await fetch(ep.url, {
        headers: {
          "Accept": "application/json",
          "User-Agent": "anghelper-flight-tracker/1.0"
        }
      });
      if (!res.ok) {
        errors.push(`${ep.name}: HTTP ${res.status}`);
        continue;
      }
      const json = await res.json();
      const list = Array.isArray(json.ac) ? json.ac : [];
      if (list.length > 0) {
        const exact = list.find(
          (a) => String(a.flight || "").replace(/\s+/g, "").toUpperCase() === clean
        );
        const parsed = normalizeAircraft(exact || list[0], ep.name);
        if (parsed) {
          return { data: parsed, errors };
        }
      } else {
        errors.push(`${ep.name}: ac[] empty`);
      }
    } catch (err) {
      errors.push(`${ep.name}: ${err.message}`);
    }
  }
  return { data: null, errors };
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

  const allErrors = [];
  for (const alias of aliases) {
    const { data, errors } = await fetchOneCallsign(alias);
    allErrors.push(...errors);
    if (data) {
      const payload = { statusInfo: data, errors: allErrors };
      memoryCache.set(cacheKey, { savedAt: now, payload });
      res.setHeader("Cache-Control", "s-maxage=30, stale-while-revalidate=30");
      return res.status(200).json({ ...payload, cached: false });
    }
  }

  const payload = { statusInfo: null, errors: allErrors };
  memoryCache.set(cacheKey, { savedAt: now, payload });
  return res.status(200).json({ ...payload, cached: false });
}
