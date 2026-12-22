// services/jupiterMarketService.js
import AsyncStorage from '@react-native-async-storage/async-storage';
import { svcError } from './svcError';
import { GUARDED_TOKENS, GUARDED_SYMBOLS, WRAPPED_BY_COINGECKO_ID } from './guardedTokens';

export const CORE_TOKENS = [
  { id:'solana',                   symbol:'SOL',    name:'Solana',              decimals:9, swapAvailable:true,  image:'https://assets.coingecko.com/coins/images/4128/large/solana.png',         mint:'So11111111111111111111111111111111111111112' },
  { id:'MonyCoin',                 symbol:'MECO',   name:'MonyCoin',            decimals:9, swapAvailable:true,  image:'https://raw.githubusercontent.com/MonyCoin/meco-token/refs/heads/main/meco.logo.png', mint:'A5Ln25cfww33kfUSzBb89bMha7j1PnFQTy7H3FsQHN7W' },
  { id:'tether',                   symbol:'USDT',   name:'Tether',              decimals:6, swapAvailable:true,  image:'https://assets.coingecko.com/coins/images/325/large/Tether.png',          mint:'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB' },
  { id:'usd-coin',                 symbol:'USDC',   name:'USD Coin',            decimals:6, swapAvailable:true,  image:'https://assets.coingecko.com/coins/images/6319/large/usdc.png',           mint:'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v' },
  { id:'jupiter-exchange-solana',  symbol:'JUP',    name:'Jupiter',             decimals:6, swapAvailable:true,  image:'https://assets.coingecko.com/coins/images/34188/large/jup.png',           mint:'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN' },
  { id:'raydium',                  symbol:'RAY',    name:'Raydium',             decimals:6, swapAvailable:true,  image:'https://assets.coingecko.com/coins/images/13928/large/PSigc4ie_400x400.jpg', mint:'4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R' },
  { id:'orca',                     symbol:'ORCA',   name:'Orca',                decimals:6, swapAvailable:true,  image:'https://assets.coingecko.com/coins/images/17547/large/Orca_Logo.png',     mint:'orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektZE'  },
  { id:'pyth-network',             symbol:'PYTH',   name:'Pyth Network',        decimals:6, swapAvailable:true,  image:'https://assets.coingecko.com/coins/images/31924/large/pyth.png',          mint:'HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3'  },
  { id:'helium',                   symbol:'HNT',    name:'Helium',              decimals:8, swapAvailable:true,  image:'https://assets.coingecko.com/coins/images/4284/large/Helium_HNT.png',     mint:'hntyVP6YFm1Hg25TN9WGLqM12b8TQmcknKrdu1oxWux'  },
  { id:'bonk',                     symbol:'BONK',   name:'Bonk',                decimals:5, swapAvailable:true,  image:'https://assets.coingecko.com/coins/images/28600/large/bonk.jpg',          mint:'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263'  },
  { id:'dogwifcoin',               symbol:'WIF',    name:'dogwifhat',           decimals:6, swapAvailable:true,  image:'https://assets.coingecko.com/coins/images/33566/large/dogwifhat.jpg',     mint:'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm' },
  { id:'book-of-meme',             symbol:'BOME',   name:'Book of Meme',        decimals:6, swapAvailable:true,  image:'https://assets.coingecko.com/coins/images/36071/large/bome.png',          mint:'ukHH6c7mMyiWCf1b9pnWe25TSpkDDt3H5pQZgZ74J82'   },
  { id:'pudgy-penguins',           symbol:'PENGU',  name:'Pudgy Penguins',      decimals:6, swapAvailable:true,  image:'https://assets.coingecko.com/coins/images/52622/large/PUDGY_PENGUINS_PENGU_PFP.png', mint:'2zMMhcVQEXDtdE6vsFS7S7D5oUodfJHE8vd1gnBouauv' },
  { id:'pump-fun',                 symbol:'PUMP',   name:'Pump.fun',            decimals:6, swapAvailable:true,  image:'https://assets.coingecko.com/coins/images/67164/large/pump.jpg',          mint:'pumpCmXqMfrsAkQ5r49WcJnRayYRqmXz6ae8H7H9Dfn'   },
  { id:'render-token',             symbol:'RENDER', name:'Render',              decimals:8, swapAvailable:true,  image:'https://assets.coingecko.com/coins/images/11636/large/rndr.png',          mint:'rndrizKT3MK1iimdxRdWabcF7Zg7AR5T4nud4EkHBof'   },
  ...GUARDED_TOKENS.map(g => ({
    id: `guarded-${g.symbol.toLowerCase()}`, symbol: g.symbol, name: g.name, decimals: g.dec,
    swapAvailable: true, guarded: true, wrapped: true,
    image: null, mint: g.mint,   // يُملأ بالشعار الحقيقي عبر ensureTokenImages
  })),
];

export { WRAPPED_BY_COINGECKO_ID, GUARDED_SYMBOLS as WRAPPED_SYMBOLS };

const MECO_MINT         = 'A5Ln25cfww33kfUSzBb89bMha7j1PnFQTy7H3FsQHN7W';
const MECO_TOTAL_SUPPLY = 1_000_000_000;
const FETCH_TIMEOUT     = 8000;
const CUSTOM_TOKENS_KEY = '@meco_custom_tokens';

const fetchWithTimeout = (url, ms = FETCH_TIMEOUT) => {
  const ctrl  = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  return fetch(url, { signal: ctrl.signal }).finally(() => clearTimeout(timer));
};

// ─── DexScreener ──────────────────────────────────────────────────────────────
// DexScreener يقطع الاستجابة عند ~30 زوجًا للطلب الواحد، فنسأل عن الرموز على دفعات صغيرة
const DEX_BATCH = 3;
const fetchDexScreener = async (mints) => {
  const result = new Map();
  if (!mints?.length) return result;
  const chunks = [];
  for (let i = 0; i < mints.length; i += DEX_BATCH) chunks.push(mints.slice(i, i + DEX_BATCH));
  await Promise.all(chunks.map(async (chunk) => {
    try {
      const url  = `https://api.dexscreener.com/latest/dex/tokens/${chunk.join(',')}`;
      const res  = await fetchWithTimeout(url);
      if (!res.ok) return;
      const data = await res.json();
      if (!data?.pairs) return;
      for (const pair of data.pairs) {
        const ml = pair.baseToken?.address?.toLowerCase();
        if (!ml) continue;
        const ex = result.get(ml);
        if (!ex || (pair.liquidity?.usd||0) > (ex._liq||0)) {
          result.set(ml, {
            price:     parseFloat(pair.priceUsd        || 0),
            change24h: parseFloat(pair.priceChange?.h24 || 0),
            imageUrl:  pair.info?.imageUrl || null,
            _liq:      pair.liquidity?.usd || 0,
          });
        }
      }
    } catch (_) {}
  }));
  return result;
};

// ─── شعارات العملات الإضافية ───────────────────────────────────────────────────
// القاعدة: العملة المغلّفة/المجسّرة تعرض شعار أصلها (BTC/ETH…) كما في شاشة العملات العالمية، فيتطابق الشعار في كل التطبيق.
// المصدر الأول: CoinGecko (نفس مصدر شاشة العملات العالمية حيث تظهر كل الأيقونات)، والثاني DexScreener.
// تُخزَّن وتُطبَّق على CORE_TOKENS حتى تظهر الأيقونات في كل الشاشات (التبديل، التداول السريع، المحفظة).
const IMAGES_KEY = '@meco_token_images_v3';
const CG_IMAGE_IDS = {
  cbBTC: ['bitcoin', 'coinbase-wrapped-btc'], WETH: ['ethereum', 'weth'],
  WBNB: ['binancecoin'], LINK: ['chainlink'], UNI: ['uniswap'], AAVE: ['aave'], SHIB: ['shiba-inu'],
  PEPE: ['pepe'], ONDO: ['ondo-finance'], WLD: ['worldcoin-wld'], AVAX: ['avalanche-2'],
  JTO: ['jito-governance-token'], JitoSOL: ['jito-staked-sol'], mSOL: ['msol', 'marinade-staked-sol'],
  PYUSD: ['paypal-usd'], TRUMP: ['official-trump'], FARTCOIN: ['fartcoin'], POPCAT: ['popcat'],
  MEW: ['cat-in-a-dogs-world'],
  TRX: ['tron'], cbLTC: ['litecoin', 'coinbase-wrapped-ltc'], wXRP: ['ripple', 'wrapped-xrp'],
  pSOL: ['phantom-staked-sol'], KMNO: ['kamino'],
  DOGE: ['dogecoin'], cbADA: ['cardano', 'coinbase-wrapped-ada'],
};
// مصدر الشعار الواحد للعملات الموثّقة: عنوان العقد ← الرابط
const IMG_BY_MINT = {};
const applyImages = (map) => {
  for (const tk of CORE_TOKENS) {
    if (tk.guarded && map[tk.mint]) { tk.image = map[tk.mint]; IMG_BY_MINT[tk.mint] = map[tk.mint]; }
  }
};
// يُستخدم في كل الشاشات بدل قراءة token.image مباشرة (النسخ المنسوخة من العملة قد تحمل شعاراً قديماً)
export const resolveTokenImage = (tk) => {
  if (!tk) return null;
  return (tk.mint && IMG_BY_MINT[tk.mint]) || tk.image || null;
};
async function applyStoredImages() {
  try {
    const raw = await AsyncStorage.getItem(IMAGES_KEY);
    if (raw) applyImages(JSON.parse(raw));
  } catch (_) {}
}
let imagesRefreshedAt = 0;
export async function ensureTokenImages() {
  await applyStoredImages();
  if (Date.now() - imagesRefreshedAt < 10 * 60 * 1000) return;
  imagesRefreshedAt = Date.now();
  const guarded = CORE_TOKENS.filter(tk => tk.guarded);
  const map = {};
  try {
    const ids = [...new Set(guarded.flatMap(tk => CG_IMAGE_IDS[tk.symbol] || []))];
    const res = await fetchWithTimeout(
      `https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&ids=${ids.join(',')}&per_page=${ids.length}&sparkline=false`
    );
    if (res.ok) {
      const rows = await res.json();
      const byId = {};
      (Array.isArray(rows) ? rows : []).forEach(r => { if (r?.id && r.image) byId[r.id] = r.image; });
      for (const tk of guarded) {
        const hit = (CG_IMAGE_IDS[tk.symbol] || []).find(id => byId[id]);
        if (hit) map[tk.mint] = byId[hit];
      }
    }
  } catch (_) {}
  try {
    const missing = guarded.filter(tk => !map[tk.mint]);
    if (missing.length) {
      const dex = await fetchDexScreener(missing.map(tk => tk.mint));
      for (const tk of missing) {
        const u = dex.get(tk.mint.toLowerCase())?.imageUrl;
        if (u) map[tk.mint] = u;
      }
    }
  } catch (_) {}
  if (Object.keys(map).length) {
    applyImages(map);
    try {
      const old = JSON.parse((await AsyncStorage.getItem(IMAGES_KEY)) || '{}');
      await AsyncStorage.setItem(IMAGES_KEY, JSON.stringify({ ...old, ...map }));
    } catch (_) {}
  }
}

// ─── Jupiter v3 — أسعار العملات الكبرى ───────────────────────────────────────
const fetchJupiterPrices = async (mints) => {
  const result = new Map();
  if (!mints?.length) return result;
  try {
    const res  = await fetchWithTimeout(`https://lite-api.jup.ag/price/v3?ids=${mints.join(',')}`);
    if (!res.ok) return result;
    const body = await res.json();
    for (const [mint, info] of Object.entries(body || {})) {
      const p = parseFloat(info?.usdPrice || 0);
      if (p > 0) {
        result.set(mint.toLowerCase(), {
          price:     p,
          change24h: parseFloat(info?.priceChange24h || 0),
        });
      }
    }
  } catch (_) {}
  return result;
};

// ─── سعر SOL فقط بالدولار ─────────────────────────────────────────────────────
export async function getSolPriceUsd() {
  const SOL_MINT = 'So11111111111111111111111111111111111111112';
  try {
    const map = await fetchJupiterPrices([SOL_MINT]);
    return map.get(SOL_MINT.toLowerCase())?.price || 0;
  } catch (_) {
    return 0;
  }
}

// ─── سعر رمز واحد بالدولار (يُستدعى عند الحاجة فقط، مثل mSOL) ─────────────────
export async function getMintPriceUsd(mint) {
  try {
    const map = await fetchJupiterPrices([mint]);
    return map.get(String(mint).toLowerCase())?.price || 0;
  } catch (_) {
    return 0;
  }
}

// ─── الدالة الرئيسية ──────────────────────────────────────────────────────────
// تخزين مؤقت قصير + منع تكرار الطلب نفسه عند استدعائه من أكثر من شاشة في وقت واحد
const MD_TTL_MS = 15000;
let MD_CACHE = null;     // { rows, ts }
let MD_PENDING = null;
export function clearMarketCache() { MD_CACHE = null; }
export async function getJupiterMarketData() {
  if (MD_CACHE && Date.now() - MD_CACHE.ts < MD_TTL_MS) return MD_CACHE.rows;
  if (MD_PENDING) return MD_PENDING;
  MD_PENDING = (async () => {
    try {
      const rows = await loadJupiterMarketData();
      MD_CACHE = { rows, ts: Date.now() };
      return rows;
    } finally { MD_PENDING = null; }
  })();
  return MD_PENDING;
}

async function loadJupiterMarketData() {
  await applyStoredImages();
  ensureTokenImages();   // تحديث الشعارات في الخلفية دون تأخير العرض
  try {
    const customTokens = await getCustomTokens();

    const otherTokens = CORE_TOKENS.filter(t => t.symbol !== 'MECO');
    const otherMints  = otherTokens.map(t => t.mint);

    const [jupMap, mecoMap] = await Promise.all([
      fetchJupiterPrices(otherMints),
      fetchDexScreener([MECO_MINT]),
    ]);
    // DexScreener احتياطي فقط: نسأل عن العملات التي لم يُرجع Jupiter سعرها (عادةً لا شيء)
    const missingMints = otherMints.filter(m => !(jupMap.get(m.toLowerCase())?.price > 0));
    const dexOthersMap = missingMints.length ? await fetchDexScreener(missingMints) : new Map();

    // ── بيانات MECO ───────────────────────────────────────────────────────────
    const mecoData  = mecoMap.get(MECO_MINT.toLowerCase());
    const mecoPrice = mecoData?.price    || 0;
    const mecoChg   = mecoData?.change24h ?? 0;

    // ── بناء البيانات النهائية ────────────────────────────────────────────────
    const coreData = CORE_TOKENS.map((token, index) => {
      if (token.symbol === 'MECO') {
        return {
          ...token,
          current_price:               mecoPrice,
          price_change_percentage_24h: mecoChg,
          market_cap:                  mecoPrice * MECO_TOTAL_SUPPLY,
          rank: index + 1,
        };
      }

      const ml  = token.mint.toLowerCase();
      const jup = jupMap.get(ml);
      const dex = dexOthersMap.get(ml);

      let price, change24h;
      if (jup && jup.price > 0) {
        price     = jup.price;
        change24h = jup.change24h;
      } else {
        price     = dex?.price    || 0;
        change24h = dex?.change24h ?? 0;
      }

      const resolvedImage = token.guarded ? (token.image || dex?.imageUrl || null) : (dex?.imageUrl || token.image);

      if (token.symbol === 'USDT' || token.symbol === 'USDC') {
        if (price < 0.95 || price > 1.05 || price === 0) price = 1.00;
        change24h = Math.abs(change24h) > 5 ? 0 : (+(change24h.toFixed(2)) || 0);
      }

      return {
        ...token,
        image:                       resolvedImage,
        current_price:               price,
        price_change_percentage_24h: change24h,
        market_cap:                  0,
        rank: index + 1,
      };
    });

    // ── رموز مخصصة ───────────────────────────────────────────────────────────
    let updatedCustom = [...customTokens];
    if (customTokens.length > 0) {
      const customMints  = customTokens.map(t => t.mint);
      const customDexMap = await fetchDexScreener(customMints);
      updatedCustom = customTokens.map((token, i) => {
        const info = customDexMap.get(token.mint.toLowerCase());
        return {
          ...token,
          image:                       info?.imageUrl || token.image,
          current_price:               info?.price    ?? token.current_price    ?? 0,
          price_change_percentage_24h: info?.change24h ?? token.price_change_percentage_24h ?? 0,
          rank: CORE_TOKENS.length + i + 1,
        };
      });
    }

    return [...coreData, ...updatedCustom];
  } catch (err) {
    console.error('getJupiterMarketData error:', err.message);
    throw err;
  }
}

// ─── إدارة الرموز المخصصة ─────────────────────────────────────────────────────
export async function getCustomTokens() {
  try {
    const s = await AsyncStorage.getItem(CUSTOM_TOKENS_KEY);
    return s ? JSON.parse(s) : [];
  } catch (_) { return []; }
}

export async function saveCustomToken(token) {
  const existing = await getCustomTokens();
  if (existing.find(t => t.mint.toLowerCase() === token.mint.toLowerCase()))
    throw svcError('token_added');
  const updated = [...existing, token];
  await AsyncStorage.setItem(CUSTOM_TOKENS_KEY, JSON.stringify(updated));
  clearMarketCache();
  return updated;
}

export async function deleteCustomToken(mintAddress) {
  const existing = await getCustomTokens();
  const updated  = existing.filter(t => t.mint.toLowerCase() !== mintAddress.toLowerCase());
  await AsyncStorage.setItem(CUSTOM_TOKENS_KEY, JSON.stringify(updated));
  clearMarketCache();
  return updated;
}

export async function fetchCustomTokenByMint(mintAddress) {
  if (!mintAddress || mintAddress.trim().length < 32) throw svcError('invalid_contract');
  const mint = mintAddress.trim();
  if (CORE_TOKENS.find(t => t.mint.toLowerCase() === mint.toLowerCase()))
    throw svcError('token_in_list');

  const res = await fetchWithTimeout(`https://api.dexscreener.com/latest/dex/tokens/${mint}`, 10000);
  if (!res.ok) throw svcError('server_failed');
  const data = await res.json();
  if (!data?.pairs?.length) throw svcError('no_token_data');

  const pair = data.pairs.reduce((b, p) =>
    (p.liquidity?.usd||0) > (b.liquidity?.usd||0) ? p : b, data.pairs[0]);

  return {
    id: mint, symbol: pair.baseToken?.symbol || 'UNKNOWN',
    name: pair.baseToken?.name || 'Unknown Token',
    decimals: 9, swapAvailable: true,
    image: pair.info?.imageUrl || null, mint,
    current_price:               parseFloat(pair.priceUsd         || 0),
    price_change_percentage_24h: parseFloat(pair.priceChange?.h24 || 0),
    market_cap: 0, isCustom: true,
  };
}
