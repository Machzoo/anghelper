// 환율 계산기용 실시간 환율 (Twelve Data 무료 등급: 하루 800회 / 분당 8회)
// - 달러/원, 달러/페소를 가져와 10분간 저장하고 모든 방문자가 같은 값을 쓴다.
// - 키(TWELVEDATA_API_KEY)가 없거나 호출이 실패하면 503을 돌려주고, 화면이 기존 무료 환율로 자동 복귀한다.
// - 이 파일은 키 값을 코드에 두지 않는다. 환경변수로만 읽는다.

const API_URL = "https://api.twelvedata.com/price";
const SYMBOLS = { usdKrw: "USD/KRW", usdPhp: "USD/PHP" };

const CACHE_TTL_MS = 10 * 60 * 1000;
const FETCH_TIMEOUT_MS = 6000;
const RATE_LIMIT_BACKOFF_MS = 15 * 60 * 1000;
const DAILY_CREDIT_BUDGET = 600; // 무료 한도(800) 아래로 스스로 제한. 1회 갱신 = 2크레딧

let cache = { at: 0, body: null };
let inflight = null;
let backoffUntil = 0;
let usage = { day: "", credits: 0 };

function kstDay(now = Date.now()) {
  return new Date(now + 9 * 3600 * 1000).toISOString().slice(0, 10);
}

function canSpend(credits) {
  const day = kstDay();
  if (usage.day !== day) usage = { day, credits: 0 };
  return usage.credits + credits <= DAILY_CREDIT_BUDGET;
}

async function fetchPrice(symbol, key) {
  const url = `${API_URL}?symbol=${encodeURIComponent(symbol)}&apikey=${encodeURIComponent(key)}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  const data = await res.json().catch(() => null);

  if (res.status === 429 || data?.code === 429) {
    const err = new Error("Twelve Data rate limit");
    err.rateLimited = true;
    throw err;
  }
  if (!res.ok || data?.status === "error") {
    throw new Error(data?.message || `Twelve Data HTTP ${res.status}`);
  }
  const price = Number(data?.price);
  if (!Number.isFinite(price) || price <= 0) throw new Error(`Invalid price for ${symbol}`);
  return price;
}

async function refresh(key) {
  if (!canSpend(2)) throw new Error("daily budget reached");
  usage.credits += 2;

  const [usdKrw, usdPhp] = await Promise.all([
    fetchPrice(SYMBOLS.usdKrw, key),
    fetchPrice(SYMBOLS.usdPhp, key)
  ]);
  return { ok: true, usdKrw, usdPhp, fetchedAt: new Date().toISOString(), source: "twelvedata" };
}

export default async function handler(req, res) {
  const key = process.env.TWELVEDATA_API_KEY;
  if (!key) {
    res.setHeader("Cache-Control", "no-store");
    return res.status(503).json({ ok: false, error: "not configured" });
  }

  res.setHeader("Cache-Control", "public, s-maxage=600, stale-while-revalidate=600");

  const now = Date.now();
  if (cache.body && now - cache.at < CACHE_TTL_MS) {
    return res.status(200).json(cache.body);
  }
  if (now < backoffUntil) {
    if (cache.body) return res.status(200).json({ ...cache.body, stale: true });
    res.setHeader("Cache-Control", "no-store");
    return res.status(503).json({ ok: false, error: "rate limited", rateLimited: true });
  }

  try {
    if (!inflight) {
      inflight = refresh(key).finally(() => {
        inflight = null;
      });
    }
    const body = await inflight;
    cache = { at: Date.now(), body };
    return res.status(200).json(body);
  } catch (err) {
    if (err.rateLimited) backoffUntil = Date.now() + RATE_LIMIT_BACKOFF_MS;
    if (cache.body) return res.status(200).json({ ...cache.body, stale: true });
    res.setHeader("Cache-Control", "no-store");
    return res.status(503).json({ ok: false, error: String(err.message || err), rateLimited: Boolean(err.rateLimited) });
  }
}
