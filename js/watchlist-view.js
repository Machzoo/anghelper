const DEFAULT_WATCHLIST = [
  "7C2187",
  "7C2107",
  "LJ45",
  "KE5655",
  "OZ707",
  "RF521",
  "LJ641"
];

const TARGET_CODES = [...DEFAULT_WATCHLIST];

const TARGET_FLIGHT_META = {
  "7C2187": {
    airline: "제주항공",
    logoKey: "jeju",
    originCode: "ICN",
    origin: "인천 (ICN)",
    destCode: "CRK",
    destination: "클라크필드 (CRK)",
    defaultScheduled: ""
  },
  "7C2107": {
    airline: "제주항공",
    logoKey: "jeju",
    originCode: "ICN",
    origin: "인천 (ICN)",
    destCode: "CRK",
    destination: "클라크필드 (CRK)",
    defaultScheduled: "21:40"
  },
  LJ45: {
    airline: "진에어",
    logoKey: "jin",
    originCode: "ICN",
    origin: "인천 (ICN)",
    destCode: "CRK",
    destination: "클라크필드 (CRK)",
    defaultScheduled: "21:35"
  },
  KE5655: {
    airline: "대한항공",
    logoKey: "kal",
    originCode: "ICN",
    origin: "인천 (ICN)",
    destCode: "CRK",
    destination: "클라크필드 (CRK)",
    defaultScheduled: ""
  },
  OZ707: {
    airline: "아시아나항공",
    logoKey: "asiana",
    originCode: "ICN",
    origin: "인천 (ICN)",
    destCode: "CRK",
    destination: "클라크필드 (CRK)",
    defaultScheduled: "22:05"
  },
  RF521: {
    airline: "에어로케이",
    logoKey: "aerok",
    originCode: "CJJ",
    origin: "청주 (CJJ)",
    destCode: "CRK",
    destination: "클라크필드 (CRK)",
    defaultScheduled: "22:00"
  },
  LJ641: {
    airline: "진에어",
    logoKey: "jin",
    originCode: "PUS",
    origin: "부산/김해 (PUS)",
    destCode: "CRK",
    destination: "클라크필드 (CRK)",
    defaultScheduled: "22:05"
  }
};

const CODESHARE_GROUPS = [
  ["LJ45", "KE5763"],
  ["OZ707", "KE5655"],
  ["LJ641", "KE5765"]
];

const REGION_PRIORITY = {
  ICN: 1,
  PUS: 2,
  CJJ: 3,
  OTHER: 9
};

const FLIGHT_DURATION_MINUTES = 220;
const ADSB_START_AFTER_TAKEOFF_MIN = 180;
const ADSB_POLL_INTERVAL_MS = 3 * 60 * 1000;
const LANDING_WINDOW_BEFORE_MIN = 5;
const LANDING_WINDOW_AFTER_MIN = 5;
const MAX_ENROUTE_PROGRESS_PCT = 95;

const AIRPORT_POINTS = {
  ICN: { x: 46, y: 20, label: "ICN" },
  PUS: { x: 64, y: 40, label: "PUS" },
  CJJ: { x: 54, y: 31, label: "CJJ" },
  CRK: { x: 256, y: 56, label: "CRK" }
};

let activeFlights = [];
let isRefreshing = false;
let isPollingAdsb = false;
let adsbTimerId = null;
const adsbLandedByFlight = new Map();
const adsbLastPollMsByFlight = new Map();

function normalizeCode(code) {
  return String(code || "").replace(/\s+/g, "").trim().toUpperCase();
}

function canonicalFlightCode(code) {
  const clean = normalizeCode(code);
  const match = /^([A-Z0-9]{2,3})0+(\d+)$/.exec(clean);
  return match ? `${match[1]}${match[2]}` : clean;
}

function formatTimeHhMm(raw) {
  if (!raw) return "";
  const str = String(raw).trim();
  const colonMatch = /(\d{1,2}):(\d{2})/.exec(str);
  if (colonMatch) {
    const hh = Number(colonMatch[1]);
    const mm = Number(colonMatch[2]);
    if (hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59) {
      return `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
    }
  }
  const digits = str.replace(/\D/g, "");
  if (digits.length >= 4) {
    const tail = digits.slice(-4);
    const hh = Number(tail.slice(0, 2));
    const mm = Number(tail.slice(2, 4));
    if (hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59) {
      return `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
    }
  }
  return "";
}

function timeToMinutes(hhmm) {
  const formatted = formatTimeHhMm(hhmm);
  if (!formatted) return null;
  const [hh, mm] = formatted.split(":").map(Number);
  return hh * 60 + mm;
}

function getKstNowMinutes(now = new Date()) {
  const kst = new Date(now.getTime() + 9 * 60 * 60 * 1000);
  return kst.getUTCHours() * 60 + kst.getUTCMinutes();
}

function formatMinutesToHhMm(totalMinutes) {
  const wrapped = ((totalMinutes % 1440) + 1440) % 1440;
  const hh = String(Math.floor(wrapped / 60)).padStart(2, "0");
  const mm = String(wrapped % 60).padStart(2, "0");
  return `${hh}:${mm}`;
}

function formatClockWithSeconds(ms) {
  const d = new Date(ms);
  return d.toLocaleTimeString("ko-KR", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: true
  });
}

function elapsedMinutesFrom(baseMins, nowMins) {
  if (typeof baseMins !== "number" || typeof nowMins !== "number") return null;
  let diff = nowMins - baseMins;
  if (diff < -180) diff += 1440;
  if (diff > 1260) diff -= 1440;
  return diff;
}

function minutesUntilScheduled(scheduledHhMm, now = new Date()) {
  const schedMins = timeToMinutes(scheduledHhMm);
  if (schedMins === null) return null;
  const nowMins = getKstNowMinutes(now);
  let diff = schedMins - nowMins;
  if (diff < -720) diff += 1440;
  if (diff > 720) diff -= 1440;
  return diff;
}

function getFlightKey(item) {
  const primary = Array.isArray(item.codes) && item.codes.length > 0 ? item.codes[0] : item.code;
  return canonicalFlightCode(primary);
}

function resolveRegionGroup(originCode, meta) {
  const code = String(originCode || "").trim().toUpperCase();
  if (code === "ICN" || code === "PUS" || code === "CJJ") {
    return code;
  }
  const metaGroup = String(meta?.regionGroup || meta?.originCode || "").trim().toUpperCase();
  if (metaGroup === "ICN" || metaGroup === "PUS" || metaGroup === "CJJ") {
    return metaGroup;
  }
  return "OTHER";
}

function formatDestinationLabel(rawArrivedKor, destCode, fallbackMetaDest) {
  const code = String(destCode || "CRK").trim().toUpperCase();
  const cleanedRaw = String(rawArrivedKor || "")
    .replace(/\([A-Z0-9]{3}\)/gi, "")
    .trim();

  const parts = cleanedRaw
    ? cleanedRaw.split("/").map((s) => s.trim()).filter(Boolean)
    : [];
  const uniqueParts = [...new Set(parts)];

  if (uniqueParts.length > 0) {
    return `${uniqueParts.join(" / ")} (${code})`;
  }

  if (fallbackMetaDest) {
    const cleanedMeta = String(fallbackMetaDest)
      .replace(/\s*\([A-Z0-9]{3}\)\s*/gi, "")
      .trim();
    const metaParts = [...new Set(cleanedMeta.split("/").map((s) => s.trim()).filter(Boolean))];
    if (metaParts.length > 0) {
      return `${metaParts.join(" / ")} (${code})`;
    }
  }

  return code;
}

function getStatusText(flightObj) {
  return String(
    flightObj?.stattxt || flightObj?.remark || flightObj?.statusText || ""
  ).trim();
}

function extractActualTakeoffTime(flightObj) {
  if (!flightObj || typeof flightObj !== "object") return "";
  const directCandidate =
    flightObj.actualTakeoffTime ??
    flightObj.atd ??
    flightObj.actualTime ??
    flightObj.realTime ??
    flightObj.takeoffTimeActual ??
    "";
  const formattedDirect = formatTimeHhMm(directCandidate);
  if (formattedDirect) return formattedDirect;

  const statusText = getStatusText(flightObj);
  if (/출발|이륙|DEPART/i.test(statusText)) {
    return formatTimeHhMm(
      flightObj.estimatedDateTime || flightObj.etime || flightObj.rtime || ""
    );
  }
  return "";
}

function extractRevisedTakeoffTime(flightObj, actualTakeoff) {
  if (!flightObj || typeof flightObj !== "object") return "";
  const rawRevised =
    flightObj.revisedTakeoffTime ??
    flightObj.estimatedDateTime ??
    flightObj.etime ??
    flightObj.rtime ??
    "";
  const formatted = formatTimeHhMm(rawRevised);
  if (!formatted) return "";
  if (actualTakeoff && formatted === actualTakeoff) return "";
  return formatted;
}

function detectLogoKey(airline, code) {
  const text = `${airline || ""} ${code || ""}`.toUpperCase();
  if (text.includes("7C") || text.includes("제주")) return "jeju";
  if (text.includes("LJ") || text.includes("진에어")) return "jin";
  if (text.includes("KE") || text.includes("대한")) return "kal";
  if (text.includes("OZ") || text.includes("아시아나")) return "asiana";
  if (text.includes("RF") || text.includes("에어로케이")) return "aerok";
  return "default";
}

function computeFlightStageState(item, now = new Date()) {
  const actualHhMm = formatTimeHhMm(item.actualTakeoffTime);
  const effectiveSchedHhMm = formatTimeHhMm(item.revisedTakeoffTime || item.takeoffTime);
  const isDepartedByStatus = Boolean(actualHhMm) || /출발|이륙|DEPART/i.test(item.statusText || "");
  const flightKey = getFlightKey(item);
  const isAdsbLanded = Boolean(adsbLandedByFlight.get(flightKey));

  if (isDepartedByStatus) {
    const takeoffHhMm = actualHhMm || effectiveSchedHhMm;
    const takeoffMins = timeToMinutes(takeoffHhMm);
    const nowMins = getKstNowMinutes(now);

    if (takeoffMins !== null) {
      const elapsed = elapsedMinutesFrom(takeoffMins, nowMins);
      const etaMins = takeoffMins + FLIGHT_DURATION_MINUTES;
      const etaHhMm = formatMinutesToHhMm(etaMins);

      const diffToEta = typeof elapsed === "number" ? elapsed - FLIGHT_DURATION_MINUTES : null;
      const isNearCrkArrival =
        typeof diffToEta === "number" &&
        diffToEta >= -LANDING_WINDOW_BEFORE_MIN &&
        diffToEta <= LANDING_WINDOW_AFTER_MIN;
      const isPastEta = typeof elapsed === "number" && elapsed >= FLIGHT_DURATION_MINUTES;

      if (isAdsbLanded || isNearCrkArrival || isPastEta) {
        if (flightKey) {
          adsbLandedByFlight.set(flightKey, true);
        }
        return {
          stage: "LANDED",
          stageLabel: "착륙",
          progressPct: 100,
          etaHhMm,
          takeoffHhMm,
          source: isAdsbLanded ? "ADS-B" : "시간추정"
        };
      }

      const rawPct =
        typeof elapsed === "number"
          ? Math.max(0, (elapsed / FLIGHT_DURATION_MINUTES) * 100)
          : 0;
      const clampedPct = Math.min(MAX_ENROUTE_PROGRESS_PCT, Math.round(rawPct));

      return {
        stage: "SHOW_MAP",
        stageLabel: "쇼맵",
        progressPct: clampedPct,
        etaHhMm,
        takeoffHhMm,
        source: "시간추정"
      };
    }

    return {
      stage: "SHOW_MAP",
      stageLabel: "쇼맵",
      progressPct: 0,
      etaHhMm: "",
      takeoffHhMm: "",
      source: "시간추정"
    };
  }

  const minsLeft = minutesUntilScheduled(effectiveSchedHhMm, now);
  if (typeof minsLeft === "number" && minsLeft <= 60) {
    return {
      stage: "PRE_DEPARTURE",
      stageLabel: "이륙전",
      progressPct: 0,
      etaHhMm: "",
      takeoffHhMm: "",
      source: ""
    };
  }

  return {
    stage: "BLANK",
    stageLabel: "공백",
    progressPct: 0,
    etaHhMm: "",
    takeoffHhMm: "",
    source: ""
  };
}

function groupCodeshareRows(items) {
  const byCanon = new Map();
  for (const item of items) {
    byCanon.set(canonicalFlightCode(item.code), item);
  }

  const consumed = new Set();
  const result = [];

  for (const group of CODESHARE_GROUPS) {
    const members = group
      .map((c) => byCanon.get(canonicalFlightCode(c)))
      .filter(Boolean);
    if (members.length === 0) continue;

    for (const m of members) {
      consumed.add(canonicalFlightCode(m.code));
    }

    const base = members[0];
    const codes = members.map((m) => m.code);
    const airlines = members.map((m) => m.airline).filter(Boolean);
    const logoKeys = members.map((m) => m.logoKey).filter(Boolean);

    result.push({
      ...base,
      code: codes[0],
      codes,
      airlines,
      logoKeys,
      takeoffTime: members.map((m) => m.takeoffTime).find(Boolean) || "",
      revisedTakeoffTime: members.map((m) => m.revisedTakeoffTime).find(Boolean) || "",
      actualTakeoffTime: members.map((m) => m.actualTakeoffTime).find(Boolean) || "",
      statusText: members.map((m) => m.statusText).find(Boolean) || ""
    });
  }

  for (const item of items) {
    const canon = canonicalFlightCode(item.code);
    if (consumed.has(canon)) continue;
    result.push({
      ...item,
      codes: [item.code],
      airlines: item.airline ? [item.airline] : [],
      logoKeys: item.logoKey ? [item.logoKey] : []
    });
  }

  return result;
}

function sortFlightsForDisplay(items) {
  return [...items].sort((a, b) => {
    const priA = REGION_PRIORITY[a.regionGroup] ?? 9;
    const priB = REGION_PRIORITY[b.regionGroup] ?? 9;
    if (priA !== priB) return priA - priB;

    if (a.regionGroup === "ICN" && b.regionGroup === "ICN") {
      const timeDiff =
        (timeToMinutes(a.takeoffTime) ?? 99999) - (timeToMinutes(b.takeoffTime) ?? 99999);
      if (timeDiff !== 0) return timeDiff;
    }

    const firstA = a.codes?.[0] || a.code;
    const firstB = b.codes?.[0] || b.code;
    const idxA = TARGET_CODES.findIndex(
      (c) => canonicalFlightCode(c) === canonicalFlightCode(firstA)
    );
    const idxB = TARGET_CODES.findIndex(
      (c) => canonicalFlightCode(c) === canonicalFlightCode(firstB)
    );
    return (idxA === -1 ? 999 : idxA) - (idxB === -1 ? 999 : idxB);
  });
}

function mapRawFlightsToViewItems(flights) {
  const list = Array.isArray(flights) ? flights : [];
  const byCanonical = new Map(
    list.map((f) => [canonicalFlightCode(f.fnumber || f.flightId || f.code), f])
  );

  const matchedItems = [];
  for (const targetCode of TARGET_CODES) {
    const canon = canonicalFlightCode(targetCode);
    const matched = byCanonical.get(canon);
    if (!matched) continue;

    const meta = TARGET_FLIGHT_META[targetCode] || {};
    const originCode = String(matched.airport || meta.originCode || "").trim().toUpperCase();
    const destCode = String(
      matched.city || matched.airportCode || meta.destCode || "CRK"
    )
      .trim()
      .toUpperCase();
    const airline = matched.airline || meta.airline || targetCode;
    const logoKey = meta.logoKey || detectLogoKey(airline, targetCode);
    const actual = extractActualTakeoffTime(matched);
    const revised = extractRevisedTakeoffTime(matched, actual);
    const scheduled =
      formatTimeHhMm(matched.stime || matched.scheduleDateTime) ||
      meta.defaultScheduled ||
      "";
    const regionGroup = resolveRegionGroup(originCode, meta);

    matchedItems.push({
      code: targetCode,
      airline,
      logoKey,
      originCode,
      origin: matched.boardingKor
        ? `${matched.boardingKor} (${originCode})`
        : (meta.origin || originCode),
      destCode,
      destination: formatDestinationLabel(
        matched.arrivedKor,
        destCode,
        meta.destination
      ),
      takeoffTime: scheduled,
      revisedTakeoffTime: revised,
      actualTakeoffTime: actual,
      statusText: getStatusText(matched),
      regionGroup
    });
  }

  const groupedItems = groupCodeshareRows(matchedItems);
  return sortFlightsForDisplay(groupedItems);
}

function renderTakeoffTimeHtml(item) {
  const scheduled = formatTimeHhMm(item.takeoffTime);
  const revised = formatTimeHhMm(item.revisedTakeoffTime);
  const actual = formatTimeHhMm(item.actualTakeoffTime);

  if (actual) {
    return `<span class="time-actual">실제 이륙 ${actual}</span>`;
  }
  if (revised) {
    return `<span class="time-revised">변경 예정 ${revised}</span>`;
  }
  if (scheduled) {
    return `<span class="time-scheduled">${scheduled}</span>`;
  }
  return `<span class="time-empty">-</span>`;
}

function renderStatusBadgeHtml(item) {
  const actual = formatTimeHhMm(item.actualTakeoffTime);
  const rawStatus = String(item.statusText || "").trim();
  const stageInfo = computeFlightStageState(item);

  if (actual || /출발|이륙|DEPART/i.test(rawStatus)) {
    return `<span class="status-badge status-departed">${actual ? `이륙 ${actual}` : (rawStatus || "출발")}</span>`;
  }
  if (rawStatus) {
    return `<span class="status-badge status-info">${rawStatus}</span>`;
  }
  if (stageInfo && stageInfo.stage !== "BLANK") {
    return `<span class="status-badge status-stage">${stageInfo.stageLabel}</span>`;
  }
  return `<span class="status-badge status-empty"></span>`;
}

function renderShowMapSvg(item, stageInfo) {
  const originPoint = AIRPORT_POINTS[item.originCode] || AIRPORT_POINTS.ICN;
  const destPoint = AIRPORT_POINTS.CRK;
  const pct = Math.max(0, Math.min(100, Number(stageInfo?.progressPct) || 0));
  const planeX = originPoint.x + ((destPoint.x - originPoint.x) * pct) / 100;
  const planeY = originPoint.y + ((destPoint.y - originPoint.y) * pct) / 100;

  return `
    <div class="showmap-wrap" data-progress="${pct}">
      <svg class="showmap-svg" viewBox="0 0 300 80" width="100%" height="56" aria-label="항로 진행 맵">
        <line x1="${originPoint.x}" y1="${originPoint.y}" x2="${destPoint.x}" y2="${destPoint.y}" stroke="#cbd5e1" stroke-width="2" stroke-dasharray="4 3" />
        <line x1="${originPoint.x}" y1="${originPoint.y}" x2="${planeX.toFixed(1)}" y2="${planeY.toFixed(1)}" stroke="#2563eb" stroke-width="2.5" />
        <circle cx="${originPoint.x}" cy="${originPoint.y}" r="4" fill="#0f172a" />
        <text x="${originPoint.x}" y="${Math.max(12, originPoint.y - 7)}" font-size="9" text-anchor="middle" fill="#334155">${originPoint.label}</text>
        <circle cx="${destPoint.x}" cy="${destPoint.y}" r="4" fill="#0f172a" />
        <text x="${destPoint.x}" y="${Math.max(12, destPoint.y - 7)}" font-size="9" text-anchor="middle" fill="#334155">${destPoint.label}</text>
        <circle cx="${planeX.toFixed(1)}" cy="${planeY.toFixed(1)}" r="5" fill="#2563eb" />
      </svg>
      <div class="showmap-meta">${stageInfo.stageLabel}${stageInfo.etaHhMm ? ` · ETA ${stageInfo.etaHhMm}` : ""} (${pct}%)</div>
    </div>
  `;
}

function renderTable() {
  const tbody =
    document.querySelector("#watchlist-tbody") ||
    document.querySelector("table tbody");
  if (!tbody) return;

  if (!Array.isArray(activeFlights) || activeFlights.length === 0) {
    tbody.innerHTML = `<tr><td colspan="4" class="empty-row">조회된 대상 항공편이 없습니다.</td></tr>`;
    return;
  }

  tbody.innerHTML = activeFlights
    .map((item) => {
      const codesText = (item.codes && item.codes.length > 0 ? item.codes : [item.code]).join(" / ");
      const airlinesText = (item.airlines && item.airlines.length > 0 ? item.airlines : [item.airline])
        .filter(Boolean)
        .join(" / ");
      const stageInfo = computeFlightStageState(item);
      const showMapHtml = stageInfo.stage === "SHOW_MAP" ? renderShowMapSvg(item, stageInfo) : "";

      return `
        <tr data-flight-code="${item.code}">
          <td class="cell-flight">
            <div class="flight-code">${codesText}</div>
            <div class="flight-time">${renderTakeoffTimeHtml(item)}</div>
            ${showMapHtml}
          </td>
          <td class="cell-airline">${airlinesText}</td>
          <td class="cell-route">
            <div class="route-origin">${item.origin}</div>
            <div class="route-dest">${item.destination}</div>
          </td>
          <td class="cell-status">${renderStatusBadgeHtml(item)}</td>
        </tr>
      `;
    })
    .join("");
}

async function fetchEndpointJson(url) {
  const resp = await fetch(url, {
    headers: { Accept: "application/json" }
  });
  if (!resp.ok) {
    throw new Error(`${url} -> HTTP ${resp.status}`);
  }
  return resp.json();
}

async function fetchFlightsFromBackend() {
  const query = "city=CRK";
  const [icnRes, kacRes] = await Promise.allSettled([
    fetchEndpointJson(`/api/icn-departures?${query}`),
    fetchEndpointJson(`/api/kac-departures?${query}`)
  ]);

  const mergedFlights = [];
  const errors = [];

  if (icnRes.status === "fulfilled") {
    const icnList = Array.isArray(icnRes.value?.flights) ? icnRes.value.flights : [];
    mergedFlights.push(...icnList);
  } else {
    errors.push(icnRes.reason?.message || "ICN 조회 실패");
  }

  if (kacRes.status === "fulfilled") {
    const kacList = Array.isArray(kacRes.value?.flights) ? kacRes.value.flights : [];
    mergedFlights.push(...kacList);
  } else {
    errors.push(kacRes.reason?.message || "KAC 조회 실패");
  }

  if (mergedFlights.length === 0 && errors.length === 2) {
    throw new Error(errors.join(" | "));
  }

  return { flights: mergedFlights };
}

async function refreshFlights() {
  if (isRefreshing) return;
  isRefreshing = true;

  const refreshBtn = document.querySelector("#refresh-btn");
  const refreshStatusText = document.querySelector("#refresh-status-text");

  if (refreshBtn) {
    refreshBtn.disabled = true;
    refreshBtn.textContent = "갱신 중...";
  }

  try {
    const res = await fetchFlightsFromBackend();
    activeFlights = mapRawFlightsToViewItems(Array.isArray(res?.flights) ? res.flights : []);
    renderTable();
    if (refreshStatusText) {
      refreshStatusText.textContent = `위치·시간 갱신: ${formatClockWithSeconds(Date.now())}`;
    }
  } catch (err) {
    console.error("출발시간 조회 오류:", err);
    if (activeFlights.length > 0) {
      renderTable();
    }
    if (refreshStatusText) {
      refreshStatusText.textContent = "조회 오류(기존 위치 유지)";
    }
  } finally {
    isRefreshing = false;
    if (refreshBtn) {
      refreshBtn.disabled = false;
      refreshBtn.textContent = "시간 새로고침";
    }
  }
}

async function pollAdsbForEligibleFlights() {
  if (isPollingAdsb || !Array.isArray(activeFlights) || activeFlights.length === 0) {
    return;
  }

  isPollingAdsb = true;
  const now = new Date();
  const nowMs = now.getTime();
  const nowMins = getKstNowMinutes(now);
  let anyChanged = false;

  try {
    for (const item of activeFlights) {
      const flightKey = getFlightKey(item);
      if (!flightKey || adsbLandedByFlight.get(flightKey)) {
        continue;
      }

      const actualHhMm = formatTimeHhMm(item.actualTakeoffTime);
      const takeoffMins = timeToMinutes(actualHhMm);
      if (takeoffMins === null) continue;

      const elapsed = elapsedMinutesFrom(takeoffMins, nowMins);
      if (typeof elapsed !== "number" || elapsed < ADSB_START_AFTER_TAKEOFF_MIN) {
        continue;
      }

      const lastPollMs = adsbLastPollMsByFlight.get(flightKey) || 0;
      if (nowMs - lastPollMs < ADSB_POLL_INTERVAL_MS) {
        continue;
      }
      adsbLastPollMsByFlight.set(flightKey, nowMs);

      const callsigns = Array.isArray(item.codes) && item.codes.length > 0 ? item.codes : [item.code];
      const query = encodeURIComponent(callsigns.join(","));
      const resp = await fetch(`/api/adsb-landing?callsigns=${query}`, {
        headers: { Accept: "application/json" }
      });
      if (!resp.ok) continue;

      const data = await resp.json();
      if (data?.landed) {
        adsbLandedByFlight.set(flightKey, true);
        anyChanged = true;
      }
    }

    if (anyChanged) {
      renderTable();
    }
  } catch (err) {
    console.warn("ADS-B 착륙 확인 오류:", err);
  } finally {
    isPollingAdsb = false;
  }
}

function startWatchlistLoop() {
  refreshFlights();
  if (adsbTimerId) {
    clearInterval(adsbTimerId);
  }
  adsbTimerId = setInterval(() => {
    pollAdsbForEligibleFlights();
    renderTable();
  }, 60 * 1000);
}

document.addEventListener("DOMContentLoaded", () => {
  const refreshBtn = document.querySelector("#refresh-btn");
  if (refreshBtn) {
    refreshBtn.addEventListener("click", refreshFlights);
  }
  startWatchlistLoop();
});
