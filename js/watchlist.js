(function (global) {
  "use strict";

  const CFG = global.WATCHLIST_CONFIG;

  function getKstNow(baseDate = new Date()) {
    const utcMs = baseDate.getTime() + baseDate.getTimezoneOffset() * 60000;
    return new Date(utcMs + 9 * 3600 * 1000);
  }

  function formatYmd(dateObj) {
    const y = dateObj.getFullYear();
    const m = String(dateObj.getMonth() + 1).padStart(2, "0");
    const d = String(dateObj.getDate()).padStart(2, "0");
    return `${y}${m}${d}`;
  }

  // 00:00 ~ 05:59 KST는 전날 날짜를 기준일로 사용
  function getEffectiveServiceDateStr(now = new Date()) {
    const kst = getKstNow(now);
    const serviceDate = new Date(kst.getTime());
    if (kst.getHours() < CFG.dayRolloverHour) {
      serviceDate.setDate(serviceDate.getDate() - 1);
    }
    return formatYmd(serviceDate);
  }

  // "HH:MM" 또는 "HHMM" 문자열을 기준일 자정 기준 분(minute) 오프셋으로 변환
  // 20:00~23:59 -> 1200~1439, 00:00~02:00 -> 1440~1560 (익일 새벽 시간대로 정규화)
  function parseTimeToServiceMinutes(timeStr) {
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

  // 이륙 예정시간이 20:00 ~ 02:00 범위인지 판별
  function isWithinScheduledWindow(scheduledTimeStr) {
    const mins = parseTimeToServiceMinutes(scheduledTimeStr);
    if (mins === null) return false;
    const startMins = CFG.windowStartHour * 60; // 1200 (20:00)
    const endMins = (24 + CFG.windowEndHour) * 60; // 1560 (익일 02:00)
    return mins >= startMins && mins <= endMins;
  }

  // 20:00 ~ 24:00 (20:00~23:59) -> 1분, 그 외 -> 10분
  function getDeparturePollIntervalMs(now = new Date()) {
    const kst = getKstNow(now);
    const hour = kst.getHours();
    if (hour >= CFG.peakStartHour && hour < CFG.peakEndHour) {
      return CFG.peakPollIntervalMs;
    }
    return CFG.offPeakPollIntervalMs;
  }

  class WatchlistController {
    constructor() {
      this.serviceDate = getEffectiveServiceDateStr();
      this.flightsMap = new Map();
      // 실제 이륙시간이 확인되어 출발 조회에서 제외한 편명 집합
      this.departedFlightCodes = new Set();
      this._initBaseFlights();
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
            inWindow: false,
          });
        }
        return tpl.representative;
      }

      return null;
    }

    // 모든 대상 편이 실제 이륙시간을 확보했는지 확인
    areAllTargetFlightsDeparted() {
      const activeFlights = Array.from(this.flightsMap.values()).filter((f) => f.inWindow);
      if (activeFlights.length === 0) return false;
      return activeFlights.every((f) => f.hasActualTakeoff || this.departedFlightCodes.has(f.representative));
    }

    // 특정 공항(ICN, PUS, CJJ)에 아직 이륙 전인 대상 편이 남아있는지 확인
    hasUndepartedFlightsForOrigin(originCode) {
      for (const f of this.flightsMap.values()) {
        if (f.origin === originCode && f.inWindow) {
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
        // 7C2187처럼 동적 편명인데 20:00~02:00 창 밖이면 제외
        if (!inWindow && CFG.dynamicFlightTemplates[rep]) {
          this.flightsMap.delete(rep);
          continue;
        }

        flight.scheduledTime = scheduled;
        flight.estimatedTime = estimated;
        flight.inWindow = inWindow;

        // 실제 이륙시간 값이 내려온 경우에만 이륙 인정 및 조회 중단 대상 등록
        if (actual && actual.trim() !== "") {
          flight.actualTakeoffTime = actual.trim();
          flight.hasActualTakeoff = true;
          this.departedFlightCodes.add(rep);
        }
      }
    }

    async fetchDeparturesFromApi(forceBypassCache = false) {
      this.resetForDateIfNeeded();

      const qs = new URLSearchParams({
        date: this.serviceDate,
        dest: CFG.destination,
      });
      if (forceBypassCache) {
        qs.set("_t", String(Date.now()));
      }

      const tasks = [];

      if (this.hasUndepartedFlightsForOrigin("ICN")) {
        tasks.push(
          fetch(`/api/icn-departures?${qs.toString()}`)
            .then((r) => (r.ok ? r.json() : { flights: [] }))
            .then((data) => data.flights || [])
            .catch(() => [])
        );
      }

      for (const kacOrigin of CFG.kacAirports) {
        if (this.hasUndepartedFlightsForOrigin(kacOrigin)) {
          const kacQs = new URLSearchParams(qs);
          kacQs.set("airport", kacOrigin);
          tasks.push(
            fetch(`/api/kac-departures?${kacQs.toString()}`)
              .then((r) => (r.ok ? r.json() : { flights: [] }))
              .then((data) => data.flights || [])
              .catch(() => [])
          );
        }
      }

      if (tasks.length === 0) {
        return this.getVisibleFlights();
      }

      const results = await Promise.all(tasks);
      const mergedRows = results.flat();
      this.applyDepartureRows(mergedRows);

      return this.getVisibleFlights();
    }

    getVisibleFlights() {
      return Array.from(this.flightsMap.values())
        .filter((f) => f.inWindow)
        .sort((a, b) => {
          const minA = parseTimeToServiceMinutes(a.scheduledTime) ?? 9999;
          const minB = parseTimeToServiceMinutes(b.scheduledTime) ?? 9999;
          return minA - minB;
        });
    }
  }

  global.WatchlistController = WatchlistController;
  global.WatchlistTimeUtils = {
    getKstNow,
    getEffectiveServiceDateStr,
    parseTimeToServiceMinutes,
    isWithinScheduledWindow,
    getDeparturePollIntervalMs,
  };
})(window);
