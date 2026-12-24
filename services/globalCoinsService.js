// services/globalCoinsService.js
// شاشة العملات العالمية = العملات التي نتداولها داخل التطبيق فقط (بنسخها المتداولة). طلب واحد خفيف من CoinGecko بأسماء العملات (ids)،
// مع حفظ آخر نتيجة ناجحة على الجهاز تُعرض إن تعذّر الطلب. لا عملات «للمتابعة فقط».
import AsyncStorage from '@react-native-async-storage/async-storage';
import { GUARDED_TOKENS } from './guardedTokens';
import { CORE_TOKENS } from './jupiterMarketService';
import { swapGlobalRowsForTradable } from './pureHelpers';

const CACHE_MS = 60000;
const SAVED_KEY = '@meco_global_tradable_v1';
let CACHE = null;        // { rows, ts }
let PENDING = null;

// عملات الميم عندنا (قائمة ثابتة) — لشريط الميم في شاشة السوق
export const MEME_SYMBOLS = new Set(['TRUMP', 'FARTCOIN', 'POPCAT', 'MEW', 'DOGE', 'SHIB', 'PEPE', 'BONK', 'WIF', 'BOME', 'PENGU']);

export const toAsset = (r) => ({
  id:          r.id,
  symbol:      String(r.symbol || '').toUpperCase(),
  name:        r.name,
  image:       r.image,
  mint:        `external:${r.id}`,
  isExternal:  true,
  type:        'external_crypto',
  coingeckoId: r.id,
  rank:        r.market_cap_rank || 0,
  current_price:               r.current_price || 0,
  price_change_percentage_24h: r.price_change_percentage_24h || 0,
  high: r.high_24h || 0,
  low:  r.low_24h  || 0,
});

// معرّفات CoinGecko للعملات المتداولة عندنا (عدا MECO والتخزين السائل الذي له شاشته)
const tradableIds = () => Array.from(new Set([
  ...GUARDED_TOKENS.map(g => g.cg).filter(Boolean),
  ...CORE_TOKENS.filter(c => !c.guarded && c.symbol !== 'MECO' && c.id).map(c => c.id),
]));

export const getCachedTradable   = () => CACHE?.rows || null;
export const getCachedTradableAt = () => (CACHE?.ts ? new Date(CACHE.ts) : null);

export async function fetchTradableGlobal(force = false) {
  if (!force && CACHE && Date.now() - CACHE.ts < CACHE_MS) return CACHE.rows;
  if (PENDING) return PENDING;

  PENDING = (async () => {
    try {
      const url =
        'https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&order=market_cap_desc'
        + `&ids=${encodeURIComponent(tradableIds().join(','))}&per_page=100&page=1&sparkline=false&price_change_percentage=24h`;
      // مهلة 15 ثانية: لا يبقى الطلب معلّقاً إن تأخر الخادم
      const ctrl  = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 15000);
      try {
        const res = await fetch(url, { headers: { Accept: 'application/json' }, signal: ctrl.signal });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = await res.json();
        if (!Array.isArray(json) || !json.length) throw new Error('bad response');
        const rows = swapGlobalRowsForTradable(json.map(toAsset), GUARDED_TOKENS, CORE_TOKENS);
        CACHE = { rows, ts: Date.now() };
        AsyncStorage.setItem(SAVED_KEY, JSON.stringify(CACHE)).catch(() => {});
        return rows;
      } finally {
        clearTimeout(timer);
      }
    } catch (e) {
      // آخر نتيجة ناجحة محفوظة (بيانات حقيقية سابقة) بدل شاشة فارغة
      if (!CACHE) {
        try { const saved = JSON.parse((await AsyncStorage.getItem(SAVED_KEY)) || 'null'); if (saved?.rows?.length) CACHE = saved; } catch (_) {}
      }
      if (CACHE?.rows?.length) return CACHE.rows;
      throw e;
    } finally {
      PENDING = null;
    }
  })();
  return PENDING;
}
