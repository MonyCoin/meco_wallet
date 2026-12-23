// services/pureHelpers.js
// دوال نقية (بلا اعتماد على React Native أو الشبكة) لتسهيل اختبارها آلياً في GitHub Actions.
// مكتوبة بصيغة CommonJS عمداً ليعمل نفس الملف في التطبيق (Metro) وفي اختبارات Node.

// تحويل مبلغ عشري إلى أصغر وحدة (lamports وما يماثلها) دون أخطاء الفاصلة العائمة.
// السلوك: قطع (truncate) للكسور الزائدة عن decimals، ويُعيد BigInt. المبلغ غير الصالح أو ≤ 0 يُعيد 0n.
function toBaseUnits(amount, decimals) {
  const d = Number.isInteger(decimals) && decimals >= 0 && decimals <= 30 ? decimals : 9;
  const n = typeof amount === 'string' ? Number(amount) : amount;
  if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0 || n >= 1e21) return 0n;
  // نُبقي 3 خانات إضافية لامتصاص ضجيج الفاصلة العائمة ثم نقطع عند decimals
  const fixed = n.toFixed(Math.min(d + 3, 100));
  const parts = fixed.split('.');
  const whole = parts[0];
  const frac  = parts[1] || '';
  return BigInt(whole + (frac + '0'.repeat(d)).slice(0, d));
}

// رسالة مفهومة للمستخدم: أخطاء الخدمات المترجمة (SVC_*) تُعرض كما هي، ورسائل الشبكة الخام تُحوَّل لنص مترجم
function friendlySendError(error, t) {
  const raw = String((error && error.message) || error || '');
  if (error && typeof error.code === 'string' && error.code.startsWith('SVC_')) return raw;
  if (/Attempt to debit an account but found no record of a prior credit|insufficient lamports|insufficient funds/i.test(raw)) {
    return t('sendScreen.alerts.sender_needs_sol');
  }
  if (/blockhash|block height exceeded|expired/i.test(raw)) return t('sendScreen.alerts.tx_expired');
  if (/Network request failed|fetch failed|timeout|timed out/i.test(raw)) return t('sendScreen.alerts.network_failed');
  if (/User rejected|cancel/i.test(raw)) return t('sendScreen.alerts.cancelled');
  // أي رسالة خام أخرى: نص عام + أول جزء من الرسالة للتشخيص
  return raw ? `${t('sendScreen.alerts.sendFailed')}\n${raw.slice(0, 120)}` : t('sendScreen.alerts.sendFailed');
}

function sessionAccounts(session) {
  const out = [];
  try {
    Object.values((session && session.namespaces) || {}).forEach((ns) => {
      ((ns && ns.accounts) || []).forEach((a) => {
        const pk = String(a).split(':').pop();
        if (pk) out.push(pk);
      });
    });
  } catch (_) {}
  return out;
}

// true إذا كانت الجلسة تخص الحساب النشط، أو إذا تعذّر تحديد حساب الجلسة (سلوك سابق)
function sessionMatchesActive(session, activePubkey) {
  const accs = sessionAccounts(session);
  if (accs.length === 0 || !activePubkey) return true;
  return accs.includes(activePubkey);
}

// نتيجة تحقق Reown من هوية الموقع (VALID / INVALID / UNKNOWN + تصنيف احتيال)
function readVerify(ctx) {
  const v = (ctx && ctx.verified) || {};
  return {
    scam:       v.isScam === true,
    validation: v.validation || 'UNKNOWN',
    origin:     v.origin || '',
  };
}

// استخراج قيمة uri من رابط meco-wallet://wc?uri=... (تُعاد كما هي دون فك ترميز)
// المشفّر (wc%3A...) يُقطع عند أول & ، وغير المشفّر يؤخذ كاملاً.
function extractWcUri(url) {
  if (typeof url !== 'string' || !url.startsWith('meco-wallet://wc')) return '';
  const m    = url.match(/[?&]uri=(.*)$/);
  const rest = m ? m[1] : '';
  return /^wc%3A/i.test(rest) ? rest.split('&')[0] : rest;
}

// اختيار أيقونة الموقع من بيانات WalletConnect: نتجاوز SVG (لا يدعمها Image في RN)
// ونحوّل المسارات النسبية (/icon.png) إلى روابط كاملة اعتماداً على نطاق الموقع
function resolveSiteIcon(icons, url) {
  const origin = ((typeof url === 'string' ? url : '').match(/^[a-z][a-z0-9+.-]*:\/\/[^/?#]+/i) || [''])[0];
  const list = Array.isArray(icons) ? icons : [];
  for (const raw of list) {
    if (typeof raw !== 'string' || !raw) continue;
    if (/\.svg(\?|#|$)/i.test(raw)) continue;
    if (/^https?:\/\//i.test(raw)) return raw;
    if (raw.startsWith('//')) return 'https:' + raw;
    if (origin) return origin + (raw.startsWith('/') ? raw : '/' + raw);
  }
  return null;
}

// تجهيز قائمة المواقع المتصلة من كائن الجلسات النشطة (topic -> session)
// الناتج مرتب أبجدياً بالاسم، وكل عنصر: { topic, name, host, url, icon, account }
function buildSiteList(sessions) {
  const out = [];
  try {
    Object.keys(sessions || {}).forEach((topic) => {
      const s    = sessions[topic] || {};
      const meta = (s.peer && s.peer.metadata) || {};
      const url  = typeof meta.url === 'string' ? meta.url : '';
      const host = url.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').split(/[/?#]/)[0];
      const accs = sessionAccounts(s);
      out.push({
        topic,
        name:    meta.name || host || 'dApp',
        host,
        url,
        icon:    resolveSiteIcon(meta.icons, url),
        fallbackIcon: host ? `https://www.google.com/s2/favicons?domain=${host}&sz=128` : null,
        account: accs[0] || '',
      });
    });
  } catch (_) {}
  return out.sort((a, b) => String(a.name).localeCompare(String(b.name)));
}

// ─── فحص أمان العملة (دوال نقية) ────────────────────────────────────────────
// إضافات Token-2022 التي تعطي جهة خارجية سيطرة على أرصدة الحاملين
const RISKY_EXTENSIONS = ['permanentDelegate', 'transferHook'];

// يقرأ حقول حساب العملة (mint) المُحلَّلة ويُرجع الحكم:
//  clean  = لا صلاحية إصدار ولا تجميد ولا إضافات خطرة
//  listed = توجد صلاحيات لكن العملة مدرجة ومراجَعة داخل التطبيق (مثل USDC/USDT والعملات المغلّفة)
//  danger = توجد صلاحيات وعملة غير مدرجة
function classifyMintSafety(info, listed) {
  const i = info || {};
  const mintActive   = !!i.mintAuthority;
  const freezeActive = !!i.freezeAuthority;
  const exts = Array.isArray(i.extensions) ? i.extensions : [];
  const riskyExt = exts.map(e => e && e.extension).filter(n => RISKY_EXTENSIONS.includes(n));
  const anyActive = mintActive || freezeActive || riskyExt.length > 0;
  const verdict = !anyActive ? 'clean' : (listed ? 'listed' : 'danger');
  return { verdict, mintActive, freezeActive, riskyExt };
}

// نسبة ما يملكه أكبر n حسابات من المعروض (٪ بخانتين عشريتين). تُرجع null إن تعذّر الحساب.
function topHoldersPct(amounts, supply, n = 10) {
  try {
    const sup = BigInt(String(supply));
    if (sup <= 0n || !Array.isArray(amounts)) return null;
    const top = amounts.map(a => BigInt(String(a))).sort((a, b) => (a < b ? 1 : a > b ? -1 : 0)).slice(0, n);
    const sum = top.reduce((a, b) => a + b, 0n);
    const bp  = (sum * 10000n) / sup;
    return Math.min(100, Number(bp) / 100);
  } catch (_) { return null; }
}


// تصنيف العملات الإضافية حسب مصدرها (إفصاح فقط، لا يغيّر حكم الأمان ولا يمنع أي عملية).
//  native  = أصلية على سولانا      staked = سيولة مخزّنة (عقد تخزين)
//  issuer  = مغلّفة من جهة مصدِرة (مثل Coinbase وHex Trust)
//  bridged = مجسّرة من شبكة أخرى (قيمتها تعتمد على الجسر أو الجهة المصدِرة)
// أي عملة تُضاف إلى guardedTokens.js يجب أن تُصنَّف هنا (يفحص ذلك اختبار آلي).
const TOKEN_KINDS = {
  'cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij': 'issuer',   // cbBTC
  '7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs': 'bridged',  // WETH
  '9gP2kCy3wA1ctvYWQk75guqXuHfrEomqydHLtcTCqiLa': 'bridged',  // WBNB
  'LinkhB3afbBKb2EQQu7s7umdZceV3wcvAUJhQAfQ23L': 'bridged',  // LINK
  'uniHfuPhEQSrtpzXpJZDCSq53yaejKKpNhFUiKoHKHV': 'bridged',  // UNI
  'AavE1kKKnesPw4MuRJmJ9jZs9QzEE8CPxQ3ViczUDfc1': 'bridged',  // AAVE
  'shib5gSoVKPjwkXrxRk7SbQFzb2R9rQB3TgQWYX4RwW': 'bridged',  // SHIB
  'PEPEqnuuCDbBC89p1u9vpnP1KQ2oj1xTcQBsjt9X55m': 'bridged',  // PEPE
  'ondohH8Vssxiqcy5u6Efi4AYN17KZrzQtv2a91dnrgW': 'bridged',  // ONDO
  'WLDTE73PPdfFFjhpBz8Yuhvx5N45gvgEgyMXqwa3rFn': 'bridged',  // WLD
  'avaxGHCq3T7hoxd73oY2KY9hJSTaeMibXvHy5KNzh5D': 'bridged',  // AVAX
  'jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL': 'native',   // JTO
  'J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn': 'staked',   // JitoSOL
  'mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So': 'staked',   // mSOL
  '2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo': 'native',   // PYUSD
  '6p6xgHyF7AeE6TZkSmFsko444wqoP15icUSqi2jfGiPN': 'native',   // TRUMP
  '9BB6NFEcjBCtnNLFko2FqVQBq8HHM13kCyYcdQbgpump': 'native',   // FARTCOIN
  '7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr': 'native',   // POPCAT
  'MEW1gQWJ3nEXg2qgERiKu7FAFj79PHvQVREQUzScPP5': 'native',   // MEW
  'GbbesPbaYh5uiAZSYNXTc7w9jty1rpg3P9L4JeN4LkKc': 'bridged',  // TRX
  'cbLTC4T5NpzSUtQ7ekgEMZGaUPVJY1ko6BUikqa4gGf': 'bridged',  // cbLTC
  '6UpQcMAb5xMzxc7ZfPaVMgx3KqsvKZdT5U718BzD5We2': 'issuer',   // wXRP
  'pSo1f9nQXWgXibFtKf7NWYxb5enAM4qfP6UJSiXRQfL': 'staked',   // pSOL
  'KMNo3nJsBXfcpJTVhZcXLW7RmTwTt4GVFE7suUBo9sS': 'native',   // KMNO
  'DoGEV7LASBkQbibMc5k5vKnTZoMg423GpJ5QtJEGfm7R': 'bridged',  // DOGE
  'cbADAmv9issuPfhFwyQG3xac4DGPd1LDSt1oz7vwJsg': 'bridged',  // cbADA
};
const tokenKindOf = (mint) => TOKEN_KINDS[mint] || null;
// يُرجع 'issuer' أو 'bridged' فقط (الأنواع التي تستلزم إفصاحاً) وإلا null
const tokenDisclosureOf = (mint) => { const k = tokenKindOf(mint); return (k === 'issuer' || k === 'bridged') ? k : null; };

// استبدال صفوف العملات العالمية الأصلية (BTC/ETH/BNB/LTC/XRP/ADA) بنسختها المتداولة عندنا (cbBTC/WETH/WBNB/cbLTC/wXRP/cbADA).
// القاعدة: عملة موثّقة غير أصلية على سولانا ورمزها يختلف عن رمز الصف العالمي. السعر والتغيّر والترتيب تبقى من CoinGecko.
function swapGlobalRowsForTradable(rows, guarded, core) {
  const byCg = {};
  for (const g of guarded || []) if (g.cg && !g.native && !byCg[g.cg]) byCg[g.cg] = g;
  return (rows || []).map((r) => {
    const g = byCg[r.id];
    if (!g || String(r.symbol || '').toUpperCase() === g.symbol.toUpperCase()) return r;
    const tk = (core || []).find((c) => c.mint === g.mint);
    if (!tk) return r;
    return {
      ...tk, id: r.id, symbol: g.symbol, name: g.name, image: tk.image || null,
      isExternal: false, type: 'solana_wrapped', coingeckoId: r.id, rank: r.rank,
      current_price: r.current_price, price_change_percentage_24h: r.price_change_percentage_24h,
      high: r.high, low: r.low,
    };
  });
}

// تنقية قائمة العملات العالمية: نحذف المشتقات والمغلّفة المكرّرة والمستقرة (غير المتداولة عندنا)، ثم نقتصر على أكبر `limit` عملة.
// العملات المتداولة عندنا (نسخة سولانا الحقيقية أو id ضمن keepIds) تبقى دائماً حتى لو خارج الحد.
const NOISE_RE = /wrapped|staked|staking|bridged|restaked|liquid|binance-peg|steth|wsteth|weeth|rseth|ezeth|cbeth|reth|usdt0|usd0/i;
const NOISE_IDS = new Set(['weth', 'wbnb', 'wrapped-bnb', 'wrapped-eeth', 'wrapped-steth', 'bridged-usdc-polygon-pos-bridge']);
const isStableRow = (r) => r.current_price > 0.97 && r.current_price < 1.03 && Math.abs(r.price_change_percentage_24h || 0) < 1;
function curateGlobalRows(rows, keepIds, limit) {
  const keep = keepIds instanceof Set ? keepIds : new Set(keepIds || []);
  const tradable = (r) => (r.mint && !String(r.mint).startsWith('external:')) || keep.has(r.id);
  const clean = (rows || []).filter((r) =>
    tradable(r) || !(NOISE_IDS.has(r.id) || NOISE_RE.test(r.id || '') || NOISE_RE.test(r.name || '') || isStableRow(r)));
  if (!limit) return clean;
  return clean.filter((r, i) => i < limit || tradable(r));
}

module.exports = { curateGlobalRows, swapGlobalRowsForTradable, TOKEN_KINDS, tokenKindOf, tokenDisclosureOf, resolveSiteIcon, buildSiteList, toBaseUnits, friendlySendError, sessionAccounts, sessionMatchesActive, readVerify, extractWcUri, classifyMintSafety, topHoldersPct };
