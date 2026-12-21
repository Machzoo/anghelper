// 착륙 판정용 공통 규칙 (서버 전용). 2026-12-17·18 밤 관찰값(adsb.fi, 클락 기준)으로 만든 값이라 며칠 더 쌓이면 다듬는다.
// - 마지막 신호의 고도가 낮고(하강 중) 그 고도의 남은 시간이 지나도 새 신호가 없으면 착륙으로 판정한다
// - 착륙 시각은 "마지막 신호 시각 + 고도별 남은 시간"으로 추정한다
// - 고도가 높을 때(HIGH_ALT_FT 이상)는 남은 시간이 들쭉날쭉해 판정하지 않는다

export const LANDING_RULES = {
  maxLandedAltFt: 3500, // 이 고도 이하에서 신호가 끊겨야 착륙으로 본다
  cancelWithinMin: 10, // 착륙 판정 뒤 같은 기체가 낮은 고도로 다시 잡히면 취소하는 기한(분)
  freezeAfterMin: 10, // 이 시간 이상 신호가 없으면 기체(hex) 연결을 끊는다(같은 기체의 복귀편 오인 방지)
  highAltFt: 8000, // 이 이상이면 남은 시간을 고정값으로 쓴다
  highAltRemainMin: 16,
  // [고도 상한(ft), 남은 시간(분)] — 관찰 중앙값 (12/17 5편 + 12/18 5편)
  // 12/18 밤에는 5편 모두 825~850ft(클락 1.8NM)에서 끊겼고 착륙은 그 직후(0~1분)였다
  remainTable: [
    [1000, 0.5],
    [1500, 1.5],
    [2250, 2.3],
    [3000, 3.3],
    [3750, 4.3],
    [4500, 5.5],
    [5500, 7.3],
    [6500, 9.3],
    [8000, 11.3],
  ],
  // 관찰 구간: 이륙 후 이 시간 사이에만 조회한다
  observeFromTakeoffMin: 170,
  observeToTakeoffMin: 270,
  afterLandedObserveMin: 10,
  unknownTakeoffAfterSchedMin: 40,
};

export function remainMinutesByAlt(altFt, rules = LANDING_RULES) {
  if (typeof altFt !== "number" || !Number.isFinite(altFt)) return null;
  if (altFt >= rules.highAltFt) return rules.highAltRemainMin;
  for (const [cap, min] of rules.remainTable) {
    if (altFt <= cap) return min;
  }
  return rules.highAltRemainMin;
}

export function normCs(cs) {
  const m = /^([A-Z]{3})0*(\d{1,4})$/.exec(String(cs || "").trim().toUpperCase());
  return m ? m[1] + m[2] : String(cs || "").trim().toUpperCase();
}

const GAP_FREEZE_MS = LANDING_RULES.freezeAfterMin * 60 * 1000;

// 한 번의 조회 결과(normalize된 항공기 목록)로 추적 상태를 갱신한다.
// state: { tracks: { [cs]: {hex, t, alt, br, d, gs, first, n} }, hexToCs: { [hex]: cs } }  (t, first: 초 단위)
export function updateTracks(state, aircraft, tSec, targets) {
  const next = state && state.tracks ? state : { tracks: {}, hexToCs: {} };
  for (const a of aircraft) {
    if (!a.hex) continue;
    const csNorm = normCs(a.cs);
    let key = "";
    if (csNorm && targets.has(csNorm)) {
      key = csNorm;
    } else if (!csNorm && next.hexToCs[a.hex]) {
      key = next.hexToCs[a.hex];
    }
    if (!key) continue;
    // 지상 신호는 고도 0으로 본다
    const alt = a.alt === "ground" ? 0 : typeof a.alt === "number" ? a.alt : null;
    if (alt === null) continue;

    const prev = next.tracks[key];
    // 오래 끊긴 뒤에 같은 hex가 다시 나타난 경우, 콜사인 없는 신호는 연결하지 않는다
    if (prev && !csNorm && tSec - prev.t > GAP_FREEZE_MS / 1000) continue;
    // 이미 다른 기체(hex)가 이 편명으로 추적 중이면 최신 신호가 더 최근일 때만 덮어쓴다
    if (prev && prev.hex !== a.hex && prev.t >= tSec) continue;

    const same = prev && prev.hex === a.hex;
    next.tracks[key] = {
      hex: a.hex,
      t: tSec,
      alt,
      br: typeof a.br === "number" ? a.br : null,
      d: a.d,
      gs: a.gs,
      first: same ? prev.first : tSec,
      n: same ? prev.n + 1 : 1,
      // 직전 신호보다 올랐다면(재상승) 표시해 둔다
      peakAfter: same ? prev.peakAfter || 0 : 0,
    };
    if (csNorm) next.hexToCs[a.hex] = key;
  }
  return next;
}

// 읽는 시점에 계산하는 상태: flying(신호 있음) / landed(착륙 판정) / lost(높은 고도에서 끊김, 판정 안 함)
export function evaluateTrack(track, nowMs, rules = LANDING_RULES) {
  const lastMs = track.t * 1000;
  const silentMin = (nowMs - lastMs) / 60000;
  const remain = remainMinutesByAlt(track.alt, rules);
  const estLandMs = remain === null ? null : lastMs + remain * 60000;
  // 지상(고도 0) 신호가 잡혔으면 바로 착륙
  if (track.alt === 0) return { status: "landed", landedAt: lastMs, remainMin: 0 };
  const lowAndDescending =
    typeof track.alt === "number" && track.alt <= rules.maxLandedAltFt && (track.br === null || track.br <= 0);
  // 마지막 신호 + 남은 시간(추정 착륙 시각)이 지났는데 새 신호가 없으면 착륙
  if (lowAndDescending && estLandMs !== null && nowMs >= estLandMs) {
    return { status: "landed", landedAt: Math.round(estLandMs), remainMin: 0 };
  }
  if (silentMin >= rules.freezeAfterMin && !lowAndDescending) {
    return { status: "lost", remainMin: null, landedAt: null };
  }
  return { status: "flying", remainMin: remain, landedAt: null };
}

export function publicTrack(cs, track, nowMs) {
  const ev = evaluateTrack(track, nowMs);
  return {
    cs,
    hex: track.hex,
    first: track.first * 1000,
    lastSeen: track.t * 1000,
    alt: track.alt,
    br: track.br,
    status: ev.status,
    remainMin: ev.remainMin,
    landedAt: ev.landedAt,
  };
}

// KST 기준 비행일(YYYYMMDD) + "HHMM" → epoch ms. 09시 이전 시각은 다음 날로 본다(서비스일 경계 09:00)
export function flightTimeToEpoch(flightDay, hhmm) {
  const d = String(flightDay || "").replace(/\D/g, "");
  const t = String(hhmm || "").replace(/\D/g, "");
  if (d.length !== 8 || t.length !== 4) return null;
  const h = Number(t.slice(0, 2));
  const m = Number(t.slice(2, 4));
  if (h > 23 || m > 59) return null;
  const base = Date.UTC(Number(d.slice(0, 4)), Number(d.slice(4, 6)) - 1, Number(d.slice(6, 8)), h - 9, m);
  return h < 9 ? base + 86400000 : base;
}

// 대상 편 하나가 지금 조회 구간인지: info = { tk(이륙 epoch ms 또는 null), sched(예정 epoch ms 또는 null) }
export function isTargetActive(info, nowMs, landedAtMs, rules = LANDING_RULES) {
  const tk = info.tk ?? (info.sched !== null && info.sched !== undefined ? info.sched + rules.unknownTakeoffAfterSchedMin * 60000 : null);
  if (tk === null) return null; // 판단 불가
  const from = tk + rules.observeFromTakeoffMin * 60000;
  let to = tk + rules.observeToTakeoffMin * 60000;
  if (landedAtMs) to = Math.min(to, landedAtMs + rules.afterLandedObserveMin * 60000);
  return nowMs >= from && nowMs <= to;
}
