// 클락행 운항 시간표 달력 (앞뒤 2주, 총 5주)
// - 공공 API는 하루 한 번만 조회해 Redis에 저장하고, 이 경로는 저장된 값을 돌려준다
// - 조회 실패·누락·오늘 편 0건이면 ok:false를 돌려주고, 화면은 달력을 숨긴다

import { getScheduleCalendar } from "./_schedule.js";

export default async function handler(req, res) {
  try {
    const result = await getScheduleCalendar();
    if (!result.ok) {
      res.setHeader("Cache-Control", "public, s-maxage=30");
      return res.status(200).json({ ok: false });
    }
    res.setHeader("Cache-Control", "public, s-maxage=300, stale-while-revalidate=300");
    return res.status(200).json({ ok: true, fetchedAt: result.fetchedAt, ...result.calendar });
  } catch {
    res.setHeader("Cache-Control", "public, s-maxage=30");
    return res.status(200).json({ ok: false });
  }
}
