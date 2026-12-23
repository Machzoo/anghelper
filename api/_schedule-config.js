// 운항 시간표 달력 설정 (사람이 직접 고치는 파일)
// - 파일 이름이 _로 시작하므로 Vercel API 경로로 노출되지 않는다

// 항공사 코드 → 화면에 보일 이름 (API가 준 이름보다 우선한다)
export const AIRLINE_NAMES = {
  "7C": "제주항공",
  LJ: "진에어",
  KE: "대한항공",
  RF: "에어로케이",
  OZ: "아시아나항공",
  BX: "에어부산",
  TW: "티웨이항공",
  ZE: "이스타항공",
  RS: "에어서울",
};

// 화면 표시 순서 (출발지 → 항공사 → 출발 시각)
export const ORIGIN_ORDER = ["ICN", "PUS", "CJJ"];
export const ORIGIN_NAMES = { ICN: "인천", PUS: "부산", CJJ: "청주" };
export const AIRLINE_ORDER = ["7C", "LJ", "KE", "RF", "OZ", "BX", "TW", "ZE", "RS"];

// 공동운항 표시 방식: 같은 출발지·시각·운항 기간·요일에 다른 항공사 편이 겹치면 아래 항공사 코드 편을 숨긴다
export const CODESHARE_HIDE_AIRLINES = ["KE"];

// 시간표 보정 규칙. 공공데이터가 옛 행을 새 행으로 덮어써서 지난 운항일이 사라진 경우에 쓴다.
// fillDailyThrough: 해당 편(출발지·편명·시각)을 through 날짜까지 매일 운항한 것으로 채운다.
//                   기존 행은 그대로 두므로 through 다음 날부터는 API 값을 그대로 쓴다.
// 이 규칙은 2027-01-07 이후에는 화면에 영향이 없으므로 그때 지워도 된다.
export const SCHEDULE_RULES = [
  {
    type: "fillDailyThrough",
    origin: "ICN",
    flight: "7C2107",
    time: "2140",
    through: "2026-12-23",
    note: "제주항공 7C2107 21:40은 12/23까지 매일 운항 (옛 시간표가 API에서 새 행으로 덮어써짐). 12/24부터는 API 값 그대로",
  },
];

// 호출 예산 (하루). 공공데이터포털 개발계정 한도보다 훨씬 낮게 둔다.
export const KAC_SCHEDULE_DAILY_CAP = 40;
export const ICN_SCHEDULE_DAILY_CAP = 20;
export const MAX_PAGES_PER_ROUTE = 20;
export const PAGE_SIZE = 100;

// 조회 실패 시 재시도: 최소 간격과 하루 최대 시도 횟수
export const RETRY_GAP_MS = 5 * 60 * 1000;
export const MAX_TRIES_PER_DAY = 3;
