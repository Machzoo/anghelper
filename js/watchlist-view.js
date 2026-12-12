import { fetchConsolidatedFlights, getKstDateString } from "./watchlist.js";
import {
  AIRLINE_MARKS,
  CODESHARE_GROUPS,
  TARGET_FLIGHT_META,
  TARGET_CODES,
  POLL_MS
} from "./watchlist-config.js";

let isRefreshing = false;
let activeFlights = [];

const tbody = document.getElementById("watchlistBody");
const refreshBtn = document.getElementById("refreshFlightsBtn");
const refreshStatusText = document.getElementById("refreshStatusText");

const REGION_ORDER = {
  ICN: 1,
  PUS: 2,
  CJJ: 3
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
  if (!formatted) return Number.MAX_SAFE_INTEGER;
  const [hh, mm] = formatted.split(":").map(Number);
  return hh * 60 + mm;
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

/**
 * CODESHARE_GROUPS에 정의된 그룹을 기준으로 조회된 편명들을 하나의 묶음 행으로 합칩니다.
 * 그룹 내 첫 번째로 등장하는(또는 운항사 기준 선행) 편명을 대표 정보로 사용합니다.
 */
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

    // CODESHARE_GROUPS에 적힌 순서대로 정렬하되, 실제 매칭된 멤버만 포함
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
      const timeDiff = timeToMinutes(a.takeoffTime) - timeToMinutes(b.takeoffTime);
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
    const strikeHtml = prevBase && prevBase !== actual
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

function renderStatusBadgeHtml(item) {
  if (item.actualTakeoffTime || /출발|이륙|DEPART/i.test(item.statusText || "")) {
    return `<span class="status-badge status-departed">${item.statusText || "이륙 완료"}</span>`;
  }
  if (item.revisedTakeoffTime && item.revisedTakeoffTime !== item.takeoffTime) {
    return `<span class="status-badge status-delayed">${item.statusText || "시간 변경"}</span>`;
  }
  return `<span class="status-badge status-before">${item.statusText || "출발 예정"}</span>`;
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

  if (!Array.isArray(activeFlights) || activeFlights.length === 0) {
    const tr = document.createElement("tr");
    tr.innerHTML = `<td colspan="4" class="empty-row">조회된 출발 항공편이 없습니다.</td>`;
    fragment.appendChild(tr);
    tbody.innerHTML = "";
    tbody.appendChild(fragment);
    return;
  }

  activeFlights.forEach((item) => {
    const isNewGroup = prevGroup !== null && prevGroup !== item.regionGroup;
    prevGroup = item.regionGroup;

    const tr = document.createElement("tr");
    if (isNewGroup) tr.classList.add("group-start");

    tr.innerHTML = `
      <td rowspan="2">
        <div class="flight-code">${item.code}</div>
        ${renderTakeoffTimeHtml(item)}
      </td>
      <td colspan="2">${renderAirlineCellHtml(item)}</td>
      <td rowspan="2">${renderStatusBadgeHtml(item)}</td>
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

function formatClockWithSeconds(ms) {
  return new Date(ms).toLocaleTimeString("ko-KR", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit"
  });
}

async function refreshDepartureTimes() {
  if (isRefreshing) return;
  isRefreshing = true;
  refreshBtn.disabled = true;
  refreshBtn.textContent = "조회 중...";
  refreshStatusText.textContent = "출발시간 조회 중...";

  try {
    const dateStr = typeof getKstDateString === "function" ? getKstDateString() : "";
    const res = await fetchConsolidatedFlights({
      date: dateStr,
      city: "CRK",
      watchlist: TARGET_CODES
    });

    const flights = Array.isArray(res?.flights) ? res.flights : [];
    const byCanonical = new Map(
      flights.map((f) => [canonicalFlightCode(f.fnumber || f.flightId || f.code), f])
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

    const groupedItems = groupCodeshareRows(matchedItems);
    activeFlights = sortFlightsForDisplay(groupedItems);
    renderTable();
    refreshStatusText.textContent = `갱신: ${formatClockWithSeconds(Date.now())}`;
  } catch (err) {
    console.error("출발시간 조회 오류:", err);
    refreshStatusText.textContent = "조회 오류";
  } finally {
    isRefreshing = false;
    refreshBtn.disabled = false;
    refreshBtn.textContent = "시간 새로고침";
  }
}

refreshBtn.addEventListener("click", refreshDepartureTimes);

renderTable();
refreshDepartureTimes();
setInterval(refreshDepartureTimes, POLL_MS);
