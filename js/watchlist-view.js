import { WATCHLIST_CONFIG as CFG } from "./watchlist-config.js";
import {
  WatchlistController,
  getKstNow,
  parseTimeToServiceMinutes,
  getDeparturePollIntervalMs,
  isWithinPollWindow,
  isWithinViewWindow,
  isWithinObserveWindow,
} from "./watchlist.js";

const AIRLINE_LOGOS = {
  진에어: "jpg/jin.jpg",
  아시아나항공: "jpg/asiana.jpg",
  제주항공: "jpg/jeju.jpg",
  에어로케이: "jpg/aerok.jpg",
  대한항공: "jpg/korean.jpg",
};

// 코드쉐어 편명 접두어 → 항공사명 (공동운항 표시용)
const AIRLINE_BY_PREFIX = {
  KE: "대한항공",
  LJ: "진에어",
  OZ: "아시아나항공",
  "7C": "제주항공",
  RF: "에어로케이",
};

const AIRPORT_NAMES = {
  ICN: "인천",
  PUS: "부산",
  CJJ: "청주",
  CRK: "클락",
};

class WatchlistView {
  constructor(controller, elements) {
    this.controller = controller;
    this.el = elements;
    this.selectedFlightRep = null;

    this.departureTimerId = null;
    this.landingTimerId = null;
    this.uiTickTimerId = null;
    this.confirmedLandedReps = new Set();
    // ADS-B 추적 결과 (정규화한 콜사인 → 추적 정보)
    this.tracks = new Map();
    this.trackTimerId = null;
  }

  start() {
    this._bindEvents();
    this._setStatusText("조회 중");
    this.runDeparturePollCycle();
    this._scheduleNextDeparturePoll();
    this._startLandingLoop();
    this._startLocalUiTick();
    this._startObserveLoop();
    this._startTrackLoop();
  }

  // ADS-B 관찰 기록: 20:00~04:00에 1분마다 서버를 호출한다 (서버가 1분에 한 번만 실제 조회). 결과는 화면에 쓰지 않는다
  _startObserveLoop() {
    const ping = () => {
      if (!isWithinObserveWindow()) return;
      fetch("/api/adsb-observe", { cache: "no-store" }).catch(() => {});
    };
    ping();
    this.observeTimerId = setInterval(ping, CFG.observeIntervalMs);
  }

  // ADS-B 추적 결과를 1분마다 받아 착륙 판정·진행률에 쓴다 (서버는 CDN 30초 캐시)
  _startTrackLoop() {
    const cfg = CFG.adsbTrack;
    if (!cfg || !cfg.enabled) return;
    const run = () => this.fetchTracks();
    // 화면을 연 직후에도 한 번 받아 둔다 (목록 조회가 끝난 뒤)
    setTimeout(run, 2500);
    this.trackTimerId = setInterval(run, cfg.pollIntervalMs);
  }

  _hasTrackCandidates(now = new Date()) {
    const cfg = CFG.adsbTrack;
    return this.controller.getVisibleFlights().some((f) => {
      if (!f.hasActualTakeoff || (f.isLanded && f.landSource === "track")) return false;
      const since = this._minutesSinceTakeoff(f, now);
      return since !== null && since >= cfg.startAfterTakeoffMinutes;
    });
  }

  async fetchTracks() {
    if (!this._hasTrackCandidates()) return;
    try {
      const res = await fetch("/api/adsb-track", { cache: "no-store" });
      if (!res.ok) return;
      const data = await res.json();
      if (!data || !Array.isArray(data.tracks)) return;
      this.tracks = new Map(data.tracks.map((t) => [t.cs, t]));
      this.evaluateLocalTimeStates();
      this.render();
    } catch (_) {
      // 다음 주기에서 재시도
    }
  }

  // 콜사인 비교용: 번호 앞의 0을 뗀다 (JNA045 → JNA45)
  _normCallsign(cs) {
    const m = /^([A-Z]{3})0*(\d{1,4})$/.exec(String(cs || "").trim().toUpperCase());
    return m ? m[1] + m[2] : String(cs || "").trim().toUpperCase();
  }

  _trackFor(flight) {
    if (!CFG.adsbTrack || !CFG.adsbTrack.enabled || this.tracks.size === 0) return null;
    const keys = [flight.icao, flight.representative].filter(Boolean).map((c) => this._normCallsign(c));
    for (const k of keys) {
      if (this.tracks.has(k)) return this.tracks.get(k);
    }
    // 대표 편명(예: LJ45)을 콜사인(JNA45)으로 바꾼 것도 확인
    const m = /^([A-Z0-9]{2})0*(\d{1,4})$/.exec(String(flight.representative || "").toUpperCase());
    const meta = m && CFG.airlineCodes[m[1]];
    if (meta) {
      const k = meta.icao + m[2];
      if (this.tracks.has(k)) return this.tracks.get(k);
    }
    return null;
  }

  // 신호가 최근에 있는 비행 중 편인지 (이 동안은 시간 계산만으로 착륙 처리하지 않는다)
  _hasFreshTrack(flight, nowMs, withinMin = 6) {
    const t = this._trackFor(flight);
    return !!t && t.status === "flying" && nowMs - t.lastSeen <= withinMin * 60000;
  }

  // 현지(필리핀, UTC+8) 시각 H:MM
  _formatLocalTime(ms) {
    const d = new Date(ms + 8 * 3600 * 1000);
    return `${d.getUTCHours()}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
  }

  _setStatusText(text) {
    if (this.el.statusText) {
      this.el.statusText.textContent = text;
    }
  }

  _formatTimeDisplay(raw) {
    const digits = (raw || "").replace(/\D/g, "");
    if (digits.length < 4) return raw || "";
    return `${digits.slice(0, 2)}:${digits.slice(2, 4)}`;
  }

  _formatPlace(code) {
    const upper = String(code || "").trim().toUpperCase();
    const label = AIRPORT_NAMES[upper];
    return label ? `${upper} (${label})` : upper || "-";
  }

  // 대표편명 + 공동운항 편명 (예: LJ45 / KE5763)
  _getDisplayCodes(flight) {
    const codes = [flight.representative];
    for (const code of flight.codeshares || []) {
      if (code && !codes.includes(code)) codes.push(code);
    }
    return codes;
  }

  _renderFlightCodeHtml(flight) {
    const parts = this._getDisplayCodes(flight).map(
      (code) => `<span class="code-part">${code}</span>`
    );
    return `<div class="flight-code">${parts.join('<span class="code-sep"> / </span>')}</div>`;
  }

  // 운항 항공사 + 공동운항 항공사 (예: 진에어 / 대한항공)
  _getAirlineNames(flight) {
    const names = [];
    if (flight.airline) names.push(flight.airline);
    for (const code of flight.codeshares || []) {
      const prefix = (String(code).match(/^[A-Z0-9]{2}/) || [""])[0];
      const name = AIRLINE_BY_PREFIX[prefix];
      if (name && !names.includes(name)) names.push(name);
    }
    return names;
  }

  _renderAirlineBannerHtml(airlineName) {
    const name = airlineName || "";
    const imgSrc = AIRLINE_LOGOS[name];
    const emblemHtml = imgSrc
      ? `<span class="airline-emblem"><img src="${imgSrc}" alt="${name}" loading="lazy" /></span>`
      : "";

    return `
      <div class="airline-banner">
        ${emblemHtml}
        <span>${name || "-"}</span>
      </div>
    `;
  }

  _renderAirlineHtml(flight) {
    const names = this._getAirlineNames(flight);
    if (names.length === 0) return this._renderAirlineBannerHtml("");
    const banners = names.map((n) => this._renderAirlineBannerHtml(n));
    return `<div class="airline-list">${banners.join('<span class="airline-sep">/</span>')}</div>`;
  }

  _bindEvents() {
    if (this.el.refreshBtn) {
      this.el.refreshBtn.addEventListener("click", () => {
        this.render();
        this._setStatusText("화면 갱신됨");
      });
    }

    if (this.el.tableBody) {
      this.el.tableBody.addEventListener("click", (e) => {
        const btn = e.target.closest("[data-show-map]");
        if (!btn) return;
        const rep = btn.getAttribute("data-show-map");
        this.selectedFlightRep = this.selectedFlightRep === rep ? null : rep;
        this.render();
      });
    }
  }

  _scheduleNextDeparturePoll() {
    if (this.departureTimerId) {
      clearTimeout(this.departureTimerId);
    }
    const delay = getDeparturePollIntervalMs(new Date());
    this.departureTimerId = setTimeout(async () => {
      await this.runDeparturePollCycle();
      if (!this.controller.areAllTargetFlightsDeparted()) {
        this._scheduleNextDeparturePoll();
      } else {
        this._setStatusText("출발 확인 완료");
      }
    }, delay);
  }

  async runDeparturePollCycle() {
    if (this.controller.areAllTargetFlightsDeparted()) {
      this.render();
      return;
    }

    if (!isWithinPollWindow()) {
      // 02:30~09:00: 저장된 마지막 값을 한 번 받아 그대로 보여준다 (새 조회는 하지 않음)
      if (isWithinViewWindow()) {
        await this.controller.fetchDeparturesFromApi();
        this.evaluateLocalTimeStates();
        this.render();
        this._setStatusText("마지막 상태 표시 중 (조회는 19:30부터)");
        return;
      }
      this.render();
      this._setStatusText("대기 중 (조회 시간 19:30~02:30)");
      return;
    }

    this._setStatusText("조회 중");
    await this.controller.fetchDeparturesFromApi();
    this.render();

    const kst = getKstNow();
    const hh = String(kst.getHours()).padStart(2, "0");
    const mm = String(kst.getMinutes()).padStart(2, "0");
    this._setStatusText(`대기 중 (${hh}:${mm})`);
  }

  _startLandingLoop() {
    this.landingTimerId = setInterval(() => {
      this.checkLandingCandidates();
    }, CFG.landingPollIntervalMs);
  }

  _startLocalUiTick() {
    this.uiTickTimerId = setInterval(() => {
      this.evaluateLocalTimeStates();
      this.render();
    }, 30 * 1000);
  }

  _getNowServiceMinutes(now = new Date()) {
    const kst = getKstNow(now);
    let mins = kst.getHours() * 60 + kst.getMinutes() + kst.getSeconds() / 60;
    if (kst.getHours() < CFG.dayRolloverHour) {
      mins += 24 * 60;
    }
    return mins;
  }

  _minutesSinceTakeoff(flight, now = new Date()) {
    if (!flight.hasActualTakeoff || !flight.actualTakeoffTime) return null;
    const takeoffMin = parseTimeToServiceMinutes(flight.actualTakeoffTime);
    if (takeoffMin === null) return null;
    return this._getNowServiceMinutes(now) - takeoffMin;
  }

  _markFlightLanded(flight, landedAtMs = Date.now(), source = "") {
    flight.isLanded = true;
    flight.landSource = source;
    flight.landedAt = landedAtMs;
    flight.expiredAfterLanding = false;
    this.confirmedLandedReps.add(flight.representative);
  }

  evaluateLocalTimeStates(now = new Date()) {
    const nowMs = now.getTime();

    // 기준일이 바뀌면(09:00) 전날 착륙 확인 기록을 비운다
    if (this._confirmedDate !== this.controller.serviceDate) {
      this._confirmedDate = this.controller.serviceDate;
      this.confirmedLandedReps.clear();
      this.tracks = new Map();
    }

    const flights = this.controller.getVisibleFlights();

    for (const flight of flights) {
      // 시간 계산만으로 착륙 처리했는데 신호가 최근에 다시 잡히면 비행 중으로 되돌린다
      if (flight.isLanded && flight.landSource === "time" && this._hasFreshTrack(flight, nowMs)) {
        flight.isLanded = false;
        flight.landedAt = null;
        flight.landSource = "";
        this.confirmedLandedReps.delete(flight.representative);
      }
      // 신호로 판정한 착륙이 나오면 시간 계산·조회로 처리한 착륙 시각을 신호 기준 시각으로 바꾼다
      if (flight.isLanded && flight.landSource !== "track") {
        const tr = this._trackFor(flight);
        if (tr && tr.status === "landed") this._markFlightLanded(flight, tr.landedAt || nowMs, "track");
      }
      // 착륙 표시는 기준일이 끝날 때(09:00 롤오버)까지 그대로 유지한다
      if (flight.isLanded) continue;

      // 1순위: ADS-B 신호 추적으로 판정한 착륙 (시각은 마지막 신호 기준 추정값)
      const track = this._trackFor(flight);
      if (track && track.status === "landed" && flight.hasActualTakeoff) {
        this._markFlightLanded(flight, track.landedAt || nowMs, "track");
        continue;
      }

      // 3순위: 시간 계산 (신호가 최근에 잡히는 중이면 비행 중으로 보고 미룬다)
      if (flight.hasActualTakeoff && !this.confirmedLandedReps.has(flight.representative)) {
        const sinceTakeoff = this._minutesSinceTakeoff(flight, now);
        if (sinceTakeoff !== null && sinceTakeoff >= flight.durationMinutes && !this._hasFreshTrack(flight, nowMs)) {
          this._markFlightLanded(flight, nowMs - (sinceTakeoff - flight.durationMinutes) * 60000, "time");
        }
      }
    }
  }

  async checkLandingCandidates() {
    const now = new Date();
    const nowMs = now.getTime();
    const flights = this.controller.getVisibleFlights();

    const targets = flights.filter((flight) => {
      if (!flight.hasActualTakeoff) return false;
      if (flight.isLanded || this.confirmedLandedReps.has(flight.representative)) return false;

      const sinceTakeoff = this._minutesSinceTakeoff(flight, now);
      if (sinceTakeoff === null) return false;

      if (sinceTakeoff >= flight.durationMinutes && !this._hasFreshTrack(flight, nowMs)) {
        this._markFlightLanded(flight, nowMs - (sinceTakeoff - flight.durationMinutes) * 60000, "time");
        return false;
      }

      return sinceTakeoff >= CFG.landingCheckAfterMinutes;
    });

    for (const flight of targets) {
      try {
        const qs = new URLSearchParams({ callsign: flight.icao || flight.representative });
        const res = await fetch(`/api/adsb-landing?${qs.toString()}`);
        if (!res.ok) continue;
        const data = await res.json();
        if (data && data.landed === true) {
          this._markFlightLanded(flight, nowMs, "lookup");
        }
      } catch (_) {
        // 다음 주기에서 재시도
      }
    }

    this.render();
  }

  _computeStatusLabel(flight, now = new Date()) {
    if (flight.expiredAfterLanding) return "";
    if (flight.isLanded) return "착륙";
    if (flight.hasActualTakeoff) return "SHOW_MAP";

    const refTime = flight.estimatedTime || flight.scheduledTime;
    const refMin = parseTimeToServiceMinutes(refTime);
    if (refMin === null) return "";

    const diffToTakeoff = refMin - this._getNowServiceMinutes(now);
    if (diffToTakeoff <= CFG.preDepartureLeadMinutes) {
      return "이륙 준비";
    }
    return "";
  }

  // 진행률: 신호가 있으면 (이륙 후 경과) / (경과 + 남은 시간 추정), 없으면 평균 비행시간 대비 경과.
  // 신호가 들어올 때마다 다시 계산하고, 내려가지 않으며, 착륙 확인 전에는 상한을 넘지 않는다
  _computeProgressPercent(flight, now = new Date()) {
    if (!flight.hasActualTakeoff || flight.isLanded) return 0;
    const since = this._minutesSinceTakeoff(flight, now);
    if (since === null || since <= 0) return 0;
    const cap = (CFG.adsbTrack && CFG.adsbTrack.maxProgressBeforeLanded) || 99;

    let ratio = since / (flight.durationMinutes || 240);
    const track = this._trackFor(flight);
    if (track && track.status === "flying" && typeof track.remainMin === "number") {
      const silentMin = Math.max(0, (now.getTime() - track.lastSeen) / 60000);
      const remain = Math.max(0.5, track.remainMin - silentMin);
      ratio = since / (since + remain);
    }
    let pct = Math.round(Math.max(0, Math.min(cap / 100, ratio)) * 100);
    pct = Math.max(pct, flight.progressPct || 0);
    flight.progressPct = Math.min(cap, pct);
    return flight.progressPct;
  }

  _renderTimeHtml(flight) {
    const sched = this._formatTimeDisplay(flight.scheduledTime);
    const est = this._formatTimeDisplay(flight.estimatedTime);
    const actual = this._formatTimeDisplay(flight.actualTakeoffTime);

    // 시각 아래에 상태 꼬리표를 붙인다: 예정(회색) / 지연(주황) / 변경(파랑, 앞당겨짐) / 이륙(초록)
    const tag = (cls, text) => `<span class="time-tag ${cls}">${text}</span>`;
    const wrap = (timeHtml, tagHtml) => `<span class="time-line">${timeHtml}</span>${tagHtml}`;

    // 1) 실제 이륙시간이 있으면: 예정시간 취소선 + 이륙시간
    if (actual) {
      const timeHtml =
        sched && actual !== sched
          ? `<span class="time-strike">${sched}</span> <strong class="time-actual">${actual}</strong>`
          : `<strong class="time-actual">${actual}</strong>`;
      return wrap(timeHtml, tag("tag-actual", "이륙"));
    }

    // 2) 변경시간이 있으면: 예정시간 취소선 + 변경시간 (늦어지면 지연, 빨라지면 변경)
    if (est && est !== sched) {
      const schedMin = parseTimeToServiceMinutes(flight.scheduledTime);
      const estMin = parseTimeToServiceMinutes(flight.estimatedTime);
      const earlier = schedMin !== null && estMin !== null && estMin < schedMin;
      return wrap(
        `<span class="time-strike">${sched}</span> <span class="${earlier ? "time-early" : "time-est"}">${est}</span>`,
        earlier ? tag("tag-early", "변경") : tag("tag-delay", "지연")
      );
    }

    return wrap(`<span>${sched || "-"}</span>`, sched ? tag("tag-sched", "예정") : "");
  }

  _renderStatusCellHtml(flight, status) {
    if (status === "SHOW_MAP") {
      const isOpen = this.selectedFlightRep === flight.representative;
      return `<button type="button" class="show-map-btn" data-show-map="${flight.representative}" aria-expanded="${isOpen}">${isOpen ? "닫기" : "비행 현황"}</button>`;
    }
    if (status === "착륙") {
      const timeHtml = flight.landedAt
        ? `<div class="landed-time">현지 ${this._formatLocalTime(flight.landedAt)}</div>`
        : "";
      return `<span class="status-badge status-landed">착륙</span>${timeHtml}`;
    }
    if (status === "이륙 준비") {
      return `<span class="status-badge status-before">이륙 준비</span>`;
    }
    return "";
  }

  _renderNotice() {
    const el = this.el.notice;
    if (!el) return;
    const text = this.controller.getSourceNotice();
    el.textContent = text;
    el.hidden = !text;
  }

  // 목록이 비었을 때 상황에 맞는 안내 문구
  _emptyMessage() {
    if (isWithinPollWindow()) {
      return this.controller.hasFetched
        ? "조회된 클락행 항공편이 없습니다."
        : "오늘의 항공편을 조회하는 중입니다.";
    }
    if (isWithinViewWindow()) return "표시할 항공편이 없습니다.";
    return "오늘의 항공편 조회는 19시 30분부터 가능합니다.";
  }

  render() {
    const now = new Date();
    this.evaluateLocalTimeStates(now);
    const flights = this.controller.getVisibleFlights();
    this._renderNotice();

    if (!this.el.tableBody) return;

    if (flights.length === 0) {
      this.el.tableBody.innerHTML = `<tr class="empty-row"><td colspan="4">${this._emptyMessage()}</td></tr>`;
      return;
    }

    const rowsHtml = flights
      .map((f, index) => {
        // 출발지가 바뀌는 첫 행에 굵은 구분선
        const isGroupStart = index > 0 && flights[index - 1].origin !== f.origin;
        const status = this._computeStatusLabel(f, now);
        const statusHtml = this._renderStatusCellHtml(f, status);
        const isSelected =
          this.selectedFlightRep === f.representative && f.hasActualTakeoff && !f.isLanded;
        const pct = isSelected ? this._computeProgressPercent(f, now) : 0;

        const mapRowHtml = isSelected
          ? `
            <tr class="map-detail-row">
              <td colspan="4">
                <div class="map-route-bar">
                  <span>${f.origin}</span>
                  <div class="map-track">
                    <div class="map-progress" style="width: ${pct}%;"></div>
                    <span class="map-plane" style="left: ${pct}%;">✈</span>
                  </div>
                  <span>${CFG.destination}</span>
                  <strong>${pct}%</strong>
                </div>
                <div class="map-route-note">${this._trackFor(f) ? "진행률은 항공기 신호 기준 추정치입니다." : "진행률은 출발 시각 기준 추정치입니다."}</div>
              </td>
            </tr>
          `
          : "";

        return `
          <tr data-flight="${f.representative}"${isGroupStart ? ' class="group-start"' : ""}>
            <td rowspan="2">
              ${this._renderFlightCodeHtml(f)}
              <div class="takeoff-time">${this._renderTimeHtml(f)}</div>
            </td>
            <td colspan="2">${this._renderAirlineHtml(f)}</td>
            <td rowspan="2">${statusHtml}</td>
          </tr>
          <tr>
            <td><div class="place-main">${this._formatPlace(f.origin)}</div></td>
            <td><div class="place-main">${this._formatPlace(CFG.destination)}</div></td>
          </tr>
          ${mapRowHtml}
        `;
      })
      .join("");

    this.el.tableBody.innerHTML = rowsHtml;
  }
}

document.addEventListener("DOMContentLoaded", () => {
  const controller = new WatchlistController();
  const view = new WatchlistView(controller, {
    statusText: document.getElementById("refreshStatusText"),
    refreshBtn: document.getElementById("refreshFlightsBtn"),
    tableBody: document.getElementById("watchlistBody"),
    notice: document.getElementById("flightNotice"),
  });
  view.start();
});
