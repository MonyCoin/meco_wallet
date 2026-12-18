// services/tokenSafetyService.js
// فحص أمان العملة: قراءة مباشرة من السلسلة (بلا خادم وبلا مفاتيح).
//  • صلاحية الإصدار (mint) وصلاحية التجميد (freeze) وإضافات Token-2022 الخطرة
//  • تركّز أكبر 10 حسابات (معلومة فقط، لا تدخل في الحكم)
import * as web3 from '@solana/web3.js';
import { default as heliusService } from './heliusService';
import { CORE_TOKENS } from './jupiterMarketService';
import { classifyMintSafety, topHoldersPct } from './pureHelpers';

const SOL_MINT  = 'So11111111111111111111111111111111111111112';
const CACHE_TTL = 10 * 60 * 1000;
const cache = {};

// مدرجة ومراجَعة داخل التطبيق (ما عدا SOL الأصلية وMECO التي يُحكم عليها كغيرها)
const isListed = (mint) => CORE_TOKENS.some(t => t.mint === mint && t.symbol !== 'MECO' && t.mint !== SOL_MINT);

async function getConnection() {
  try { return await heliusService.getConnection(); }
  catch (_) { return new web3.Connection('https://api.mainnet-beta.solana.com', 'confirmed'); }
}

// يُرجع null للعملة الأصلية SOL (لا حساب mint لها)، وإلا كائن النتيجة أو { error: true } عند تعذّر القراءة
export async function getTokenSafety(mint) {
  if (!mint || mint === SOL_MINT) return null;
  const hit = cache[mint];
  if (hit && Date.now() - hit.at < CACHE_TTL) return hit.data;
  try {
    const connection = await getConnection();
    const pk   = new web3.PublicKey(mint);
    const acct = await connection.getParsedAccountInfo(pk);
    const info = acct?.value?.data?.parsed?.info;
    if (!info || typeof info.supply === 'undefined') throw new Error('mint_unreadable');
    const res = classifyMintSafety(info, isListed(mint));

    let conc = null;
    try {
      const largest = await connection.getTokenLargestAccounts(pk);
      conc = topHoldersPct((largest?.value || []).map(a => a.amount), info.supply, 10);
    } catch (_) { conc = null; }

    const data = { ...res, concentration: conc };
    cache[mint] = { at: Date.now(), data };
    return data;
  } catch (_) {
    return { error: true };   // لا يُخزَّن: يُعاد المحاولة في الطلب التالي
  }
}
