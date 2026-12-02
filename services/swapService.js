import * as web3 from '@solana/web3.js';
import * as SecureStore from 'expo-secure-store';
import bs58 from 'bs58';
import { Buffer } from 'buffer';

import { getSolBalance, getTokenBalance } from './heliusService';
import { default as heliusService } from './heliusService';
import { svcError, svcText } from './svcError';
import { toBaseUnits } from './pureHelpers';
import { GUARDED_TOKENS, GUARDED_SYMBOLS, GUARDED_MINTS, IMPACT_BLOCK_PCT } from './guardedTokens';
import { v2Quote, executeV2Swap, sendServiceFee, markV2Only, isV2Only } from './jupiterV2';

// ─── TOKEN_MINTS ──────────────────────────────────────────────────────────────
export const TOKEN_MINTS = {
  SOL:    'So11111111111111111111111111111111111111112',
  MECO:   'A5Ln25cfww33kfUSzBb89bMha7j1PnFQTy7H3FsQHN7W',
  USDT:   'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB',
  USDC:   'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
  JUP:    'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',
  RAY:    '4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R',
  BONK:   'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263',
  WIF:    'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm',
  PYTH:   'HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3',
  HNT:    'hntyVP6YFm1Hg25TN9WGLqM12b8TQmcknKrdu1oxWux',
  ORCA:   'orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektZE',
  BOME:   'ukHH6c7mMyiWCf1b9pnWe25TSpkDDt3H5pQZgZ74J82',
  PENGU:  '2zMMhcVQEXDtdE6vsFS7S7D5oUodfJHE8vd1gnBouauv',
  PUMP:   'pumpCmXqMfrsAkQ5r49WcJnRayYRqmXz6ae8H7H9Dfn',
  RENDER: 'rndrizKT3MK1iimdxRdWabcF7Zg7AR5T4nud4EkHBof',
  ...Object.fromEntries(GUARDED_TOKENS.map(g => [g.symbol, g.mint])),
};

// ─── TOKEN_DECIMALS ───────────────────────────────────────────────────────────
export const TOKEN_DECIMALS = {
  SOL:    9,
  MECO:   9,
  USDT:   6,
  USDC:   6,
  JUP:    6,
  RAY:    6,
  BONK:   5,
  WIF:    6,
  PYTH:   6,
  HNT:    8,
  ORCA:   6,
  BOME:   6,
  PENGU:  6,
  PUMP:   6,
  RENDER: 8,
  ...Object.fromEntries(GUARDED_TOKENS.map(g => [g.symbol, g.dec])),   // تُستبدل بقيمة السلسلة قبل أي تبديل
};
// ─── ثوابت ────────────────────────────────────────────────────────────────────
const FEE_COLLECTOR_ADDRESS = 'BkaJsFAJKPQZgreBFLrY2pPUi44fTJzXhmeBc8LeuF5W';
const SERVICE_FEE_SOL       = 0.0005;
// ✅ lite-api.jup.ag هو المسار الموثّق حاليًا من Jupiter بعد ترحيل منصة
// المطورين (نفس المسار المستخدم أصلاً لخدمة الأسعار في التطبيق) — مجاني
// وبدون مفتاح API، فلا يوجد سر يمكن تسريبه ولا خطر تعطّل بسبب إلغاء مفتاح.
// quote-api.jup.ag/v6 القديم وأي مفتاح مُستخرَج من الموقع العام أُزيلا بالكامل.
const JUPITER_QUOTE_API = 'https://lite-api.jup.ag/swap/v1/quote';
const JUPITER_SWAP_API  = 'https://lite-api.jup.ag/swap/v1/swap';

const API_HEADERS = {
  'Accept':       'application/json',
  'Content-Type': 'application/json',
};

// ─── Helpers ──────────────────────────────────────────────────────────────────
const fetchWithTimeout = async (url, options = {}, timeoutMs = 30000) => {
  const controller = new AbortController();
  const timeoutId  = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...options, signal: controller.signal, credentials: 'omit' });
    clearTimeout(timeoutId);
    return res;
  } catch (err) {
    clearTimeout(timeoutId);
    if (err.name === 'AbortError') throw svcError('timeout');
    if (err.message.includes('Network request failed')) throw svcError('connect_failed');
    throw err;
  }
};

function getKeypairFromPrivateKey(privateKey) {
  if (!privateKey) throw svcError('no_key');
  const secretKey = privateKey.startsWith('[')
    ? new Uint8Array(JSON.parse(privateKey))
    : bs58.decode(privateKey);
  return web3.Keypair.fromSecretKey(secretKey);
}

async function getConnection() {
  try {
    return await heliusService.getConnection();
  } catch (err) {
    console.warn('⚠️ [Swap] heliusService فشل، استخدام الاحتياطي:', err.message);
    return new web3.Connection('https://api.mainnet-beta.solana.com', 'confirmed');
  }
}

// ✅ يتحقق من حالة توقيع معاملة فعليًا على الشبكة — منفصل عن confirmTransaction
// المحلي الذي قد يفشل أو يتوقف بسبب تايم آوت حتى لو المعاملة نجحت بالفعل
async function checkSignatureConfirmed(connection, signature) {
  try {
    const { value } = await connection.getSignatureStatuses([signature]);
    const status = value?.[0];
    if (!status) return null;      // لا يوجد أثر للمعاملة على الشبكة إطلاقًا
    if (status.err) return false;  // فشلت فعليًا على الشبكة
    if (status.confirmationStatus === 'confirmed' || status.confirmationStatus === 'finalized') return true;
    return null;                    // لسه غير مؤكدة (pending)
  } catch (_) {
    return null;
  }
}

// ─── الخانات العشرية من السلسلة (للعملات الإضافية) ───────────────────────────
const DECIMALS_CACHE = {};
export async function resolveDecimalsByMint(mint, fallback = null) {
  if (DECIMALS_CACHE[mint] != null) return DECIMALS_CACHE[mint];
  try {
    const connection = await getConnection();
    const info = await connection.getParsedAccountInfo(new web3.PublicKey(mint));
    const d = info?.value?.data?.parsed?.info?.decimals;
    if (typeof d === 'number') { DECIMALS_CACHE[mint] = d; return d; }
  } catch (_) {}
  if (fallback != null) return fallback;
  throw svcError('quote_failed', { msg: 'decimals_unavailable' });
}
async function decimalsFor(symbol) {
  if (GUARDED_SYMBOLS.includes(symbol)) {
    const d = await resolveDecimalsByMint(TOKEN_MINTS[symbol]);   // بلا تخمين: إن تعذّرت القراءة يتوقف التبديل
    TOKEN_DECIMALS[symbol] = d;
    return d;
  }
  return TOKEN_DECIMALS[symbol] || 9;
}

// ─── getSwapQuote ─────────────────────────────────────────────────────────────
export async function getSwapQuote(inputMint, outputMint, amount, slippageBps = 100) {
  if (!inputMint || !outputMint) throw svcError('unsupported_token');

  // عملة أخرجتها Metis من التوجيه العادي (مثل MECO) → مباشرة إلى Swap V2
  if (isV2Only(inputMint, outputMint)) {
    try { return await v2Quote(inputMint, outputMint, amount, slippageBps); }
    catch (err) { throw svcError('quote_failed', { msg: err.message || '' }); }
  }

  const isMeco      = inputMint === TOKEN_MINTS.MECO || outputMint === TOKEN_MINTS.MECO;
  const extraParams = isMeco ? '&onlyDirectRoutes=false' : '';
  const url = `${JUPITER_QUOTE_API}?inputMint=${inputMint}&outputMint=${outputMint}&amount=${amount}&slippageBps=${slippageBps}${extraParams}`;

  try {
    console.log('🔍 [Quote] جاري الطلب من lite-api...');
    const res = await fetchWithTimeout(url, { method: 'GET', headers: API_HEADERS }, 15000);
    if (!res.ok) throw new Error(await res.text());
    const quote = await res.json();
    if (!quote?.routePlan) throw svcError('no_route');
    console.log('✅ [Quote] نجح');
    return quote;
  } catch (err) {
    console.warn('❌ [Quote] فشل:', err.message);
    // احتياطي: Swap V2 (يُستعمل فقط عند فشل المسار العادي)
    try {
      const q = await v2Quote(inputMint, outputMint, amount, slippageBps);
      const msg = err.message || '';
      if (msg.includes('not tradable') || msg.includes('TOKEN_NOT_TRADABLE') || err.code === 'SVC_no_route') {
        [inputMint, outputMint].forEach(m => { if (m === TOKEN_MINTS.MECO) markV2Only(m); });
      }
      return q;
    } catch (_) {}
    throw svcError('quote_failed', { msg: err.message || '' });
  }
}

// ─── buildSwapTransaction (Versioned) ────────────────────────────────────────
export async function buildSwapTransaction(quote, userPublicKey) {
  try {
    console.log('🛠️ [Build] جاري بناء المعاملة عبر lite-api...');
    const res = await fetchWithTimeout(JUPITER_SWAP_API, {
      method:  'POST',
      headers: API_HEADERS,
      body:    JSON.stringify({
        quoteResponse:             quote,
        userPublicKey:             userPublicKey.toString(),
        wrapAndUnwrapSol:          true,
        dynamicComputeUnitLimit:   true,
        prioritizationFeeLamports: 'auto',
        asLegacyTransaction:       false,
      }),
    }, 20000);

    if (!res.ok) throw new Error(await res.text());
    const data = await res.json();
    if (!data.swapTransaction) throw svcError('tx_incomplete');
    console.log('✅ [Build] نجح');
    return data;
  } catch (err) {
    console.warn('❌ [Build] فشل:', err.message);
    throw svcError('build_failed_detail', { msg: err.message || '' });
  }
}

// ─── executeSwapTransaction ───────────────────────────────────────────────────
// ✅ معاملة ذرية Atomic: التبادل + رسوم الخدمة في معاملة Versioned واحدة
async function executeSwapTransaction(quote, userPubKey, keypair, connection) {
  const swapData           = await buildSwapTransaction(quote, userPubKey);
  const swapTransactionBuf = Buffer.from(swapData.swapTransaction, 'base64');
  let transaction          = web3.VersionedTransaction.deserialize(swapTransactionBuf);

  const addressLookupTableAccounts = await Promise.all(
    transaction.message.addressTableLookups.map(async (lookup) => {
      return (await connection.getAddressLookupTable(lookup.accountKey)).value;
    })
  );

  const message = web3.TransactionMessage.decompile(transaction.message, {
    addressLookupTableAccounts,
  });

  // ✅ إضافة رسوم الخدمة — المعاملة ذرية Atomic
  message.instructions.push(
    web3.SystemProgram.transfer({
      fromPubkey: userPubKey,
      toPubkey:   new web3.PublicKey(FEE_COLLECTOR_ADDRESS),
      lamports:   Math.floor(SERVICE_FEE_SOL * web3.LAMPORTS_PER_SOL),
    })
  );

  const latestBlockhash   = await connection.getLatestBlockhash('confirmed');
  message.recentBlockhash = latestBlockhash.blockhash;

  transaction = new web3.VersionedTransaction(
    message.compileToV0Message(addressLookupTableAccounts)
  );
  transaction.sign([keypair]);

  // الإرسال مع Fallback
  let swapSignature;
  try {
    swapSignature = await connection.sendRawTransaction(transaction.serialize(), {
      skipPreflight:       true,
      maxRetries:          5,
      preflightCommitment: 'processed',
    });
  } catch (sendErr) {
    console.warn('⚠️ [Swap] إعادة الإرسال بدون skipPreflight...');
    swapSignature = await connection.sendRawTransaction(transaction.serialize(), {
      skipPreflight: false,
      maxRetries:    3,
    });
  }

  console.log(`⏳ [Swap] تم الإرسال: ${swapSignature}. جاري التأكيد...`);

  // التأكيد مع 3 محاولات وتحديث Blockhash
  let confirmation;
  let currentBlockhash = latestBlockhash;

  for (let confirmAttempt = 0; confirmAttempt < 3; confirmAttempt++) {
    try {
      confirmation = await connection.confirmTransaction({
        signature:            swapSignature,
        blockhash:            currentBlockhash.blockhash,
        lastValidBlockHeight: currentBlockhash.lastValidBlockHeight,
      }, 'confirmed');

      if (!confirmation.value.err) break;
      throw svcError('tx_rejected');
    } catch (confirmErr) {
      if (confirmAttempt < 2) {
        currentBlockhash = await connection.getLatestBlockhash('confirmed');
        await new Promise(r => setTimeout(r, 2000));
      } else {
        // ✅ قبل الاستسلام: نتحقق فعليًا من حالة هذا التوقيع على الشبكة.
        // فشل confirmTransaction المحلي (تايم آوت مثلاً) لا يعني بالضرورة
        // فشل المعاملة فعليًا — لو تأكدت بالفعل، نعتبرها نجاح بدل ما نرجع
        // للحلقة الخارجية فتبني معاملة جديدة وتخصم رسوم المنصة مرة تانية
        // على نفس العملية.
        const actuallyConfirmed = await checkSignatureConfirmed(connection, swapSignature);
        if (actuallyConfirmed === true) {
          confirmation = { value: { err: null } };
          break;
        }
        throw confirmErr;
      }
    }
  }

  if (confirmation?.value?.err) throw svcError('tx_rejected');

  return { swapSignature };
}

// ─── executeSwap ──────────────────────────────────────────────────────────────
export async function executeSwap(
  inputSymbol, outputSymbol, amount,
  slippageBps = 100, maxRetries = 3,
  publicKey, privateKey
) {
  console.log(`🚀 [Swap] بدء: ${amount} ${inputSymbol} → ${outputSymbol}`);

  if (!TOKEN_MINTS[inputSymbol] || !TOKEN_MINTS[outputSymbol]) {
    return { success: false, error: svcText('unsupported_token') };
  }

  // ── إعداد أولي ────────────────────────────────────────────────────────────
  let keypair, userPubKey, connection;
  try {
    // أمان: لا نقرأ مفتاحًا قديمًا احتياطيًا؛ يجب تمرير مفتاح الحساب النشط صراحة
    if (!privateKey) throw svcError('no_key');
    keypair    = getKeypairFromPrivateKey(privateKey);
    userPubKey = publicKey  ? new web3.PublicKey(publicKey) : keypair.publicKey;
    connection = await getConnection();
  } catch (err) {
    return { success: false, error: svcText('init_failed', { msg: err.message }) };
  }

  // ── التحقق من الرصيد ──────────────────────────────────────────────────────
  try {
    const balanceCheck = await checkBalance(inputSymbol, amount, userPubKey.toString());
    if (!balanceCheck.hasBalance) {
      return { success: false, error: svcText('insufficient_input', { symbol: inputSymbol }) };
    }
  } catch (err) {
    return { success: false, error: svcText('balance_check_failed', { msg: err.message }) };
  }

  // ── حلقة Retry — الرسوم لا تتكرر لأن المعاملة ذرية ─────────────────────
  let inputDecimals, outputDecimals;
  try {
    inputDecimals  = await decimalsFor(inputSymbol);
    outputDecimals = await decimalsFor(outputSymbol);
  } catch (err) {
    return { success: false, error: svcText('init_failed', { msg: err.message }) };
  }
  const amountInLamports = toBaseUnits(amount, inputDecimals).toString();

  let lastError;
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      console.log(`🔄 [Swap] المحاولة ${attempt}/${maxRetries}...`);

      const quote = await getSwapQuote(
        TOKEN_MINTS[inputSymbol],
        TOKEN_MINTS[outputSymbol],
        amountInLamports,
        slippageBps,
      );

      // حماية احتياطية: أوقف التنفيذ إن كان التأثير السعري > 5% لعملة إضافية (MECO يُترك للمستخدم بعد تأكيد صريح في الواجهة)
      const guardedPair = GUARDED_MINTS.includes(TOKEN_MINTS[inputSymbol]) || GUARDED_MINTS.includes(TOKEN_MINTS[outputSymbol]);
      if (guardedPair && parseFloat(quote.priceImpactPct || 0) * 100 > IMPACT_BLOCK_PCT) {
        return { success: false, error: 'PRICE_IMPACT_TOO_HIGH' };
      }

      let swapSignature, outputAmount;
      if (quote._v2) {
        const r = await executeV2Swap({
          inputMint: TOKEN_MINTS[inputSymbol], outputMint: TOKEN_MINTS[outputSymbol],
          amount: amountInLamports, slippageBps, quotedOut: quote.outAmount,
          keypair, userPubKey, connection,
        });
        swapSignature = r.signature;
        outputAmount  = r.outAmount / Math.pow(10, outputDecimals);
        await sendServiceFee({
          connection, keypair, userPubKey, feeTo: FEE_COLLECTOR_ADDRESS,
          lamports: Math.floor(SERVICE_FEE_SOL * web3.LAMPORTS_PER_SOL),
        });
      } else {
        ({ swapSignature } = await executeSwapTransaction(quote, userPubKey, keypair, connection));
        outputAmount = parseInt(quote.outAmount) / Math.pow(10, outputDecimals);
      }

      console.log(`🎉 [Swap] نجاح تام: ${swapSignature}`);

      return {
        success:      true,
        signature:    swapSignature,
        feeSignature: swapSignature,
        inputAmount:  amount,
        outputAmount,
        inputSymbol,
        outputSymbol,
        explorerUrl:  `https://solscan.io/tx/${swapSignature}`,
      };

    } catch (err) {
      lastError = err;
      console.error(`💥 [Swap] المحاولة ${attempt} فشلت:`, err.message);
      if (err.noRetry) break;   // حالة غير مؤكدة: لا نكرر التنفيذ
      if (attempt < maxRetries) {
        console.log(`⏳ [Swap] انتظار 3 ثواني قبل المحاولة التالية...`);
        await new Promise(r => setTimeout(r, 3000));
      }
    }
  }

  return { success: false, error: lastError?.message || svcText('all_attempts_failed') };
}

// ─── checkBalance ─────────────────────────────────────────────────────────────
export async function checkBalance(tokenSymbol, amount, publicKey) {
  try {
    const pubKeyStr = publicKey || await SecureStore.getItemAsync('wallet_public_key');
    if (!pubKeyStr) return { hasBalance: false, balance: 0, required: amount };

    if (!TOKEN_MINTS[tokenSymbol]) {
      console.warn(`[checkBalance] عملة غير مدعومة: ${tokenSymbol}`);
      return { hasBalance: false, balance: 0, required: amount };
    }

    const solBalance = await getSolBalance(true, pubKeyStr);

    if (tokenSymbol === 'SOL') {
      const required = amount + SERVICE_FEE_SOL + 0.001;
      return { hasBalance: solBalance >= required, balance: solBalance, required };
    }

    const tokenBalance   = await getTokenBalance(TOKEN_MINTS[tokenSymbol], true, pubKeyStr);
    const hasEnoughToken = tokenBalance >= amount;
    const hasEnoughSol   = solBalance >= SERVICE_FEE_SOL + 0.001;

    return {
      hasBalance: hasEnoughToken && hasEnoughSol,
      balance:    tokenBalance,
      required:   amount,
    };
  } catch (err) {
    console.error('❌ [checkBalance]:', err.message);
    return { hasBalance: false, balance: 0, required: amount };
  }
}

// ─── getSwapRate ──────────────────────────────────────────────────────────────
export async function getSwapRate(inputSymbol, outputSymbol, amount) {
  if (!TOKEN_MINTS[inputSymbol] || !TOKEN_MINTS[outputSymbol]) {
    throw svcError('unsupported_token');
  }

  try {
    const inputDecimals        = await decimalsFor(inputSymbol);
    const outputDecimals       = await decimalsFor(outputSymbol);
    const amountInSmallestUnit = toBaseUnits(amount, inputDecimals).toString();
    const slippage             = (inputSymbol === 'MECO' || outputSymbol === 'MECO') ? 300 : 100;

    const quote = await getSwapQuote(
      TOKEN_MINTS[inputSymbol],
      TOKEN_MINTS[outputSymbol],
      amountInSmallestUnit,
      slippage,
    );

    const outputAmount    = parseInt(quote.outAmount) / Math.pow(10, outputDecimals);
    const inputAmountReal = parseInt(quote.inAmount)  / Math.pow(10, inputDecimals);
    const rate            = outputAmount / inputAmountReal;
    // Jupiter يعيد priceImpactPct كنسبة عشرية (0.01 = 1%) — نحوّلها إلى نسبة مئوية
    const priceImpact     = parseFloat(quote.priceImpactPct || 0) * 100;

    return {
      rate,
      outputAmount,
      priceImpact,
      impactUnknown: !!quote._impactUnknown,
      marketInfos: quote.routePlan?.map(r => ({
        percent: r.portionBps ? r.portionBps / 100 : 100,
        label:   r.swapInfo?.label || 'Direct',
      })),
    };
  } catch (err) {
    console.error('[getSwapRate]:', err.message);
    throw err;
  }
}
