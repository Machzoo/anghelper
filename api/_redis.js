// Upstash Redis(REST) 공유 저장소 헬퍼
// - 패키지 설치 없이 fetch로 호출한다 (KV_REST_API_URL / KV_REST_API_TOKEN 환경변수)
// - 모든 인스턴스(운영/프리뷰 포함)가 하루 호출 수, 캐시, 429 중단 표시를 함께 쓴다
// - Redis가 없거나 장애일 때는 호출을 막지 않고 인스턴스 메모리 방식으로 대체한다 (이때 상한은 절반)
// - 파일 이름이 _로 시작하므로 Vercel API 경로로 노출되지 않는다

const REDIS_TIMEOUT_MS = 2500;
const NS = "ang:v1";

function redisConfig() {
  const url = String(process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || "").replace(/\/+$/, "");
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || "";
  return url && token ? { url, token } : null;
}

async function redisRequest(path, body) {
  const cfg = redisConfig();
  if (!cfg) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REDIS_TIMEOUT_MS);
  try {
    const res = await fetch(`${cfg.url}${path}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${cfg.token}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// 명령 하나 실행. 실패하면 undefined, 성공하면 result 값(null 포함)
async function cmd(args) {
  const json = await redisRequest("", args);
  if (!json || json.error) return undefined;
  return json.result;
}

// 명령 여러 개를 한 번에 실행. 실패하면 undefined, 성공하면 result 배열
async function pipeline(commands) {
  const json = await redisRequest("/pipeline", commands);
  if (!Array.isArray(json) || json.some((r) => r.error)) return undefined;
  return json.map((r) => r.result);
}

export function kstDayKey(now = Date.now()) {
  return new Date(now + 9 * 3600 * 1000).toISOString().slice(0, 10);
}

function secondsUntilKstMidnight(now = Date.now()) {
  const kst = new Date(now + 9 * 3600 * 1000);
  const next = Date.UTC(kst.getUTCFullYear(), kst.getUTCMonth(), kst.getUTCDate() + 1);
  return Math.max(60, Math.ceil((next - kst.getTime()) / 1000));
}

export function isProduction() {
  return process.env.VERCEL_ENV === "production";
}

// ─── JSON 캐시 / 잠금 ─────────────────────────────────────────────────

export async function cacheGet(key) {
  const raw = await cmd(["GET", `${NS}:${key}`]);
  if (typeof raw !== "string") return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export async function cacheSet(key, value, ttlSec) {
  await cmd(["SET", `${NS}:${key}`, JSON.stringify(value), "EX", String(ttlSec)]);
}

export function redisEnabled() {
  return Boolean(redisConfig());
}

// ─── 목록 (관찰 기록용) ───────────────────────────────────────────────
// items: 문자열 배열. 끝에 추가하고 만료 시간을 갱신한다. 성공하면 true
export async function listPush(key, items, ttlSec) {
  if (!items || items.length === 0) return true;
  const k = `${NS}:${key}`;
  const res = await pipeline([
    ["RPUSH", k, ...items.map(String)],
    ["EXPIRE", k, String(ttlSec)],
  ]);
  return Array.isArray(res);
}

// 목록 일부 읽기 (LRANGE). 실패하면 null
export async function listRange(key, start = 0, stop = -1) {
  const r = await cmd(["LRANGE", `${NS}:${key}`, String(start), String(stop)]);
  return Array.isArray(r) ? r : null;
}

// 갱신 중복 방지 잠금. Redis를 쓸 수 없으면 true(대체 모드: 인스턴스 안에서만 중복 방지)
export async function lockAcquire(key, ttlSec) {
  if (!redisConfig()) return true;
  const r = await cmd(["SET", `${NS}:lock:${key}`, "1", "NX", "EX", String(ttlSec)]);
  if (r === undefined) return true;
  return r === "OK";
}

export async function lockRelease(key) {
  if (!redisConfig()) return;
  await cmd(["DEL", `${NS}:lock:${key}`]);
}

// ─── 하루 호출 예산 ───────────────────────────────────────────────────
// name: 공공 API 이름(kac, icn). 운영은 prodCap, 그 밖(프리뷰/로컬)은 previewCap을 상한으로 쓴다.
// 카운터는 운영과 프리뷰가 같은 API 키를 쓰므로 하나를 공유한다 (프리뷰는 합계가 previewCap에 닿으면 멈춘다).

export function createBudget(name, { prodCap, previewCap }) {
  const cap = isProduction() ? prodCap : previewCap;
  const fallbackCap = Math.max(1, Math.floor(cap / 2)); // Redis 장애 시 인스턴스별 상한
  const mem = { dayKey: "", calls: 0, fields: {}, blockedUntil: 0 };

  const callsKey = (day) => `${NS}:${name}:calls:${day}`;
  const fieldKey = (field, day) => `${NS}:${name}:${field}:${day}`;
  const blockKey = () => `${NS}:${name}:blocked`;

  function rollMem() {
    const day = kstDayKey();
    if (mem.dayKey !== day) {
      mem.dayKey = day;
      mem.calls = 0;
      mem.fields = {};
    }
    return day;
  }

  return {
    cap,

    // n건을 쓰기로 예약한다. 상한을 넘기면 예약을 되돌리고 false
    async reserve(n) {
      const day = rollMem();
      const res = await pipeline([
        ["INCRBY", callsKey(day), String(n)],
        ["EXPIRE", callsKey(day), "172800"],
      ]);
      if (res) {
        const total = Number(res[0]);
        if (total > cap) {
          await cmd(["DECRBY", callsKey(day), String(n)]);
          return false;
        }
        return true;
      }
      if (mem.calls + n > fallbackCap) return false;
      mem.calls += n;
      return true;
    },

    // 남은 예약 가능 건수
    async remaining() {
      const day = rollMem();
      const raw = await cmd(["GET", callsKey(day)]);
      if (raw !== undefined) return cap - Number(raw || 0);
      return fallbackCap - mem.calls;
    },

    async used() {
      const day = rollMem();
      const raw = await cmd(["GET", callsKey(day)]);
      if (raw !== undefined) return Number(raw || 0);
      return mem.calls;
    },

    // 하루 횟수 제한이 있는 보조 카운터(전체 탐색, 확장 갱신 등). 한도 안이면 올리고 true
    async incrField(field, max) {
      const day = rollMem();
      const res = await pipeline([
        ["INCR", fieldKey(field, day)],
        ["EXPIRE", fieldKey(field, day), "172800"],
      ]);
      if (res) {
        if (Number(res[0]) > max) {
          await cmd(["DECR", fieldKey(field, day)]);
          return false;
        }
        return true;
      }
      const cur = mem.fields[field] || 0;
      if (cur >= max) return false;
      mem.fields[field] = cur + 1;
      return true;
    },

    async getField(field) {
      const day = rollMem();
      const raw = await cmd(["GET", fieldKey(field, day)]);
      if (raw !== undefined) return Number(raw || 0);
      return mem.fields[field] || 0;
    },

    // 429/일일 한도 초과를 받으면 그날(다음 00:00 KST까지)은 호출을 멈춘다
    async block() {
      const sec = secondsUntilKstMidnight();
      mem.blockedUntil = Date.now() + sec * 1000;
      await cmd(["SET", blockKey(), "1", "EX", String(sec)]);
    },

    async isBlocked() {
      if (mem.blockedUntil > Date.now()) return true;
      const raw = await cmd(["GET", blockKey()]);
      return raw === "1";
    },
  };
}
