export const WATCHLIST_CONFIG = {
  destination: "CRK",
  kacAirports: ["PUS", "CJJ"],

  // 이륙 예정시간 필터 구간 (20:00 ~ 익일 02:00)
  windowStartHour: 20,
  windowEndHour: 2,

  // 기준일 롤오버 시각 (00:00 ~ 08:59 KST는 전날 기준). 조회가 끝난 뒤에도 09:00까지는 마지막 상태를 보여준다
  dayRolloverHour: 9,

  // 출발 조회는 19:30 ~ 익일 02:30 (KST)에만 한다. 서버도 같은 시간대에만 공공 API를 호출한다.
  // 시간대 안에서는 1분마다 우리 서버 캐시를 확인하고(공공 API 호출 수와 무관), 밖에서는 5분마다 시간대 진입만 확인한다.
  pollWindowStartMinutes: 19 * 60 + 30,
  pollWindowEndMinutes: 2 * 60 + 30,
  peakPollIntervalMs: 60 * 1000,
  outsideWindowCheckIntervalMs: 5 * 60 * 1000,

  // 조회 종료(02:30) 이후 09:00까지는 서버에 저장된 마지막 값을 한 번만 받아 화면에 유지한다 (공공 API 호출 없음)
  viewWindowEndMinutes: 9 * 60,

  // ADS-B 관찰 기록 호출 시간대 (20:00 ~ 익일 04:00). 서버도 같은 시간대에만 기록한다
  observeStartMinutes: 20 * 60,
  observeEndMinutes: 4 * 60,
  observeIntervalMs: 60 * 1000,

  // 착륙 감지: 이륙 후 180분 경과 시점부터 3분 간격. 착륙 표시는 그날 기준일이 끝나는 09:00까지 유지한다
  landingCheckAfterMinutes: 180,
  landingPollIntervalMs: 3 * 60 * 1000,

  // 이륙 예정/변경 1시간 전부터 "이륙 전"
  preDepartureLeadMinutes: 60,

  // 표시 순서: 출발지 → 항공사 → 예정시각 순으로 정렬한다 (출발지가 바뀌는 곳에는 굵은 구분선)
  originOrder: ["ICN", "PUS", "CJJ"],
  airlineOrder: ["제주항공", "진에어", "아시아나항공", "에어로케이"],

  // 항공편 목록은 출발 조회에서 클락행으로 잡힌 편만 자동 등록한다 (미리 등록해 두는 편 없음)
  baseFlights: [],

  // 기본 목록에 없는 편(편명 변경, 추가 편)은 출발 조회에서 잡히면 자동으로 등록한다.
  // 항공사 코드 → 항공사 이름 / 콜사인 접두어. 대한항공(KE)은 공동운항으로만 붙고, 짝이 없으면 대한항공 단독 운항으로 본다.
  airlineCodes: {
    LJ: { airline: "진에어", icao: "JNA" },
    OZ: { airline: "아시아나항공", icao: "AAR" },
    "7C": { airline: "제주항공", icao: "JJA" },
    RF: { airline: "에어로케이", icao: "EOK" },
    KE: { airline: "대한항공", icao: "KAL" },
  },
  codeshareOnlyPrefix: "KE",
  // 자동 등록 편의 비행시간(분): 출발지별 기본값
  // (부산·청주는 2026-12-09~17 실제 평균. 인천은 출발 시각이 게이트 출발 기준이라 이륙 기준 평균 약 226분에 지상 이동을 더한 245분)
  defaultDurationMinutes: { ICN: 245, PUS: 213, CJJ: 221 },
  fallbackDurationMinutes: 245,

  // ADS-B 신호 기반 착륙 판정·진행률 (끄면 기존 방식: 콜사인 조회 + 시간 계산만 사용)
  // 판정 기준(고도·무신호 시간·남은 시간표)은 서버 api/_landing.js의 LANDING_RULES에 있다
  adsbTrack: {
    enabled: true,
    pollIntervalMs: 60 * 1000,
    // 이륙 후 이 시간(분) 동안은 신호를 조회하지 않는다 (순항 중이라 신호가 잡히지 않음)
    startAfterTakeoffMinutes: 170,
    // 처음 신호가 잡혀도 착륙 전에는 이 값을 넘지 않는다 (착륙 확인 때 100%)
    maxProgressBeforeLanded: 99,
  },
};
