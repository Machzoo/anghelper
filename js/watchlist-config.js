export const AIRLINE_MARKS = {
  jejuair: `
    <span class="airline-emblem">
      <img src="jpg/jeju.jpg" alt="제주항공" loading="lazy" />
    </span>`,
  jinair: `
    <span class="airline-emblem">
      <img src="jpg/jin.jpg" alt="진에어" loading="lazy" />
    </span>`,
  koreanair: `
    <span class="airline-emblem">
      <img src="jpg/korean.jpg" alt="대한항공" loading="lazy" />
    </span>`,
  asiana: `
    <span class="airline-emblem">
      <img src="jpg/asiana.jpg" alt="아시아나항공" loading="lazy" />
    </span>`,
  aerok: `
    <span class="airline-emblem">
      <img src="jpg/aerok.jpg" alt="에어로케이" loading="lazy" />
    </span>`
};

export const CODESHARE_GROUPS = [
  ["LJ45", "KE5763"],
  ["OZ707", "KE5655"],
  ["LJ641", "KE5765"]
];

export const TARGET_FLIGHT_META = {
  RF521: {
    airline: "에어로케이",
    logoKey: "aerok",
    originCode: "CJJ",
    origin: "청주 (CJJ)",
    destCode: "CRK",
    destination: "클라크 (CRK)",
    defaultScheduled: "22:00",
    regionGroup: "KAC"
  },
  KE5765: {
    airline: "대한항공",
    logoKey: "koreanair",
    originCode: "PUS",
    origin: "부산 (PUS)",
    destCode: "CRK",
    destination: "클라크 (CRK)",
    defaultScheduled: "22:05",
    regionGroup: "KAC"
  },
  LJ641: {
    airline: "진에어",
    logoKey: "jinair",
    originCode: "PUS",
    origin: "부산 (PUS)",
    destCode: "CRK",
    destination: "클라크 (CRK)",
    defaultScheduled: "22:05",
    regionGroup: "KAC"
  },
  "7C2107": {
    airline: "제주항공",
    logoKey: "jejuair",
    originCode: "ICN",
    origin: "인천 (ICN)",
    destCode: "CRK",
    destination: "클라크 (CRK)",
    defaultScheduled: "21:40",
    regionGroup: "ICN"
  },
  LJ45: {
    airline: "진에어",
    logoKey: "jinair",
    originCode: "ICN",
    origin: "인천 (ICN)",
    destCode: "CRK",
    destination: "클라크 (CRK)",
    defaultScheduled: "21:35",
    regionGroup: "ICN"
  },
  KE5763: {
    airline: "대한항공",
    logoKey: "koreanair",
    originCode: "ICN",
    origin: "인천 (ICN)",
    destCode: "CRK",
    destination: "클라크 (CRK)",
    defaultScheduled: "21:35",
    regionGroup: "ICN"
  },
  OZ707: {
    airline: "아시아나항공",
    logoKey: "asiana",
    originCode: "ICN",
    origin: "인천 (ICN)",
    destCode: "CRK",
    destination: "클라크 (CRK)",
    defaultScheduled: "22:05",
    regionGroup: "ICN"
  },
   KE5655: {
    airline: "대한항공",
    logoKey: "koreanair",
    originCode: "ICN",
    origin: "인천 (ICN)",
    destCode: "CRK",
    destination: "클라크 (CRK)",
    defaultScheduled: "22:05",
    regionGroup: "ICN"
  }
};

export const TARGET_CODES = Object.keys(TARGET_FLIGHT_META);
export const POLL_MS = 60 * 1000;
