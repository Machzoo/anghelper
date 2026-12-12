(function (global) {
  "use strict";

  const WATCHLIST_CONFIG = {
    destination: "CRK",
    kacAirports: ["PUS", "CJJ"],

    // 이륙 예정시간 필터 구간 (분 단위: 20:00 = 1200, 02:00 익일 = 1560 -> 20:00~23:59 또는 00:00~02:00)
    windowStartHour: 20,
    windowEndHour: 2, // 익일 02:00까지 허용 (20:00~24:00 및 00:00~02:00)

    // 기준일 롤오버 시각 (00:00 ~ 05:59 KST는 전날 기준)
    dayRolloverHour: 6,

    // 출발 조회 주기 (밀리초)
    peakStartHour: 20,
    peakEndHour: 24, // 20:00 ~ 23:59 (자정 전까지)
    peakPollIntervalMs: 60 * 1000, // 1분
    offPeakPollIntervalMs: 10 * 60 * 1000, // 10분

    // 착륙 감지 주기 (실제 이륙 후 180분 경과 시점부터 3분 간격)
    landingCheckAfterMinutes: 180,
    landingPollIntervalMs: 3 * 60 * 1000,
    landedDisplayDurationMs: 60 * 60 * 1000, // 착륙 후 1시간 유지

    // pre-departure ("이륙 전") 진입 기준 (이륙 예정/변경 1시간 전)
    preDepartureLeadMinutes: 60,

    // 기본 대상 항공편 (7C2187은 포함하지 않으며 API 응답에 있을 때만 동적 추가)
    // durationMinutes: 평균 비행 소요시간(분)
    baseFlights: [
      {
        representative: "LJ45",
        codeshares: ["LJ45", "KE5763"],
        origin: "ICN",
        airline: "진에어",
        durationMinutes: 240,
        icao: "JNA45",
      },
      {
        representative: "OZ707",
        codeshares: ["OZ707", "KE5655"],
        origin: "ICN",
        airline: "아시아나항공",
        durationMinutes: 240,
        icao: "AAR707",
      },
      {
        representative: "LJ641",
        codeshares: ["LJ641", "KE5765"],
        origin: "PUS",
        airline: "진에어",
        durationMinutes: 250,
        icao: "JNA641",
      },
      {
        representative: "7C2107",
        codeshares: ["7C2107"],
        origin: "ICN",
        airline: "제주항공",
        durationMinutes: 245,
        icao: "JJA2107",
      },
      {
        representative: "RF521",
        codeshares: ["RF521"],
        origin: "CJJ",
        airline: "에어로케이",
        durationMinutes: 245,
        icao: "EOK521",
      },
    ],

    // 동적 등장 가능 편명 메타데이터 (응답에 실제 존재할 때만 추가)
    dynamicFlightTemplates: {
      "7C2187": {
        representative: "7C2187",
        codeshares: ["7C2187"],
        origin: "ICN",
        airline: "제주항공",
        durationMinutes: 245,
        icao: "JJA2187",
      },
    },
  };

  global.WATCHLIST_CONFIG = WATCHLIST_CONFIG;
})(window);
