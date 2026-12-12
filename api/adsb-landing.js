const CALLSIGN_CANDIDATES = {
  "7C2187": ["JJA2187", "7C2187"],
  "7C2107": ["JJA2107", "7C2107"],
  "LJ45": ["JNA45", "LJ45"],
  "KE5655": ["KAL5655", "KE5655"],
  "OZ707": ["AAR707", "OZ707"],
  "RF521": ["EOK521", "RF521"],
  "LJ641": ["JNA641", "LJ641"]
};

const adsbCache = new Map();
const CACHE_TTL_MS = 2 * 60 * 1000; // 콜사인별 2분 캐시

function normalizeCode(code) {
  return String(code || "").replace(/\s+/g, "").trim().toUpperCase();
}

function canonicalCode(code) {
  const clean = normalizeCode(code);
  const match = /^([A-Z0-9]{2,3})0+(\d+)$/.exec(clean);
  return match ? `${match[1]}${match[2]}` : clean;
}

function getCallsignCandidates(rawCallsign) {
  const clean = normalizeCode(rawCallsign);
  const canon = canonicalCode(clean);
  const mapped = CALLSIGN_CANDIDATES[canon] || CALLSIGN_CANDIDATES[clean];
  if (Array.isArray(mapped) && mapped.length > 0) {
    return mapped;
  }
  return clean ? [clean] : [];
}

function detectLandingFromAircraft(ac) {
  if (!ac || typeof ac !== "object") return { landed: false, altBaro: null, gs: null };

  const altBaro = Number(ac.alt_baro ?? ac.alt_geom ?? NaN);
  const gs = Number(ac.gs ?? NaN);
  const onGround = Boolean(ac.on_ground) || ac.alt_baro === "ground";

  const landed =
    onGround ||
    (Number.isFinite(altBaro) && altBaro <= 2500) ||
    (Number.isFinite(altBaro) && Number.isFinite(gs) && altBaro <= 5000 && gs < 120);

  return {
    landed,
    altBaro: Number.isFinite(altBaro) ? altBaro : null,
    gs: Number.isFinite(gs) ? gs : null
  };
}

async function fetchAdsbByCallsign(callsign) {
  const endpoints = [
    `https://opendata.adsb.fi/api/v2/callsign/${encodeURIComponent(callsign)}`,
    `https://api.adsb.lol/v2/callsign/${encodeURIComponent(callsign)}`
  ];

  for (const endpoint of endpoints) {
    try {
      const response = await fetch(endpoint, {
        headers: {
          Accept: "application/json",
          "User-Agent": "crk-night-flight-monitor/1.0"
        }
      });
      if (!response.ok) continue;

      const data = await response.json();
      const acList = Array.isArray(data?.ac) ? data.ac : [];
      if (acList.length === 0) continue;

      const inspection = detectLandingFromAircraft(acList[0]);
      return {
        callsign,
        found: true,
        landed: inspection.landed,
        nearLanding: inspection.landed,
        altBaro: inspection.altBaro,
        gs: inspection.gs
      };
    } catch {
      // 한쪽 엔드포인트 실패 시 다음 무료 소스로 시도
    }
  }

  return null;
}

export default async function handler(req, res) {
  const rawCallsign = normalizeCode(req.query?.callsign || "");
  if (!rawCallsign) {
    return res.status(400).json({ error: "callsign is required", landed: false });
  }

  const now = Date.now();
  const cached = adsbCache.get(rawCallsign);
  if (cached && cached.expiresAt > now) {
    res.setHeader("Cache-Control", "s-maxage=60, stale-while-revalidate=60");
    return res.status(200).json({ ...cached.payload, cached: true });
  }

  const candidates = getCallsignCandidates(rawCallsign);
  let matched = null;

  for (const candidate of candidates) {
    const result = await fetchAdsbByCallsign(candidate);
    if (result?.found) {
      matched = result;
      break;
    }
  }

  const payload = matched || {
    callsign: candidates[0] || rawCallsign,
    found: false,
    landed: false,
    nearLanding: false,
    altBaro: null,
    gs: null
  };

  adsbCache.set(rawCallsign, {
    expiresAt: now + CACHE_TTL_MS,
    payload
  });

  res.setHeader("Cache-Control", "s-maxage=60, stale-while-revalidate=60");
  return res.status(200).json({ ...payload, cached: false });
}
