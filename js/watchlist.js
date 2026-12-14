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
      return data.flights || [];
    } catch (_) {
      this.sourceNotices[key] = true;
      return [];
    }
  }

  _initBaseFlights() {
    this.flightsMap.clear();
    this.departedFlightCodes.clear();
    for (const item of CFG.baseFlights) {
      this.flightsMap.set(item.representative, {
        ...item,
        flightNumber: item.representative,
        scheduledTime: "",
        estimatedTime: "",
        actualTakeoffTime: "",
        hasActualTakeoff: false,
        landedAt: null,
        isLanded: false,
        expiredAfterLanding: false,
        inWindow: false,
      });
    }
  }

  resetForDateIfNeeded(now = new Date()) {
    const nextDate = getEffectiveServiceDateStr(now);
    if (nextDate !== this.serviceDate) {
      this.serviceDate = nextDate;
      this._initBaseFlights();
    }
    return this.serviceDate;
  }

  _matchRepresentative(rawFlightNo) {
    if (!rawFlightNo) return null;
    const normalized = String(rawFlightNo).replace(/\s+/g, "").toUpperCase();

    for (const [rep, flight] of this.flightsMap.entries()) {
      if (flight.codeshares.includes(normalized)) {
        return rep;
      }
    }

    if (CFG.dynamicFlightTemplates[normalized]) {
      const tpl = CFG.dynamicFlightTemplates[normalized];
      if (!this.flightsMap.has(tpl.representative)) {
        this.flightsMap.set(tpl.representative, {
          ...tpl,
          flightNumber: tpl.representative,
          scheduledTime: "",
          estimatedTime: "",
          actualTakeoffTime: "",
          hasActualTakeoff: false,
          landedAt: null,
          isLanded: false,
          expiredAfterLanding: false,
          inWindow: false,
        });
      }
      return tpl.representative;
    }

    return null;
  }

  areAllTargetFlightsDeparted() {
    const activeFlights = Array.from(this.flightsMap.values()).filter((f) => f.inWindow);
    if (activeFlights.length === 0) return false;
    return activeFlights.every(
      (f) => f.hasActualTakeoff || this.departedFlightCodes.has(f.representative)
    );
  }

  hasUndepartedFlightsForOrigin(originCode) {
    for (const f of this.flightsMap.values()) {
      if (f.origin === originCode) {
        if (!f.hasActualTakeoff && !this.departedFlightCodes.has(f.representative)) {
          return true;
        }
      }
    }
    return false;
  }

  applyDepartureRows(rows = []) {
    for (const row of rows) {
      const rep = this._matchRepresentative(row.flightNumber);
      if (!rep) continue;

      const flight = this.flightsMap.get(rep);
      const scheduled = row.scheduledTime || flight.scheduledTime || "";
      const estimated = row.estimatedTime || flight.estimatedTime || "";
      const actual = row.actualTakeoffTime || "";

      const inWindow = isWithinScheduledWindow(scheduled);

      flight.scheduledTime = scheduled;
      flight.estimatedTime = estimated;
      flight.inWindow = inWindow;

      if (actual && actual.trim() !== "") {
        flight.actualTakeoffTime = actual.trim();
        flight.hasActualTakeoff = true;
        this.departedFlightCodes.add(rep);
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
