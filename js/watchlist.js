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

export function getDeparturePollIntervalMs(now = new Date()) {
  const kst = getKstNow(now);
  const hour = kst.getHours();
  if (hour >= CFG.peakStartHour && hour < CFG.peakEndHour) {
    return CFG.peakPollIntervalMs;
  }
  return CFG.offPeakPollIntervalMs;
}

export class WatchlistController {
  constructor() {
    this.serviceDate = getEffectiveServiceDateStr();
    this.flightsMap = new Map();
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
      if (!inWindow && CFG.dynamicFlightTemplates[rep]) {
        this.flightsMap.delete(rep);
        continue;
      }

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

    const qs = new URLSearchParams({
      date: this.serviceDate,
      dest: CFG.destination,
    });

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
    this.applyDepartureRows(results.flat());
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
