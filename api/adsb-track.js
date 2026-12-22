// 클락행 편의 ADS-B 추적 결과를 화면에 내려주는 읽기 전용 API
// - 기록은 /api/adsb-observe(운영만)가 하고, 여기서는 Redis에 쌓인 최신 신호로 착륙 여부·남은 시간을 계산해 돌려준다
// - 응답: { ok, now, tracks: [{ cs, hex, first, lastSeen, alt, br, status(flying|landed|lost), remainMin, landedAt }] }
// - 시각은 모두 epoch ms. CDN에 30초 캐시한다 (화면은 1분에 한 번 호출)

import { kstDayKey, redisEnabled, cacheGet } from "./_redis.js";
import { publicTrack } from "./_landing.js";

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "public, s-maxage=30");
  try {
    if (!redisEnabled()) return res.status(200).json({ ok: false, tracks: [], error: "no-redis" });
    const now = Date.now();
    // 09:00에 바뀌는 기준일 (observe가 저장하는 키와 같다)
    const day = kstDayKey(now - 9 * 3600 * 1000);
    const state = await cacheGet(`adsb:track:${day}`);
    const tracks = Object.entries(state?.tracks || {}).map(([cs, t]) => publicTrack(cs, t, now));
    return res.status(200).json({ ok: true, now, day, tracks });
  } catch {
    res.setHeader("Cache-Control", "no-store");
    return res.status(200).json({ ok: false, tracks: [], error: "track-failed" });
  }
}
