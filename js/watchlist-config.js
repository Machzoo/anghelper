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

  // 기본 대상 항공편 (7C2187 미포함 -> API 응답에 실제 있을 때만 동적 추가)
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
      durationMinutes: 214,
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
      durationMinutes: 222,
      icao: "EOK521",
    },
  ],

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
  defaultDurationMinutes: { ICN: 245, PUS: 214, CJJ: 222 },
  fallbackDurationMinutes: 245,
};
