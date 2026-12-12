(function (global) {
  "use strict";

  const CFG = global.WATCHLIST_CONFIG;
  const { getKstNow, parseTimeToServiceMinutes, getDeparturePollIntervalMs } = global.WatchlistTimeUtils;

  class WatchlistView {
    constructor(controller, elements) {
      this.controller = controller;
      this.el = elements;
      this.selectedFlightRep = null;

      this.departureTimerId = null;
      this.landingTimerId = null;
      this.uiTickTimerId = null;

      // 착륙이 확정되어 더 이상 ADS-B를 조회하지 않을 편명 집합
      this.confirmedLandedReps = new Set();
    }

    start() {
      this._bindEvents();
      this.runDeparturePollCycle(); // 초기 1회 조회 (이후 시간대별 주기: 20~24시 1분, 그 외 10분)
      this._scheduleNextDeparturePoll();
      this._startLandingLoop();
      this._startLocalUiTick();
    }

    destroy() {
      if (this.departureTimerId) clearTimeout(this.departureTimerId);
      if (this.landingTimerId) clearInterval(this.landingTimerId);
      if (this.uiTickTimerId) clearInterval(this.uiTickTimerId);
    }

    _bindEvents() {
      if (this.el.refreshBtn) {
        // 수동 새로고침: 외부 출발/착륙 API 호출 없이 현재 데이터로 진행률 및 화면만 재계산
        this.el.refreshBtn.addEventListener("click", () => {
          this.render();
        });
      }

      if (this.el.tableBody) {
        this.el.tableBody.addEventListener("click", (e) => {
          const btn = e.target.closest("[data-show-map]");
          if (!btn) return;
          const rep = btn.getAttribute("data-show-map");
          this.selectedFlightRep = rep;
          this.renderMapPanel();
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
        // 모든 대상 편이 실제 이륙시간을 확보했으면 추가 출발 조회 중단
        if (!this.controller.areAllTargetFlightsDeparted()) {
          this._scheduleNextDeparturePoll();
        }
      }, delay);
    }

    async runDeparturePollCycle() {
      if (this.controller.areAllTargetFlightsDeparted()) {
        this.render();
        return;
      }
      await this.controller.fetchDeparturesFromApi(false);
      this.render();
    }

    _startLandingLoop() {
      this.landingTimerId = setInterval(() => {
        this.checkLandingCandidates();
      }, CFG.landingPollIntervalMs);
    }

    _startLocalUiTick() {
      // 매 30초마다 로컬 시계 기준 상태/진행률/1시간 착륙 만료 갱신 (외부 API 호출 없음)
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
      const nowMin = this._getNowServiceMinutes(now);
      return nowMin - takeoffMin;
    }

    evaluateLocalTimeStates(now = new Date()) {
      const nowMs = now.getTime();
      const flights = this.controller.getVisibleFlights();

      for (const flight of flights) {
        // 착륙 확정 후 1시간 경과 시 공백 처리
        if (flight.isLanded && flight.landedAt) {
          const elapsedLanded = nowMs - flight.landedAt;
          if (elapsedLanded >= CFG.landedDisplayDurationMs) {
            flight.isLanded = false;
            flight.landedAt = null;
            flight.expiredAfterLanding = true;
          }
          continue;
        }

        // ADS-B 없이도 "실제 이륙시간 + 소요시간" 경과 시 착륙으로 보완 확정
        if (flight.hasActualTakeoff && !this.confirmedLandedReps.has(flight.representative)) {
          const sinceTakeoff = this._minutesSinceTakeoff(flight, now);
          if (sinceTakeoff !== null && sinceTakeoff >= flight.durationMinutes) {
            this._markFlightLanded(flight, nowMs);
          }
        }
      }
    }

    _markFlightLanded(flight, landedAtMs = Date.now()) {
      flight.isLanded = true;
      flight.landedAt = landedAtMs;
      flight.expiredAfterLanding = false;
      this.confirmedLandedReps.add(flight.representative);
    }

    // 실제 이륙시간 기준 3시간(180분) 경과 후부터 3분 간격으로 ADS-B 착륙 확인
    async checkLandingCandidates() {
      const now = new Date();
      const nowMs = now.getTime();
      const flights = this.controller.getVisibleFlights();

      const targets = flights.filter((flight) => {
        if (!flight.hasActualTakeoff) return false;
        if (flight.isLanded || this.confirmedLandedReps.has(flight.representative)) return false;

        const sinceTakeoff = this._minutesSinceTakeoff(flight, now);
        if (sinceTakeoff === null) return false;

        // 소요시간 경과 시 즉시 착륙 확정
        if (sinceTakeoff >= flight.durationMinutes) {
          this._markFlightLanded(flight, nowMs);
          return false;
        }

        return sinceTakeoff >= CFG.landingCheckAfterMinutes;
      });

      for (const flight of targets) {
        try {
          const qs = new URLSearchParams({
            callsign: flight.icao || flight.representative,
          });
          const res = await fetch(`/api/adsb-landing?${qs.toString()}`);
          if (!res.ok) continue;
          const data = await res.json();
          if (data && data.landed === true) {
            this._markFlightLanded(flight, nowMs);
          }
        } catch (_) {
          // 네트워크 오류 시 다음 3분 주기에서 재시도
        }
      }

      this.render();
    }

    _computeStatusLabel(flight, now = new Date()) {
      if (flight.expiredAfterLanding) {
        return "";
      }
      if (flight.isLanded) {
        return "착륙";
      }
      // 실제 이륙시간 값이 내려온 경우에만 이륙 인정 -> 쇼맵 버튼 노출
      if (flight.hasActualTakeoff) {
        return "SHOW_MAP";
      }

      const refTime = flight.estimatedTime || flight.scheduledTime;
      const refMin = parseTimeToServiceMinutes(refTime);
      if (refMin === null) return "";

      const nowMin = this._getNowServiceMinutes(now);
      const diffToTakeoff = refMin - nowMin;

      // 이륙 예정(또는 변경) 1시간 이내 -> "이륙 전", 그 이전 -> 공백
      if (diffToTakeoff <= CFG.preDepartureLeadMinutes) {
        return "이륙 전";
      }
      return "";
    }

    _computeProgressRatio(flight, now = new Date()) {
      if (!flight.hasActualTakeoff || flight.isLanded) {
        return flight.isLanded ? 1 : 0;
      }
      const since = this._minutesSinceTakeoff(flight, now);
      if (since === null || since <= 0) return 0;
      const ratio = since / (flight.durationMinutes || 240);
      return Math.max(0, Math.min(1, ratio));
    }

    _renderTimeCell(flight) {
      const sched = flight.scheduledTime || "-";
      const est = flight.estimatedTime || "";
      const actual = flight.actualTakeoffTime || "";

      if (actual) {
        const struckPrev = est && est !== sched
          ? `<span class="time-strike">${sched}</span> <span class="time-strike">${est}</span>`
          : `<span class="time-strike">${sched}</span>`;
        return `${struckPrev} <strong class="time-actual">${actual}</strong>`;
      }

      if (est && est !== sched) {
        return `<span class="time-strike">${sched}</span> <span class="time-est">${est}</span>`;
      }

      return `<span>${sched}</span>`;
    }

    render() {
      const now = new Date();
      this.evaluateLocalTimeStates(now);
      const flights = this.controller.getVisibleFlights();

      if (this.el.tableBody) {
        this.el.tableBody.innerHTML = flights
          .map((f) => {
            const status = this._computeStatusLabel(f, now);
            const statusHtml =
              status === "SHOW_MAP"
                ? `<button type="button" class="btn-show-map" data-show-map="${f.representative}">쇼맵</button>`
                : `<span class="status-text">${status}</span>`;

            return `
              <tr data-flight="${f.representative}">
                <td>${f.origin} → ${CFG.destination}</td>
                <td>${f.representative}</td>
                <td>${this._renderTimeCell(f)}</td>
                <td>${statusHtml}</td>
              </tr>
            `;
          })
          .join("");
      }

      this.renderMapPanel(now);
    }

    renderMapPanel(now = new Date()) {
      if (!this.el.mapPanel) return;
      if (!this.selectedFlightRep) {
        this.el.mapPanel.textContent = "이륙 후 [쇼맵] 버튼을 누르면 경로 진행률이 표시됩니다.";
        return;
      }

      const flight = this.controller.flightsMap.get(this.selectedFlightRep);
      if (!flight || !flight.hasActualTakeoff || flight.isLanded || flight.expiredAfterLanding) {
        this.el.mapPanel.textContent = "진행 중인 이륙 항공편을 선택해 주세요.";
        return;
      }

      const pct = Math.round(this._computeProgressRatio(flight, now) * 100);
      this.el.mapPanel.innerHTML = `
        <div class="map-route-bar">
          <span>${flight.origin}</span>
          <div class="map-track">
            <div class="map-progress" style="width: ${pct}%;"></div>
            <span class="map-plane" style="left: ${pct}%;">✈</span>
          </div>
          <span>${CFG.destination}</span>
          <strong>${pct}%</strong>
        </div>
      `;
    }
  }

  global.WatchlistView = WatchlistView;
})(window);
