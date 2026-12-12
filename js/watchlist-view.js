import {
  fetchConsolidatedFlights,
  readCachedFlights,
  checkAdsbLandingSignal,
  getKstDateString
} from "./watchlist.js";
import {
  AIRLINE_MARKS,
  CODESHARE_GROUPS,
  TARGET_FLIGHT_META,
  TARGET_CODES,
  POLL_MS
} from "./watchlist-config.js";

let isRefreshing = false;
let isPollingAdsb = false;
let activeFlights = [];

// 편별 ADS-B 착륙 확정 상태 및 마지막 폴링 시각 저장
const adsbLandedByFlight = new Map();
const lastAdsbPollAtByFlight = new Map();

const tbody = document.getElementById("watchlistBody");
const refreshBtn = document.getElementById("refreshFlightsBtn");
const refreshStatusText = document.getElementById("refreshStatusText");

const REGION_ORDER = {
  ICN: 1,
  PUS: 2,
  CJJ: 3
};

// 한국 -> 클락(CRK) 예상 비행시간(분)
const FLIGHT_DURATION_MINUTES = 220;

// 실제 이륙 시각 이후 ADS-B 조회 시작 기준(3시간 = 180분)
const ADSB_START_AFTER_TAKEOFF_MIN = 180;

// ADS-B 배경 폴링 주기(3분)
const ADSB_POLL_INTERVAL_MS = 3 * 60 * 1000;

// 클락(CRK) 착륙 근접 감지용 좁은 시간 창(도착 예정 시각 전후 분)
const LANDING_WINDOW_BEFORE_MIN = 5;
const LANDING_WINDOW_AFTER_MIN = 5;

// 늦게 도착할 때 지도상 과도한 선행 방지를 위한 진행률 상한(%)
const MAX_ENROUTE_PROGRESS_PCT = 95;

// 공항 좌표(SVG 300x76 경로 뷰박스 기준 정규화 좌표)
const AIRPORT_POINTS = {
  ICN: { x: 46, y: 20, label: "ICN" },
  PUS: { x: 64, y: 40, label: "PUS" },
  CJJ: { x: 54, y: 31, label: "CJJ" },
  CRK: { x: 256, y: 56, label: "CRK" }
};

function normalizeCode(code) {
  return String(code || "").replace(/\s+/g, "").trim().toUpperCase();
}

function canonicalFlightCode(code) {
  const clean = normalizeCode(code);
  const match = /^([A-Z0-9]{2,3})0+(\d+)$/.exec(clean);
  return match ? `${match[1]}${match[2]}` : clean;
}

function detectLogoKey(airlineName, code) {
  const text = `${airlineName || ""} ${code || ""}`.toLowerCase();
  if (text.includes("제주") || text.includes("7c") || text.includes("jja")) return "jejuair";
  if (text.includes("진에어") || text.includes("lj") || text.includes("jna")) return "jinair";
  if (text.includes("대한") || text.includes("ke") || text.includes("kal")) return "koreanair";
  if (text.includes("아시아나") || text.includes("oz") || text.includes("aar")) return "asiana";
  if (text.includes("에어로케이") || text.includes("rf") || text.includes("eok")) return "aerok";
  return "";
}

function formatTimeHhMm(raw) {
  if (raw === null || raw === undefined) return "";
  if (typeof raw === "number" && Number.isFinite(raw)) {
    const ms = raw < 1e12 ? raw * 1000 : raw;
    return new Date(ms).toLocaleTimeString("ko-KR", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false
    });
  }

  const str = String(raw).trim();
  if (!str) return "";

  const colonMatch = /(\d{1,2}):(\d{2})/.exec(str);
  if (colonMatch) {
    return `${colonMatch[1].padStart(2, "0")}:${colonMatch[2]}`;
  }

  const digits = str.replace(/\D/g, "");
  if (digits.length >= 4) {
    const tail = digits.slice(-4);
    const hh = Number(tail.slice(0, 2));
    const mm = Number(tail.slice(2, 4));
    if (hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59) {
      return `${tail.slice(0, 2)}:${tail.slice(2, 4)}`;
    }
  }

  const parsed = Date.parse(str);
  if (Number.isFinite(parsed)) {
    return new Date(parsed).toLocaleTimeString("ko-KR", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false
    });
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

function elapsedMinutesFrom(baseMins, nowMins) {
  if (typeof baseMins !== "number" || typeof nowMins !== "number") return null;
  let diff = nowMins - baseMins;
  if (diff < -720) diff += 1440;
  if (diff > 720) diff -= 1440;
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

/**
 * 4단계(BLANK | PRE_DEPARTURE | SHOW_MAP | LANDED) 및 진행률 계산
 */
function computeFlightStageState(item, now = new Date()) {
  const actualHhMm = formatTimeHhMm(item.actualTakeoffTime);
  const effectiveSchedHhMm = formatTimeHhMm(item.revisedTakeoffTime || item.takeoffTime);
  const isDepartedByStatus = Boolean(actualHhMm) || /출발|이륙|DEPART/i.test(item.statusText || "");
  const flightKey = getFlightKey(item);
  const isAdsbLanded = Boolean(adsbLandedByFlight.get(flightKey));

  // 3 & 4단계: 이륙 이후(SHOW_MAP -> LANDED)
  if (isDepartedByStatus) {
    const takeoffHhMm = actualHhMm || effectiveSchedHhMm;
    const takeoffMins = timeToMinutes(takeoffHhMm);
    const nowMins = getKstNowMinutes(now);

    if (takeoffMins !== null) {
      const elapsed = elapsedMinutesFrom(takeoffMins, nowMins);
      const etaMins = takeoffMins + FLIGHT_DURATION_MINUTES;
      const etaHhMm = formatMinutesToHhMm(etaMins);

      const diffToEta = nowMins - etaMins;
      const wrappedDiffToEta =
        diffToEta < -720 ? diffToEta + 1440 : diffToEta > 720 ? diffToEta - 1440 : diffToEta;

      const isNearCrkArrival =
        wrappedDiffToEta >= -LANDING_WINDOW_BEFORE_MIN &&
        wrappedDiffToEta <= LANDING_WINDOW_AFTER_MIN;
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

  // 1 & 2단계: 이륙 전(BLANK vs PRE_DEPARTURE)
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

function groupCodeshareRows(items) {
  const consumedCanonicals = new Set();
  const grouped = [];

  for (const item of items) {
    const canon = canonicalFlightCode(item.code);
    if (consumedCanonicals.has(canon)) continue;

    const matchingGroup = (CODESHARE_GROUPS || []).find((group) =>
      group.some((memberCode) => canonicalFlightCode(memberCode) === canon)
    );

    if (!matchingGroup) {
      consumedCanonicals.add(canon);
      grouped.push({
        ...item,
        codes: [item.code],
        airlines: [
          {
            code: item.code,
            airline: item.airline,
            logoKey: item.logoKey
          }
        ]
      });
      continue;
    }

    const groupCanonSet = new Set(matchingGroup.map(canonicalFlightCode));
    const members = items.filter((candidate) =>
      groupCanonSet.has(canonicalFlightCode(candidate.code))
    );

    members.sort((a, b) => {
      const idxA = matchingGroup.findIndex(
        (c) => canonicalFlightCode(c) === canonicalFlightCode(a.code)
      );
      const idxB = matchingGroup.findIndex(
        (c) => canonicalFlightCode(c) === canonicalFlightCode(b.code)
      );
      return (idxA === -1 ? 999 : idxA) - (idxB === -1 ? 999 : idxB);
    });

    for (const m of members) {
      consumedCanonicals.add(canonicalFlightCode(m.code));
    }

    const lead = members[0] || item;
    const scheduled = members.find((m) => m.takeoffTime)?.takeoffTime || lead.takeoffTime || "";
    const revised =
      members.find((m) => m.revisedTakeoffTime)?.revisedTakeoffTime ||
      lead.revisedTakeoffTime ||
      "";
    const actual =
      members.find((m) => m.actualTakeoffTime)?.actualTakeoffTime ||
      lead.actualTakeoffTime ||
      "";
    const statusText =
      members.find((m) => m.statusText)?.statusText || lead.statusText || "";

    grouped.push({
      ...lead,
      code: members.map((m) => m.code).join(" / "),
      codes: members.map((m) => m.code),
      airlines: members.map((m) => ({
        code: m.code,
        airline: m.airline,
        logoKey: m.logoKey
      })),
      takeoffTime: scheduled,
      revisedTakeoffTime: revised,
      actualTakeoffTime: actual,
      statusText
    });
  }

  return grouped;
}

function sortFlightsForDisplay(items) {
  return [...items].sort((a, b) => {
    const rankA = REGION_ORDER[a.regionGroup] ?? 99;
    const rankB = REGION_ORDER[b.regionGroup] ?? 99;
    if (rankA !== rankB) return rankA - rankB;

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

function renderTakeoffTimeHtml(item) {
  const scheduled = formatTimeHhMm(item.takeoffTime);
  const revised = formatTimeHhMm(item.revisedTakeoffTime);
  const actual = formatTimeHhMm(item.actualTakeoffTime);

  if (actual) {
    const prevBase = revised && revised !== scheduled ? revised : scheduled;
    const strikeHtml =
      prevBase && prevBase !== actual
        ? `<span class="time-scheduled-strike">${prevBase}</span>`
        : "";
    return `
      <div class="takeoff-time-group">
        ${strikeHtml}
        <span class="time-actual-takeoff">이륙 ${actual}</span>
      </div>
    `;
  }

  if (revised && scheduled && revised !== scheduled) {
    return `
      <div class="takeoff-time-group">
        <span class="time-scheduled-strike">${scheduled}</span>
        <span class="time-estimated">${revised}</span>
      </div>
    `;
  }

  const displayTime = revised || scheduled || "-";
  return `
    <div class="takeoff-time-group">
      <span class="time-estimated">${displayTime}</span>
    </div>
  `;
}

function renderShowMapHtml(item, stageState) {
  const startPt = AIRPORT_POINTS[item.originCode] || AIRPORT_POINTS.ICN;
  const endPt = AIRPORT_POINTS.CRK;
  const t = Math.max(0, Math.min(1, stageState.progressPct / 100));

  const ctrlX = (startPt.x + endPt.x) / 2;
  const ctrlY = Math.min(startPt.y, endPt.y) - 18;
  const oneMinusT = 1 - t;
  const planeX =
    oneMinusT * oneMinusT * startPt.x +
    2 * oneMinusT * t * ctrlX +
    t * t * endPt.x;
  const planeY =
    oneMinusT * oneMinusT * startPt.y +
    2 * oneMinusT * t * ctrlY +
    t * t * endPt.y;

  const etaLabel = stageState.etaHhMm ? `도착예정 ${stageState.etaHhMm}` : "";

  return `
    <div class="showmap-box">
      <div class="showmap-meta">
        <span><strong>쇼맵</strong> · 진행률 ${stageState.progressPct}%</span>
        <span>${etaLabel}</span>
      </div>
      <svg class="showmap-svg" viewBox="0 0 300 76" aria-label="경로 진행 쇼맵">
        <path
          d="M ${startPt.x} ${startPt.y} Q ${ctrlX} ${ctrlY} ${endPt.x} ${endPt.y}"
          fill="none"
          stroke="#cbd5e1"
          stroke-width="2.5"
          stroke-dasharray="4 3"
        />
        <circle cx="${startPt.x}" cy="${startPt.y}" r="4" fill="#0f172a" />
        <text x="${startPt.x}" y="${startPt.y + 13}" text-anchor="middle" font-size="9" fill="#334155">${startPt.label}</text>
        <circle cx="${endPt.x}" cy="${endPt.y}" r="4" fill="#0284c7" />
        <text x="${endPt.x}" y="${endPt.y + 13}" text-anchor="middle" font-size="9" fill="#0369a1">${endPt.label}</text>
        <g transform="translate(${planeX.toFixed(1)}, ${planeY.toFixed(1)})">
          <circle r="6.5" fill="#0284c7" opacity="0.18" />
          <circle r="4" fill="#0284c7" />
        </g>
      </svg>
      <div class="showmap-disclaimer">
        이륙시각 및 예상비행시간 기준 추정치로 실제 위치·착륙시점과 다를 수 있습니다.
      </div>
    </div>
  `;
}

function renderStatusBadgeHtml(item, stageState) {
  if (stageState.stage === "LANDED") {
    const etaText = stageState.etaHhMm ? ` (${stageState.etaHhMm})` : "";
    const srcText = stageState.source === "ADS-B" ? "ADS-B 감지" : "추정치 기준";
    return `
      <div class="stage-cell">
        <span class="status-badge status-landed">착륙${etaText}</span>
        <div class="showmap-disclaimer">${srcText} · 실제 착륙시점과 다를 수 있습니다.</div>
      </div>
    `;
  }

  if (stageState.stage === "SHOW_MAP") {
    return renderShowMapHtml(item, stageState);
  }

  if (stageState.stage === "PRE_DEPARTURE") {
    return `<span class="status-badge status-predeparture">이륙전</span>`;
  }

  return `<span class="status-badge status-blank">공백</span>`;
}

function renderAirlineCellHtml(item) {
  const list = Array.isArray(item.airlines) && item.airlines.length > 0
    ? item.airlines
    : [{ code: item.code, airline: item.airline, logoKey: item.logoKey }];

  const parts = list.map((entry) => {
    const mark = AIRLINE_MARKS[entry.logoKey] || "";
    return `
      <span class="airline-banner">
        ${mark}
        <span>${entry.airline}</span>
      </span>
    `;
  });

  return `
    <div style="display:inline-flex;align-items:center;justify-content:center;gap:8px;flex-wrap:wrap;">
      ${parts.join(`<span style="font-weight:800;color:#64748b;">/</span>`)}
    </div>
  `;
}

function renderTable() {
  const fragment = document.createDocumentFragment();
  let prevGroup = null;
  const now = new Date();

  if (!Array.isArray(activeFlights) || activeFlights.length === 0) {
    const tr = document.createElement("tr");
    tr.innerHTML = `<td colspan="4" class="empty-row">조회된 야간 출발 항공편이 없습니다.</td>`;
    fragment.appendChild(tr);
    tbody.innerHTML = "";
    tbody.appendChild(fragment);
    return;
  }

  activeFlights.forEach((item) => {
    const isNewGroup = prevGroup !== null && prevGroup !== item.regionGroup;
    prevGroup = item.regionGroup;
    const stageState = computeFlightStageState(item, now);

    const tr = document.createElement("tr");
    if (isNewGroup) tr.classList.add("group-start");

    tr.innerHTML = `
      <td rowspan="2">
        <div class="flight-code">${item.code}</div>
        ${renderTakeoffTimeHtml(item)}
      </td>
      <td colspan="2">${renderAirlineCellHtml(item)}</td>
      <td rowspan="2">${renderStatusBadgeHtml(item, stageState)}</td>
    `;

    const subTr = document.createElement("tr");
    subTr.innerHTML = `
      <td><div class="place-main">${item.origin}</div></td>
      <td><div class="place-main">${item.destination}</div></td>
    `;

    fragment.appendChild(tr);
    fragment.appendChild(subTr);
  });

  tbody.innerHTML = "";
  tbody.appendChild(fragment);
}

function mapRawFlightsToViewItems(flights) {
  const byCanonical = new Map(
    (flights || []).map((f) => [canonicalFlightCode(f.fnumber || f.flightId || f.code), f])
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
      destination: matched.arrivedKor
        ? `${matched.arrivedKor} (${destCode})`
        : (meta.destination || destCode),
      takeoffTime: scheduled,
      revisedTakeoffTime: revised,
      actualTakeoffTime: actual,
      statusText: getStatusText(matched),
      regionGroup
    });
  }

  return sortFlightsForDisplay(groupCodeshareRows(matchedItems));
}

function formatClockWithSeconds(ms) {
  return new Date(ms).toLocaleTimeString("ko-KR", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit"
  });
}

/**
 * 수동 새로고침 / 출발이륙시간 & 진행률(위치) 갱신 전용
 * (ADS-B 콜사인 조회는 하지 않고, 현재 시각 기준 달성률·위치만 다시 계산)
 */
async function refreshDepartureTimes() {
  if (isRefreshing) return;
  isRefreshing = true;
  if (refreshBtn) {
    refreshBtn.disabled = true;
    refreshBtn.textContent = "조회 중...";
  }
  if (refreshStatusText) {
    refreshStatusText.textContent = "출발·이륙시간 및 위치 갱신 중...";
  }

  try {
    const dateStr = typeof getKstDateString === "function" ? getKstDateString() : "";
    const res = await fetchConsolidatedFlights({
      date: dateStr,
      city: "CRK",
      watchlist: TARGET_CODES
    });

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

/**
 * 별도 3분 간격 ADS-B 폴링 루프:
 * 각 편 '실제 이륙 시각 + 3시간(180분)' 경과 후부터 조회하며,
 * 착륙으로 판별되면 해당 편은 더 이상 조회하지 않음.
 */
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
        continue; // 이미 착륙 판별된 편은 조회 중단
      }

      const takeoffHhMm = formatTimeHhMm(item.actualTakeoffTime);
      const takeoffMins = timeToMinutes(takeoffHhMm);
      if (takeoffMins === null) continue;

      const elapsedMin = elapsedMinutesFrom(takeoffMins, nowMins);
      if (typeof elapsedMin !== "number" || elapsedMin < ADSB_START_AFTER_TAKEOFF_MIN) {
        continue; // 실제 이륙 시각 + 3시간 이전 편은 제외
      }

      const lastPollAt = lastAdsbPollAtByFlight.get(flightKey) || 0;
      if (nowMs - lastPollAt < ADSB_POLL_INTERVAL_MS) {
        continue; // 3분 간격 준수
      }

      lastAdsbPollAtByFlight.set(flightKey, nowMs);
      const callsign = Array.isArray(item.codes) && item.codes.length > 0 ? item.codes[0] : item.code;
      const landed = await checkAdsbLandingSignal(callsign);

      if (landed) {
        adsbLandedByFlight.set(flightKey, true);
        anyChanged = true;
      }
    }

    if (anyChanged) {
      renderTable();
    }
  } finally {
    isPollingAdsb = false;
  }
}

if (refreshBtn) {
  refreshBtn.addEventListener("click", refreshDepartureTimes);
}

// 초기 진입 시 캐시된 야간 항공편이 있으면 즉시 먼저 그려 체감 속도 향상
const initialDateStr = typeof getKstDateString === "function" ? getKstDateString() : "";
const cachedFlights = readCachedFlights(initialDateStr, "CRK");
if (cachedFlights && cachedFlights.length > 0) {
  activeFlights = mapRawFlightsToViewItems(cachedFlights);
}
renderTable();

// 출발·이륙시간 및 위치 갱신 루프
refreshDepartureTimes();
setInterval(refreshDepartureTimes, POLL_MS || 60 * 1000);

// ADS-B 콜사인 3분 간격 폴링 루프(수동 새로고침 버튼과 분리)
pollAdsbForEligibleFlights();
setInterval(pollAdsbForEligibleFlights, ADSB_POLL_INTERVAL_MS);
