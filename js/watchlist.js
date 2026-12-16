import { WATCHLIST_CONFIG as CFG } from "./watchlist-config.js";

export function getKstNow(baseDate = new Date()) {
  const utcMs = baseDate.getTime() + baseDate.getTimezoneOffset() * 60000;
  return new Date(utcMs + 9 * 3600 * 1000);
}

export function formatYmd(dateObj) {
  const y = dateObj.getFullYear();
  const m = String(dateObj.getMonth() + 1).padStart(2, "0");
  const d = String(dateObj.getDate()).padStart(2, "0");
  return `${y}${m}${d}`;
}

export function getEffectiveServiceDateStr(now = new Date()) {
  const kst = getKstNow(now);
  const serviceDate = new Date(kst.getTime());
  if (kst.getHours() < CFG.dayRolloverHour) {
    serviceDate.setDate(serviceDate.getDate() - 1);
  }
  return formatYmd(serviceDate);
}

export function parseTimeToServiceMinutes(timeStr) {
  if (!timeStr || typeof timeStr !== "string") return null;
  const digits = timeStr.replace(/\D/g, "");
  if (digits.length < 4) return null;

  const hh = Number(digits.slice(0, 2));
  const mm = Number(digits.slice(2, 4));
  if (Number.isNaN(hh) || Number.isNaN(mm) || hh > 23 || mm > 59) return null;

  let totalMinutes = hh * 60 + mm;
  if (hh < CFG.dayRolloverHour) {
    totalMinutes += 24 * 60;
  }
  return totalMinutes;
}

export function isWithinScheduledWindow(scheduledTimeStr) {
  const mins = parseTimeToServiceMinutes(scheduledTimeStr);
  if (mins === null) return false;
  const startMins = CFG.windowStartHour * 60;
  const endMins = (24 + CFG.windowEndHour) * 60;
  return mins >= startMins && mins <= endMins;
}

export function isWithinPollWindow(now = new Date()) {
  const kst = getKstNow(now);
  const minutes = kst.getHours() * 60 + kst.getMinutes();
  return minutes >= CFG.pollWindowStartMinutes || minutes < CFG.pollWindowEndMinutes;
}

// 조회 종료 후에도 마지막 상태를 보여주는 시간대 (19:30 ~ 익일 09:00)
export function isWithinViewWindow(now = new Date()) {
  const kst = getKstNow(now);
  const minutes = kst.getHours() * 60 + kst.getMinutes();
  return minutes >= CFG.pollWindowStartMinutes || minutes < CFG.viewWindowEndMinutes;
}

export function isWithinObserveWindow(now = new Date()) {
  const kst = getKstNow(now);
  const minutes = kst.getHours() * 60 + kst.getMinutes();
  return minutes >= CFG.observeStartMinutes || minutes < CFG.observeEndMinutes;
}

export function getDeparturePollIntervalMs(now = new Date()) {
  return isWithinPollWindow(now) ? CFG.peakPollIntervalMs : CFG.outsideWindowCheckIntervalMs;
}

export class WatchlistController {
  constructor() {
    this.serviceDate = getEffectiveServiceDateStr();
    this.snapshotDate = ""; // 조회 종료 후 저장된 마지막 값을 이미 받은 기준일
    this.flightsMap = new Map();
    this.departedFlightCodes = new Set();
    // 조회 한도/오류로 최신 값을 못 받은 출발지 그룹 (화면에 안내 문구를 띄운다)
    this.sourceNotices = { icn: false, kac: false };
    this.hasFetched = false; // 오늘 조회가 한 번이라도 끝났는지 (빈 목록 안내 문구용)
    this._initBaseFlights();
  }

  // 한도(limited/rateLimited)나 오류로 최신 값을 못 받은 출발지가 있으면 안내 문구를 돌려준다
  getSourceNotice() {
    const names = [];
    if (this.sourceNotices.icn) names.push("인천");
    if (this.sourceNotices.kac) names.push("청주·부산");
    if (names.length === 0) return "";
    return `${names.join("·")}발 정보를 일시적으로 불러오지 못했습니다. 잠시 후 다시 확인됩니다.`;
  }

  async _fetchSource(key, url) {
    try {
      const r = await fetch(url);
      let data = {};
      try {
        data = await r.json();
      } catch (_) {
        data = {};
      }
      this.sourceNotices[key] = !r.ok || Boolean(data.limited) || Boolean(data.rateLimited);
      const list = data.flights || [];
      // 인천 응답에는 출발지가 없으므로 표시를 붙인다 (청주·부산은 응답에 들어 있다)
      return key === "icn" ? list.map((row) => ({ ...row, origin: "ICN" })) : list;
    } catch (_) {
      this.sourceNotices[key] = true;
      return [];
    }
  }

  _initBaseFlights() {
    this.flightsMap.clear();
    this.departedFlightCodes.clear();
    for (const item of CFG.baseFlights) {
      // 설정 배열을 직접 건드리지 않도록 공동운항 목록은 복사해서 쓴다
      this.flightsMap.set(item.representative, this._newFlightState({ ...item, codeshares: [...item.codeshares] }));
    }
  }

  resetForDateIfNeeded(now = new Date()) {
    const nextDate = getEffectiveServiceDateStr(now);
    if (nextDate !== this.serviceDate) {
      this.serviceDate = nextDate;
      this.hasFetched = false;
      this._initBaseFlights();
    }
    return this.serviceDate;
  }

  // 공백을 없애고 대문자로 맞추며, 항공사 코드 뒤 번호의 앞자리 0을 지운다 (인천 응답의 LJ045 → LJ45)
  _normalizeCode(raw) {
    return String(raw || "")
      .replace(/\s+/g, "")
      .toUpperCase()
      .replace(/^([A-Z0-9]{2})0+(?=\d)/, "$1");
  }

  // 이미 등록된 편 중 이 편명(공동운항 포함)을 가진 편의 대표 편명
  _findRepresentative(code) {
    if (!code) return null;
    for (const [rep, flight] of this.flightsMap.entries()) {
      if (flight.codeshares.includes(code)) return rep;
    }
    return null;
  }

  _newFlightState(base) {
    return {
      ...base,
      flightNumber: base.representative,
      scheduledTime: "",
      estimatedTime: "",
      actualTakeoffTime: "",
      hasActualTakeoff: false,
      landedAt: null,
      isLanded: false,
      expiredAfterLanding: false,
      inWindow: false,
    };
  }

  // 출발 조회 행을 (출발지, 예정시각)이 같은 것끼리 묶는다. 같은 비행기의 공동운항 편명(예: LJ45 + KE5763)이 한 묶음이 된다.
  _groupRows(rows) {
    const groups = new Map();
    for (const row of rows) {
      const codes = (Array.isArray(row.flightNumbers) && row.flightNumbers.length > 0
        ? row.flightNumbers
        : [row.flightNumber]
      )
        .map((c) => this._normalizeCode(c))
        .filter(Boolean);
      if (codes.length === 0) continue;

      const origin = String(row.origin || "").toUpperCase();
      const key = `${origin}|${row.scheduledTime || ""}`;
      let g = groups.get(key);
      if (!g) {
        g = { origin, codes: [], rows: [] };
        groups.set(key, g);
      }
      for (const c of codes) if (!g.codes.includes(c)) g.codes.push(c);
      g.rows.push({ row, codes });
    }
    return Array.from(groups.values());
  }

  // 기본 목록에 없는 편을 등록하거나, 이미 등록된 편에 새 공동운항 편명을 합친다.
  // 대한항공(KE)은 공동운항으로만 보고, 같은 묶음에 다른 항공사 편이 없으면 대한항공 단독 운항으로 본다.
  _registerGroup(group) {
    const sharePrefix = CFG.codeshareOnlyPrefix;
    const operating = group.codes.filter((c) => !c.startsWith(sharePrefix));
    const lead = operating[0] || group.codes[0];

    let rep = null;
    for (const code of group.codes) {
      rep = this._findRepresentative(code);
      if (rep) break;
    }

    if (rep) {
      const flight = this.flightsMap.get(rep);
      for (const code of group.codes) {
        if (!flight.codeshares.includes(code)) flight.codeshares.push(code);
      }
      // 먼저 대한항공 단독으로 잡혔다가 운항 항공사 편이 뒤늦게 확인되면 대표 편명을 바꾼다
      if (flight.autoRegistered && flight.representative.startsWith(sharePrefix) && operating[0]) {
        const meta = this._airlineMeta(operating[0]);
        if (meta) {
          this.flightsMap.delete(rep);
          flight.representative = operating[0];
          flight.flightNumber = operating[0];
          flight.airline = meta.airline;
          flight.icao = meta.icao + this._callsignNumber(operating[0]);
          this.flightsMap.set(operating[0], flight);
          if (this.departedFlightCodes.has(rep)) {
            this.departedFlightCodes.delete(rep);
            this.departedFlightCodes.add(operating[0]);
          }
          rep = operating[0];
        }
      }
      return rep;
    }

    const meta = this._airlineMeta(lead);
    if (!meta) return null; // 항공사가 고정이므로 목록에 없는 코드는 무시한다

    const base = {
      representative: lead,
      codeshares: [lead, ...group.codes.filter((c) => c !== lead)],
      origin: group.origin,
      airline: meta.airline,
      durationMinutes: CFG.defaultDurationMinutes[group.origin] || CFG.fallbackDurationMinutes,
      icao: meta.icao + this._callsignNumber(lead),
      autoRegistered: true,
    };
    this.flightsMap.set(lead, this._newFlightState(base));
    return lead;
  }

  _airlineMeta(code) {
    const m = /^([A-Z0-9]{2})\d+/.exec(code || "");
    return m ? CFG.airlineCodes[m[1]] || null : null;
  }

  _digitsOf(code) {
    // 항공사 코드(2글자) 뒤의 편 번호만 꺼낸다 (7C2187 → 2187)
    const m = /^[A-Z0-9]{2}(\d+)/.exec(code || "");
    return m ? m[1] : "";
  }

  // 항공기가 보내는 콜사인은 번호가 3자리 미만이면 0으로 채운다 (LJ45 → JNA045)
  _callsignNumber(code) {
    return this._digitsOf(code).padStart(3, "0");
  }

  areAllTargetFlightsDeparted() {
    const activeFlights = Array.from(this.flightsMap.values()).filter((f) => f.inWindow);
    if (activeFlights.length === 0) return false;
    return activeFlights.every(
      (f) => f.hasActualTakeoff || this.departedFlightCodes.has(f.representative)
    );
  }

  hasUndepartedFlightsForOrigin(originCode) {
    let known = false;
    for (const f of this.flightsMap.values()) {
      if (f.origin === originCode) {
        known = true;
        if (!f.hasActualTakeoff && !this.departedFlightCodes.has(f.representative)) {
          return true;
        }
      }
    }
    // 아직 그 출발지의 편을 하나도 모르면(기본 등록이 없으므로) 처음 조회해서 찾아야 한다
    return !known;
  }

  applyDepartureRows(rows = []) {
    for (const group of this._groupRows(rows)) {
      const rep = this._registerGroup(group);
      if (!rep) continue;

      const flight = this.flightsMap.get(rep);
      // 시각은 운항 항공사 행을 우선 쓰고, 실제 이륙은 묶음 안 어느 행에서든 확인되면 인정한다
      const lead =
        group.rows.find((r) => r.codes.some((c) => !c.startsWith(CFG.codeshareOnlyPrefix))) || group.rows[0];
      const row = lead.row;
      const scheduled = row.scheduledTime || flight.scheduledTime || "";
      const estimated = row.estimatedTime || flight.estimatedTime || "";
      const actualRow = group.rows.find((r) => r.row.actualTakeoffTime && String(r.row.actualTakeoffTime).trim() !== "");
      const actual = actualRow ? String(actualRow.row.actualTakeoffTime).trim() : "";

      flight.scheduledTime = scheduled;
      flight.estimatedTime = estimated;
      flight.inWindow = isWithinScheduledWindow(scheduled);

      if (actual) {
        flight.actualTakeoffTime = actual;
        flight.hasActualTakeoff = true;
        this.departedFlightCodes.add(flight.representative);
      }
    }
  }

  async fetchDeparturesFromApi() {
    this.resetForDateIfNeeded();

    // 조회 시간대 밖에서는 서버도 공공 API를 호출하지 않는다.
    // 02:30~09:00에는 서버에 저장된 마지막 값을 기준일마다 한 번만 받아 화면에 유지한다 (실패하면 다음 확인 때 다시 시도)
    const inPoll = isWithinPollWindow();
    if (!inPoll) {
      this.sourceNotices = { icn: false, kac: false };
      if (!isWithinViewWindow() || this.snapshotDate === this.serviceDate) {
        return this.getVisibleFlights();
      }
    }

    const qs = new URLSearchParams({
      date: this.serviceDate,
      dest: CFG.destination,
    });

    const tasks = [];
    // 이번에 조회하지 않는 출발지의 오래된 실패 안내는 지운다
    this.sourceNotices = { icn: false, kac: false };

    if (this.hasUndepartedFlightsForOrigin("ICN")) {
      tasks.push(this._fetchSource("icn", `/api/icn-departures?${qs.toString()}`));
    }

    // 부산·청주는 한 번의 요청으로 함께 조회 (서버가 전체 목록을 한 번만 받아 나눠 줌)
    const kacOrigins = CFG.kacAirports.filter((o) => this.hasUndepartedFlightsForOrigin(o));
    if (kacOrigins.length > 0) {
      const kacQs = new URLSearchParams(qs);
      kacQs.set("airport", kacOrigins.join(","));
      tasks.push(this._fetchSource("kac", `/api/kac-departures?${kacQs.toString()}`));
    }

    if (tasks.length === 0) {
      return this.getVisibleFlights();
    }

    const results = await Promise.all(tasks);
    this.hasFetched = true;
    const rows = results.flat();
    this.applyDepartureRows(rows);
    if (!inPoll && rows.length > 0) this.snapshotDate = this.serviceDate;
    return this.getVisibleFlights();
  }

  getVisibleFlights() {
    return Array.from(this.flightsMap.values())
      .filter((f) => f.inWindow)
      .sort((a, b) => {
        const rank = (list, value) => {
          const i = list.indexOf(value);
          return i === -1 ? list.length : i;
        };
        const originDiff = rank(CFG.originOrder, a.origin) - rank(CFG.originOrder, b.origin);
        if (originDiff !== 0) return originDiff;
        const airlineDiff = rank(CFG.airlineOrder, a.airline) - rank(CFG.airlineOrder, b.airline);
        if (airlineDiff !== 0) return airlineDiff;
        const minA = parseTimeToServiceMinutes(a.scheduledTime) ?? 9999;
        const minB = parseTimeToServiceMinutes(b.scheduledTime) ?? 9999;
        return minA - minB;
      });
  }
}
