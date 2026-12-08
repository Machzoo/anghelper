const partnerCategoryStyles = {
  "투어": { color: "#3949ab", badge: "투" },
  "숙소 (호텔 / 풀빌라 / 기타)": { color: "#097138", badge: "숙" },
  "마사지 / 미용": { color: "#9c27b0", badge: "마" },
  "식당": { color: "#0288d1", badge: "식" },
  "JTV / Club": { color: "#a52714", badge: "J" },
  "카페 / 노래방": { color: "#f57c00", badge: "카" },
  "기타": { color: "#7cb342", badge: "기" }
};

const partnerPlaces = [
  // 투어
  {
    category: "투어",
    name: "🏆MK 렌트카",
    lat: 15.198617,
    lng: 120.55755,
    desc: "*필리핀 전지역\n\n회원 혜택\n편도당 할인혜택\n\n상세 정보\nhttps://angphil.com/bbs/board.php?bo_table=ta_partners&wr_id=4&sca=%ED%88%AC%EC%96%B4"
  },
  {
    category: "투어",
    name: "🏆앙필트래블",
    lat: 15.1606116,
    lng: 120.6090775,
    desc: "*필리핀 전지역\n\n회원 혜택\n앙필경험치 + 현금할인혜택\n\n상세 정보\nhttps://angphil.com/bbs/board.php?bo_table=ta_partners&wr_id=1&sca=%ED%88%AC%EC%96%B4"
  },

  // 숙소 (호텔 / 풀빌라 / 기타)
  {
    category: "숙소 (호텔 / 풀빌라 / 기타)",
    name: "🏆HD(해운대) 풀빌라",
    lat: 15.140685,
    lng: 120.554926,
    desc: "회원 혜택\n앙필 회원 특가\n\n상세 정보\nhttps://angphil-ph.com/bbs/board.php?bo_table=ta_partners&wr_id=681"
  },
   {
    category: "숙소 (호텔 / 풀빌라 / 기타)",
    name: "🏆쏠스테이 풀빌라",
    lat: 15.1406004,
    lng: 120.5553245,
    desc: "회원 혜택\n앙필 회원 특가\n\n상세 정보\nhttps://angphil.com/bbs/board.php?bo_table=ta_partners&wr_id=3&sca=%EC%88%99%EC%86%8C"
  },
  {
    category: "숙소 (호텔 / 풀빌라 / 기타)",
    name: "🏆슈퍼맨 풀빌라",
    lat: 15.1391994,
    lng: 120.5537023,
    desc: "회원 혜택\n앙필 회원 특가\n\n상세 정보\nhttps://angphil.com/bbs/board.php?bo_table=ta_partners&wr_id=10&sca=%EC%88%99%EC%86%8C"
  },
  {
    category: "숙소 (호텔 / 풀빌라 / 기타)",
    name: "🏆발리바고 호텔",
    lat: 15.1674899,
    lng: 120.5885842,
    desc: "회원 혜택\n1박당 200페소 할인\n\n상세 정보\nhttps://angphil-ph.com/bbs/board.php?bo_table=ta_partners&wr_id=502&sca=%EC%88%99%EC%86%8C"
  },
  {
    category: "숙소 (호텔 / 풀빌라 / 기타)",
    name: "🏆한국 호텔",
    lat: 15.1624095,
    lng: 120.58338,
    desc: "회원 혜택\n앙필 회원 특가\n\n상세 정보\nhttps://angphil.com/bbs/board.php?bo_table=ta_partners&wr_id=218&sca=%EC%88%99%EC%86%8C"
  },
  {
    category: "숙소 (호텔 / 풀빌라 / 기타)",
    name: "🏆써니 호텔",
    lat: 15.1618852,
    lng: 120.5835043,
    desc: "회원 혜택\n앙필 회원 특가\n\n상세 정보\nhttps://angphil.com/bbs/board.php?bo_table=ta_partners&wr_id=32&sca=%EC%88%99%EC%86%8C"
  },
  {
    category: "숙소 (호텔 / 풀빌라 / 기타)",
    name: "🏆뉴코아 콘도텔",
    lat: 15.163208,
    lng: 120.5595407,
    desc: "회원 혜택\n앙필 회원 특가\n\n상세 정보\nhttps://angphil.com/bbs/board.php?bo_table=ta_partners&wr_id=15&sca=%EC%88%99%EC%86%8C"
  },
  {
    category: "숙소 (호텔 / 풀빌라 / 기타)",
    name: "🏆PJ 호텔",
    lat: 15.16411,
    lng: 120.583299,
    desc: "회원 혜택\n앙필 회원 특가\n\n상세 정보\nhttps://angphil.com/bbs/board.php?bo_table=ta_partners&wr_id=9&sca=%EC%88%99%EC%86%8C"
  },
  {
    category: "숙소 (호텔 / 풀빌라 / 기타)",
    name: "🏆플라잉 풀빌라",
    lat: 15.1421711,
    lng: 120.5559923,
    desc: "회원 혜택\n앙필 회원 특가\n\n상세 정보\nhttps://angphil.com/bbs/board.php?bo_table=ta_partners&wr_id=8&sca=%EC%88%99%EC%86%8C"
  },
  {
    category: "숙소 (호텔 / 풀빌라 / 기타)",
    name: "🏆조인가든 호텔",
    lat: 15.1597545,
    lng: 120.5540457,
    desc: "회원 혜택\n앙필 회원 특가\n\n상세 정보\nhttps://angphil.com/bbs/board.php?bo_table=ta_partners&wr_id=625"
  },
  {
    category: "숙소 (호텔 / 풀빌라 / 기타)",
    name: "🏆스위츠에비뉴 풀빌라",
    lat: 15.1446529,
    lng: 120.5736325,
    desc: "회원 혜택\n앙필 회원 특가\n\n상세 정보\nhttps://angphil.com/bbs/board.php?bo_table=ta_partners&wr_id=5&sca=%EC%88%99%EC%86%8C"
  },
  {
    category: "숙소 (호텔 / 풀빌라 / 기타)",
    name: "헤라 풀빌라",
    lat: 15.1406697,
    lng: 120.5543826,
    desc: "회원 혜택\n앙필 회원 특가\n\n상세 정보\nhttps://angphil.com/bbs/board.php?bo_table=ta_partners&wr_id=292&sca=%EC%88%99%EC%86%8C"
  },

  // 마사지 / 미용
  {
    category: "마사지 / 미용",
    name: "🏆홍콩 마사지",
    lat: 15.15845830300686,
    lng: 120.55788933955986,
    desc: "회원 혜택\n앙필 회원 특가\n\n상세 정보\nhttps://angphil.com/bbs/board.php?bo_table=ta_partners&wr_id=19&sca=%EB%A7%88%EC%82%AC%EC%A7%80"
  },
  {
    category: "마사지 / 미용",
    name: "🏆단잠 마사지",
    lat: 15.1497917,
    lng: 120.5597992,
    desc: "회원 혜택\n앙필 회원 특가\n\n상세 정보\nhttps://angphil.com/bbs/board.php?bo_table=ta_partners&wr_id=11&sca=%EB%A7%88%EC%82%AC%EC%A7%80"
  },
  {
    category: "마사지 / 미용",
    name: "🏆리본 마사지",
    lat: 15.1493743,
    lng: 120.5591325,
    desc: "회원 혜택\n200페소 할인\n\n상세 정보\nhttps://angphil-ph.com/bbs/board.php?bo_table=ta_partners&wr_id=343&sca=%EB%A7%88%EC%82%AC%EC%A7%80"
  },
  {
    category: "마사지 / 미용",
    name: "🏆게리 마사지",
    lat: 15.1628469,
    lng: 120.5554624,
    desc: "회원 혜택\n앙필 회원 특가\n\n상세 정보\nhttps://angphil.com/bbs/board.php?bo_table=ta_partners&wr_id=6&sca=%EB%A7%88%EC%82%AC%EC%A7%80"
  },
    {
    category: "마사지 / 미용",
    name: "🏆정 마사지",
    lat: 15.161153,
    lng: 120.552146,
    desc: "회원 혜택\n앙필 회원 특가\n\n상세 정보\nhttps://angphil-ph.com/bbs/board.php?bo_table=ta_partners&wr_id=702"
  },
  {
    category: "마사지 / 미용",
    name: "영영 마사지",
    lat: 15.1667382,
    lng: 120.5862963,
    desc: "회원 혜택\n코스당 50페소 할인\n\n상세 정보\nhttps://angphil.com/bbs/board.php?bo_table=ta_partners&wr_id=77&sca=%EB%A7%88%EC%82%AC%EC%A7%80"
  },
  {
    category: "마사지 / 미용",
    name: "꿀 마사지",
    lat: 15.1623075,
    lng: 120.5802571,
    desc: "회원 혜택\n앙필 회원 할인\n\n상세 정보\nhttps://angphil.com/bbs/board.php?bo_table=ta_partners&wr_id=78&sca=%EB%A7%88%EC%82%AC%EC%A7%80"
  },
  {
    category: "마사지 / 미용",
    name: "달 마사지",
    lat: 15.1624095,
    lng: 120.58353,
    desc: "회원 혜택\n100페소 할인\n\n상세 정보\nhttps://angphil.com/bbs/board.php?bo_table=ta_partners&wr_id=79&sca=%EB%A7%88%EC%82%AC%EC%A7%80"
  },

  // 식당
  {
    category: "식당",
    name: "🏆해운대",
    lat: 15.1659179,
    lng: 120.5858612,
    desc: "회원 혜택\n앙필 독점 10% 할인\n\n상세 정보\nhttps://angphil.com/bbs/board.php?bo_table=ta_partners&wr_id=2&sca=%EC%8B%9D%EB%8B%B9"
  },
  {
    category: "식당",
    name: "🏆만두분식(K-Street)",
    lat: 15.1609023,
    lng: 120.556113,
    desc: "회원 혜택\n5% 할인 (2000페소 이상 시)\n+ 떡꼬치 인당 1스틱 또는 아아 1잔\n\n상세 정보\nhttps://angphil.com/bbs/board.php?bo_table=ta_partners&wr_id=16&sca=%EC%8B%9D%EB%8B%B9"
  },
  {
    category: "식당",
    name: "🏆앵그리크랍",
    lat: 15.1593557,
    lng: 120.5557211,
    desc: "회원 혜택\n-\n\n상세 정보\nhttps://angphil.com/bbs/board.php?bo_table=ta_partners&wr_id=18&sca=%EC%8B%9D%EB%8B%B9"
  },
  {
    category: "식당",
    name: "🏆함버거포차",
    lat: 15.1647618,
    lng: 120.5582257,
    desc: "회원 혜택\n10% 할인\n\n상세 정보\nhttps://angphil-ph.com/bbs/board.php?bo_table=ta_partners&wr_id=497&sca=%EC%8B%9D%EB%8B%B9"
  },
  {
    category: "식당",
    name: "🏆무한장어",
    lat: 15.1659787,
    lng: 120.5853789,
    desc: "회원 혜택\n5% 할인\n+ 백합탕 서비스 제공(미리 말씀해주세요)\n\n상세 정보\nhttps://angphil.com/bbs/board.php?bo_table=ta_partners&wr_id=14&sca=%EC%8B%9D%EB%8B%B9"
  },
  {
    category: "식당",
    name: "Code 77",
    lat: 15.1532649,
    lng: 120.5597998,
    desc: "회원 혜택\n10% 할인 (2000페소 이상 시)\n\n상세 정보\nhttps://angphil.com/bbs/board.php?bo_table=ta_partners&wr_id=23&sca=%EC%8B%9D%EB%8B%B9"
  },
  {
    category: "식당",
    name: "가림식당",
    lat: 15.1590625,
    lng: 120.5573125,
    desc: ""
  },
  {
    category: "식당",
    name: "아지트",
    lat: 15.1603074,
    lng: 120.5559886,
    desc: "회원 혜택\n5% 할인\n\n상세 정보\nhttps://angphil.com/bbs/board.php?bo_table=ta_partners&wr_id=26&sca=%EC%8B%9D%EB%8B%B9"
  },
  {
    category: "식당",
    name: "시크릿가든",
    lat: 15.1668927,
    lng: 120.588015,
    desc: "회원 혜택\n10% 할인 (프로모 메뉴 제외)\n\n상세 정보\nhttps://angphil.com/bbs/board.php?bo_table=ta_partners&wr_id=24&sca=%EC%8B%9D%EB%8B%B9"
  },
  {
    category: "식당",
    name: "민이네 중화반점",
    lat: 15.166589,
    lng: 120.585935,
    desc: "회원 혜택\n10% 할인 (1000페소 이상 시)\n\n상세 정보\nhttps://angphil.com/bbs/board.php?bo_table=ta_partners&wr_id=22&sca=%EC%8B%9D%EB%8B%B9"
  },
  {
    category: "식당",
    name: "정원식당",
    lat: 15.1627184,
    lng: 120.5543679,
    desc: "회원 혜택\n5% 할인\n\n상세 정보\nhttps://angphil.com/bbs/board.php?bo_table=ta_partners&wr_id=25&sca=%EC%8B%9D%EB%8B%B9"
  },

  // JTV / Club
  {
    category: "JTV / Club",
    name: "하루 JTV",
    lat: 15.1475492,
    lng: 120.5592079,
    desc: "회원 혜택\n10% 할인\n\n상세 정보\nhttps://angphil.com/bbs/board.php?bo_table=ta_partners&wr_id=29&sca=JTV%ED%81%B4%EB%9F%BD"
  },
  {
    category: "JTV / Club",
    name: "프리미엄 G JTV",
    lat: 15.1602628,
    lng: 120.5565642,
    desc: "회원 혜택\n10% 할인\n\n상세 정보\nhttps://angphil.com/bbs/board.php?bo_table=ta_partners&wr_id=28&sca=JTV%ED%81%B4%EB%9F%BD"
  },

  // 카페 / 노래방
  {
    category: "카페 / 노래방",
    name: "이루다 카페",
    lat: 15.1610455,
    lng: 120.5560331,
    desc: "회원 혜택\n10% 할인 (음료 류)\n\n상세 정보\nhttps://angphil.com/bbs/board.php?bo_table=ta_partners&wr_id=31&sca=%EC%B9%B4%ED%8E%98%EB%85%B8%EB%9E%98%EB%B0%A9"
  },
  {
    category: "카페 / 노래방",
    name: "MC 카페",
    lat: 15.1666367,
    lng: 120.5846582,
    desc: "회원 혜택\n10% 할인\n\n상세 정보\nhttps://angphil.com/bbs/board.php?bo_table=ta_partners&wr_id=30&sca=%EC%B9%B4%ED%8E%98%EB%85%B8%EB%9E%98%EB%B0%A9"
  },

  // 기타
  {
    category: "기타",
    name: "🏆브라더금융",
    lat: 15.1975926,
    lng: 120.55713,
    desc: "*필리핀 전지역\n\n회원 혜택\n우대 환율 적용\n배달 서비스\n\n상세 정보\nhttps://angphil.com/bbs/board.php?bo_table=ta_partners&wr_id=12&sca=%EA%B8%B0%ED%83%80"
  },
  {
    category: "기타",
    name: "🏆퍼스트환전",
    lat: 15.198617,
    lng: 120.55771,
    desc: "*필리핀 전지역\n\n회원 혜택\n우대 환율 적용\n출장 서비스\n\n상세 정보\nhttps://angphil.com/bbs/board.php?bo_table=ta_partners&wr_id=13&sca=%EA%B8%B0%ED%83%80"
  },
  {
    category: "기타",
    name: "🏆Winn 금융",
    lat: 15.1975926,
    lng: 120.55729,
    desc: "*필리핀 전지역\n\n회원 혜택\n업체 문의\n\n상세 정보\nhttps://angphil-ph.com/bbs/board.php?bo_table=ta_partners&wr_id=454&sca=%EA%B8%B0%ED%83%80"
  },
  {
    category: "기타",
    name: "종로병원/약국",
    lat: 15.1624773,
    lng: 120.5552218,
    desc: "회원 혜택\n10% 할인\n\n상세 정보\nhttps://angphil.com/bbs/board.php?bo_table=ta_partners&wr_id=7&sca=%EA%B8%B0%ED%83%80"
  }
];
