// SendScreen.js
import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { resolveTokenImage } from '../services/jupiterMarketService';
import {
  View, Text, TextInput, TouchableOpacity,
  StyleSheet, Alert, Modal, FlatList, Image,
  Dimensions, Animated, ScrollView,
  KeyboardAvoidingView, Platform, ActivityIndicator
} from 'react-native';
import { useAppStore } from '../store';
import { useTranslation } from 'react-i18next';
import { useRoute, useNavigation, useFocusEffect } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  getSolBalance, getTokenBalance, getTokenAccounts, validateSolanaAddress,
  getCurrentNetworkFee, getLatestBlockhash, clearBalanceCache, heliusRpcRequest
} from '../services/heliusService';
import heliusService from '../services/heliusService'; 
import { Ionicons } from '@expo/vector-icons';
import * as web3 from '@solana/web3.js';
import bs58 from 'bs58';
import * as splToken from '@solana/spl-token';
import * as Clipboard from 'expo-clipboard';
import { requireAuth } from '../services/appLock';
import { CORE_TOKENS, getSolPriceUsd } from '../services/jupiterMarketService';
import { addNotification, NOTIF_TYPES } from '../services/notificationsService';
import { toBaseUnits, friendlySendError } from '../services/pureHelpers';

const FEE_COLLECTOR_ADDRESS = 'BkaJsFAJKPQZgreBFLrY2pPUi44fTJzXhmeBc8LeuF5W';
const SERVICE_FEE_SOL       = 0.0005;
// المعاملة تُرسَل بلا رسوم أولوية، فرسم الشبكة الفعلي ثابت: 5000 lamports لتوقيع واحد
const BASE_FEE_LAMPORTS     = 5000;
const SERVICE_FEE_LAMPORTS  = Math.round(SERVICE_FEE_SOL * 1e9);
// الحد الأدنى الذي تقبله الشبكة لبقاء حساب SOL مفعّلاً (حساب بلا بيانات): إما صفر تماماً أو هذا المبلغ فأكثر
const RENT_EXEMPT_MIN_LAMPORTS = 890880;
// إيجار حساب عملة (165 بايت) يدفعه المرسل إن لم يكن للمستلم حساب لهذه العملة
const TOKEN_ACCOUNT_RENT_LAMPORTS = 2039280;
const toLamports = (sol) => Math.round((Number(sol) || 0) * 1e9);
// أقصى مبلغ SOL يمكن إرساله فيصبح الرصيد صفراً بعد الرسوم (مقرّب للأسفل، 9 خانات)
const maxSendableSolString = (balanceSol) => {
  const lam = toLamports(balanceSol) - BASE_FEE_LAMPORTS - SERVICE_FEE_LAMPORTS;
  return lam > 0 ? (lam / 1e9).toFixed(9) : '0';
};

const AB_CATEGORIES = [
  { id: 'family',    icon: 'people-outline',    color: '#EF4444' },
  { id: 'work',      icon: 'briefcase-outline', color: '#3B82F6' },
  { id: 'friends',   icon: 'heart-outline',     color: '#EC4899' },
  { id: 'platforms', icon: 'business-outline',  color: '#10B981' },
  { id: 'other',     icon: 'star-outline',      color: '#F59E0B' },
];

function getKeypairFromStore(storePrivateKey) {
  try {
    if (!storePrivateKey) throw new Error('No private key in store');
    const secretKey = storePrivateKey.startsWith('[')
      ? new Uint8Array(JSON.parse(storePrivateKey))
      : bs58.decode(storePrivateKey);
    return web3.Keypair.fromSecretKey(secretKey);
  } catch (error) {
    console.error('Keypair Error:', error);
    throw error;
  }
}

export default function SendScreen() {
  const { t }        = useTranslation();
  const route        = useRoute();
  const navigation   = useNavigation();
  const theme        = useAppStore(state => state.theme);
  const primaryColor = useAppStore(state => state.primaryColor || '#6C63FF');
  const isDark       = theme === 'dark';
  const isMounted    = useRef(true);
  const insets       = useSafeAreaInsets();

  const addressBook        = useAppStore(state => state.addressBook);
  const loadAddressBook    = useAppStore(state => state.loadAddressBook);
  const saveAddress        = useAppStore(state => state.saveAddress);
  const updateAddress      = useAppStore(state => state.updateAddress);
  const deleteAddressById  = useAppStore(state => state.deleteAddressById);

  const activeAccount = useAppStore(state => {
    const accounts    = state.accounts;
    const activeIndex = state.activeAccountIndex;
    return accounts.length > 0 ? accounts[activeIndex] : null;
  });

  const colors = {
    background:      isDark ? '#000000' : '#F4F5F9',
    card:            isDark ? '#141414' : '#FFFFFF',
    text:            isDark ? '#F2F2F2' : '#1C1C24',
    textSecondary:   isDark ? '#8A8A8E' : '#8A8A9E',
    border:          isDark ? '#262626' : '#E8E8F2',
    inputBackground: isDark ? '#1E1E1E' : '#ECECF4',
    error:           '#EF4444',
    success:         '#10B981',
    warning:         '#F59E0B',
    info:            primaryColor,
  };

  const [state, setState] = useState({
    recipient:                route?.params?.preselectedToken ? '' : '',
    amount:                   '',
    currency:                 route?.params?.preselectedToken || 'SOL',
    modalVisible:             false,
    loading:                  false,
    loadingTokens:            false,
    networkFee:               0.000005,
    solPriceUsd:               0,
    recipientExists:          null,
    recipientHasTokenAccount: true,
  });

  const [saveAddressModalVisible, setSaveAddressModalVisible] = useState(false);
  const [saveFormName,            setSaveFormName]            = useState('');
  const [saveFormCategory,        setSaveFormCategory]        = useState('other');
  const [saveFormNote,            setSaveFormNote]            = useState('');
  const [balances, setBalances]   = useState({ sol: 0, tokens: {}, lastUpdated: 0 });
  const [fadeAnim]                = useState(new Animated.Value(0));
  const validationTimeoutRef      = useRef(null);
  const tokenFetchInProgress      = useRef(false);

  const savedItem = useMemo(() => {
    return addressBook.find(item => item.address === state.recipient.trim());
  }, [state.recipient, addressBook]);

  const isRecipientSaved = !!savedItem;

  useFocusEffect(
    useCallback(() => {
      if (activeAccount?.publicKey) {
        loadInitialBalance();
        updateNetworkFee();
        updateSolPrice();
        loadAddressBook();
      }
      return () => {
        if (validationTimeoutRef.current) clearTimeout(validationTimeoutRef.current);
      };
    }, [activeAccount?.publicKey])
  );

  useEffect(() => {
    if (route.params?.scannedAddress) {
      setState(prev => ({ ...prev, recipient: route.params.scannedAddress }));
      navigation.setParams({ scannedAddress: undefined });
    }
    if (route.params?.selectedAddress) {
      setState(prev => ({ ...prev, recipient: route.params.selectedAddress }));
      navigation.setParams({ selectedAddress: undefined });
    }
  }, [route.params?.scannedAddress, route.params?.selectedAddress]);

  const currentToken = useMemo(
    () => CORE_TOKENS.find(tk => tk.symbol === state.currency) || CORE_TOKENS[0],
    [state.currency]
  );
  const totalFees = SERVICE_FEE_SOL + BASE_FEE_LAMPORTS / 1e9;   // رسوم فعلية لا تقديرية
  const currentBalance = useMemo(() => {
    return state.currency === 'SOL' ? (balances.sol || 0) : (balances.tokens[state.currency] || 0);
  }, [state.currency, balances]);

  const updateNetworkFee = useCallback(async () => {
    try {
      if (!isMounted.current) return;
      const fee = await getCurrentNetworkFee();
      setState(prev => ({ ...prev, networkFee: fee || 0.000005 }));
    } catch (_) {}
  }, []);

  const updateSolPrice = useCallback(async () => {
    try {
      const price = await getSolPriceUsd();
      if (isMounted.current) setState(prev => ({ ...prev, solPriceUsd: price || 0 }));
    } catch (_) {}
  }, []);

  const loadInitialBalance = useCallback(async () => {
    if (!activeAccount?.publicKey) return;
    try {
      const solBalance = await getSolBalance(false, activeAccount.publicKey);
      if (isMounted.current) setBalances(prev => ({ ...prev, sol: solBalance, lastUpdated: Date.now() }));
    } catch (_) {}
  }, [activeAccount?.publicKey]);

  const loadAllTokenBalances = useCallback(async () => {
    if (!activeAccount?.publicKey || tokenFetchInProgress.current) return;
    tokenFetchInProgress.current = true;
    setState(prev => ({ ...prev, loadingTokens: true }));
    try {
      const publicKey       = activeAccount.publicKey;
      const newTokenBalances= { ...balances.tokens };

      // SOL والرموز بالتوازي: طلبان للرموز (SPL + Token-2022) بدل طلبين-ثلاثة لكل رمز بالتسلسل
      const solPromise = getSolBalance(false, publicKey);
      const accPromise = getTokenAccounts(publicKey).catch(() => null);

      // يظهر رصيد SOL فور وصوله دون انتظار بقية الرموز
      const solBalance = await solPromise;
      if (isMounted.current) setBalances(prev => ({ ...prev, sol: solBalance }));

      const accounts = await accPromise;
      if (accounts) {
        const byMint = {};
        for (const acc of accounts) byMint[acc.mint] = (byMint[acc.mint] || 0) + (Number(acc.amount) || 0);
        for (const token of CORE_TOKENS.filter(tk => tk.mint && tk.symbol !== 'SOL')) {
          newTokenBalances[token.symbol] = byMint[token.mint] || 0;
        }
      }
      if (isMounted.current) setBalances({ sol: solBalance, tokens: newTokenBalances, lastUpdated: Date.now() });
    } catch (_) {} finally {
      tokenFetchInProgress.current = false;
      setState(prev => ({ ...prev, loadingTokens: false }));
    }
  }, [activeAccount?.publicKey, balances.tokens]);

  const refreshCurrentTokenBalance = useCallback(async (tokenSymbol) => {
    if (!activeAccount?.publicKey) return;
    try {
      if (tokenSymbol === 'SOL') {
        const bal = await getSolBalance(false, activeAccount.publicKey);
        setBalances(prev => ({ ...prev, sol: bal }));
      } else {
        const token = CORE_TOKENS.find(tk => tk.symbol === tokenSymbol);
        if (token?.mint) {
          const bal = await getTokenBalance(token.mint, false, activeAccount.publicKey);
          setBalances(prev => ({ ...prev, tokens: { ...prev.tokens, [tokenSymbol]: bal } }));
        }
      }
    } catch (_) {}
  }, [activeAccount?.publicKey]);

  useEffect(() => {
    if (state.currency) refreshCurrentTokenBalance(state.currency);
  }, [state.currency]);

  const validateRecipient = useCallback(async (address, tokenMint) => {
    if (!address || address.length < 32) {
      setState(prev => ({ ...prev, recipientExists: null, recipientHasTokenAccount: true }));
      return;
    }
    try {
      const validation = await validateSolanaAddress(address);
      let hasTokenAcc  = true;
      if (validation.isValid && tokenMint) {
        try {
          const mintKey  = new web3.PublicKey(tokenMint);
          const ownerKey = new web3.PublicKey(address);
          const ata      = await splToken.getAssociatedTokenAddress(mintKey, ownerKey);
          const info     = await heliusRpcRequest('getAccountInfo', [ata.toBase58()]);
          hasTokenAcc    = (info !== null);
        } catch (_) { hasTokenAcc = false; }
      }
      if (isMounted.current) {
        setState(prev => ({ ...prev, recipientExists: validation.isValid, recipientHasTokenAccount: hasTokenAcc }));
      }
    } catch (_) {
      if (isMounted.current) setState(prev => ({ ...prev, recipientExists: null }));
    }
  }, []);

  useEffect(() => {
    if (validationTimeoutRef.current) clearTimeout(validationTimeoutRef.current);
    if (state.recipient.length >= 32) {
      validationTimeoutRef.current = setTimeout(() => validateRecipient(state.recipient, currentToken.mint), 800);
    }
  }, [state.recipient, currentToken.mint]);

  const handleSend = useCallback(async () => {
    const amountNum = parseFloat(state.amount) || 0;
    const recipient = state.recipient.trim();

    if (!recipient)           return Alert.alert(t('error'), t('sendScreen.warnings.enterRecipient'));
    if (amountNum <= 0)       return Alert.alert(t('error'), t('sendScreen.warnings.enterAmount'));

    if (recipient === activeAccount?.publicKey) {
      return Alert.alert(t('error'), t('sendScreen.alerts.selfTransfer'));
    }

    if (state.recipientExists === false) {
      return Alert.alert(t('error'), t('sendScreen.alerts.invalidAddress'));
    }

    if (state.recipient.length >= 32 && state.recipientExists === null) {
      return Alert.alert(t('error'), t('sendScreen.warnings.verifyAddress'));
    }

    if (amountNum > currentBalance) {
      return Alert.alert(t('error'), t('sendScreen.alerts.insufficientBalance'));
    }

    // مستلم جديد لهذه العملة؟ ينشئ المرسل حسابه بإيجار ≈ 0.00204 SOL (نفس اشتقاق العنوان المستعمل عند الإرسال)
    let ataRentLam = 0;
    if (state.currency !== 'SOL' && currentToken.mint) {
      try {
        const toATA = await splToken.getAssociatedTokenAddress(new web3.PublicKey(currentToken.mint), new web3.PublicKey(recipient));
        const info  = await heliusRpcRequest('getAccountInfo', [toATA.toBase58()]);
        if (!info) ataRentLam = TOKEN_ACCOUNT_RENT_LAMPORTS;
      } catch (_) { /* تعذّر الفحص: نكمل دون إضافة */ }
    }

    // الحساب بوحدة lamports لتفادي أخطاء الفاصلة العشرية
    const balanceLam = toLamports(balances.sol);
    const feeLam     = BASE_FEE_LAMPORTS + SERVICE_FEE_LAMPORTS;
    const sendLam    = state.currency === 'SOL' ? toLamports(state.amount) : 0;
    const requiredLam = sendLam + feeLam + ataRentLam;
    if (balanceLam < requiredLam) {
      return Alert.alert(
        t('error'),
        ataRentLam > 0
          ? t('sendScreen.alerts.ata_needs_sol', {
              rent:    (ataRentLam / 1e9).toFixed(5),
              needed:  (requiredLam / 1e9).toFixed(5),
              balance: (balanceLam / 1e9).toFixed(5),
            })
          : t('sendScreen.alerts.insufficientSolForFees', {
              needed:  (requiredLam / 1e9).toFixed(5),
              balance: (balanceLam / 1e9).toFixed(5),
            })
      );
    }

    // المتبقي من SOL بعد العملية: إما صفر أو لا يقل عن الحد الأدنى للشبكة، وإلا تفشل المعاملة
    const leftoverLam = balanceLam - requiredLam;
    if (leftoverLam > 0 && leftoverLam < RENT_EXEMPT_MIN_LAMPORTS) {
      if (state.currency === 'SOL') {
        return Alert.alert(
          t('sendScreen.alerts.leftover_title'),
          t('sendScreen.alerts.leftover_sol', { min: (RENT_EXEMPT_MIN_LAMPORTS / 1e9).toFixed(5) }),
          [
            { text: t('cancel'), style: 'cancel' },
            { text: t('sendScreen.alerts.send_all'), onPress: () => setState(prev => ({ ...prev, amount: maxSendableSolString(balances.sol) })) },
          ]
        );
      }
      return Alert.alert(
        t('sendScreen.alerts.leftover_title'),
        t('sendScreen.alerts.leftover_token', { min: (RENT_EXEMPT_MIN_LAMPORTS / 1e9).toFixed(5) })
      );
    }

    const willBeZero = state.currency === 'SOL' && leftoverLam === 0;
    const feeUsdText = state.solPriceUsd > 0 ? ` (≈ $${(totalFees * state.solPriceUsd).toFixed(2)})` : '';
    // اسم المستلم من دفتر العناوين إن كان محفوظًا، وإلا يُعرض العنوان كاملًا للتحقق الدقيق
    const savedRecipient = (addressBook || []).find(a => a.address === recipient);
    const recipientShort = savedRecipient
      ? `${savedRecipient.name} (${recipient.slice(0, 6)}...${recipient.slice(-4)})`
      : recipient;
    // حماية من عناوين التزوير: عنوان مختلف يطابق أول وآخر 4 أحرف من عنوان محفوظ
    const lookalike = savedRecipient ? null : (addressBook || []).find(a =>
      a.address && a.address !== recipient &&
      a.address.slice(0, 4) === recipient.slice(0, 4) && a.address.slice(-4) === recipient.slice(-4));

    Alert.alert(
      t('sendScreen.confirm_title', { defaultValue: 'تأكيد عملية الإرسال' }),
      t('sendScreen.confirm_message', {
        amount:      amountNum,
        symbol:      currentToken.symbol,
        recipient:   recipientShort,
        totalFee:    totalFees.toFixed(5),
        feeUsd:      feeUsdText,
        platformFee: SERVICE_FEE_SOL,
        defaultValue: `سيتم إرسال {{amount}} {{symbol}} إلى {{recipient}}\n\nإجمالي الرسوم: {{totalFee}} SOL{{feeUsd}}\n(رسوم شبكة سولانا + رسوم منصة ثابتة قدرها {{platformFee}} SOL)`,
      }) + (willBeZero ? '\n\n' + t('sendScreen.alerts.will_be_zero') : '')
        + (ataRentLam > 0 ? '\n\n' + t('sendScreen.alerts.ata_note', { rent: (ataRentLam / 1e9).toFixed(5) }) : '')
        + (!savedRecipient ? '\n\n' + t('sendScreen.alerts.unsaved_recipient') : '')
        + (lookalike ? '\n\n' + t('sendScreen.alerts.lookalike_recipient', { name: lookalike.name }) : ''),
      [
        { text: t('cancel'), style: 'cancel' },
        {
          text: t('confirm'),
          onPress: async () => {
            if (!(await requireAuth())) return;
            setState(prev => ({ ...prev, loading: true }));
            try {
              await executeTransaction(amountNum, recipient, currentToken);
            } catch (error) {
              if (!error.handled) Alert.alert(t('error'), friendlySendError(error, t));
            } finally {
              if (isMounted.current) setState(prev => ({ ...prev, loading: false }));
            }
          },
        },
      ]
    );
  }, [state, currentBalance, balances.sol, totalFees, currentToken, t, activeAccount, addressBook]);

  const executeTransaction = useCallback(async (amount, recipient, token) => {
    try {
      const privateKeyFromStore = useAppStore.getState().walletPrivateKey;
      if (!privateKeyFromStore) throw new Error('No private key in store');

      const keypair           = getKeypairFromStore(privateKeyFromStore);
      const fromPubkey        = keypair.publicKey;
      const toPubkey          = new web3.PublicKey(recipient);
      const feeCollectorPubkey= new web3.PublicKey(FEE_COLLECTOR_ADDRESS);

      const connection     = await heliusService.getConnection();
      const { blockhash }  = await getLatestBlockhash();

      const transaction    = new web3.Transaction();
      transaction.recentBlockhash = blockhash;
      transaction.feePayer        = fromPubkey;

      const serviceLamports = Number(toBaseUnits(SERVICE_FEE_SOL, 9));

      if (token.symbol === 'SOL') {
        const lamportsToSend = Number(toBaseUnits(amount, 9));
        transaction.add(web3.SystemProgram.transfer({ fromPubkey, toPubkey, lamports: lamportsToSend }));
        transaction.add(web3.SystemProgram.transfer({ fromPubkey, toPubkey: feeCollectorPubkey, lamports: serviceLamports }));
      } else if (token.mint) {
        const mint        = new web3.PublicKey(token.mint);
        const mintInfo    = await splToken.getMint(connection, mint);
        const amountBigInt= toBaseUnits(amount, mintInfo.decimals);
        const fromATA     = await splToken.getAssociatedTokenAddress(mint, fromPubkey);
        const toATA       = await splToken.getAssociatedTokenAddress(mint, toPubkey);
        const toAccountInfo = await heliusRpcRequest('getAccountInfo', [toATA.toBase58()]);
        if (!toAccountInfo) {
          transaction.add(splToken.createAssociatedTokenAccountInstruction(fromPubkey, toATA, toPubkey, mint));
        }
        transaction.add(splToken.createTransferInstruction(fromATA, toATA, fromPubkey, amountBigInt));
        transaction.add(web3.SystemProgram.transfer({ fromPubkey, toPubkey: feeCollectorPubkey, lamports: serviceLamports }));
      }

      const signature = await web3.sendAndConfirmTransaction(connection, transaction, [keypair], { commitment: 'confirmed' });

      await addNotification({
        type:       NOTIF_TYPES.SEND,
        titleKey:   'notif_send_title',
        messageKey: 'notif_send_message',
        params:     { amount: amount, symbol: token.symbol, recipient: `${recipient.slice(0,6)}...${recipient.slice(-4)}` },
        data:       { signature, amount, symbol: token.symbol, recipient },
      });

      try {
        const { incrementAddressUse } = useAppStore.getState();
        if (incrementAddressUse) await incrementAddressUse(recipient);
      } catch (_) {}

      await loadInitialBalance();
      clearBalanceCache();

      Alert.alert(
        t('sendScreen.alerts.success'),
        `${t('sendScreen.alerts.sent')} ${amount} ${token.symbol}`,
        [{ text: t('sendScreen.alerts.done'), onPress: () => {
          if (isMounted.current) setState(prev => ({ ...prev, recipient: '', amount: '' }));
        }}]
      );
   } catch (error) {
  const errorString = error.toString();

  const isSimulationFailed =
    errorString.includes('Simulation failed') ||
    errorString.includes('Transaction simulation failed');
  // خطأ البرنامج رقم 1 بالضبط = رصيد غير كافٍ عند المرسِل (ليس المستلم). والتعبير يمنع مطابقة 0x10 و0x11...
  const isCustomProgram1 = /custom program error:?\s*(0x1|1)(?![0-9a-fA-Fx])/.test(errorString);
  const isRentError =
    errorString.includes('insufficient funds for rent');

  // 1) محفظة المرسِل لا تملك رصيدًا كافيًا لرسوم الإرسال
  if (
    (isSimulationFailed && isCustomProgram1) ||
    /Attempt to debit an account but found no record of a prior credit|insufficient lamports/i.test(errorString)
  ) {
    Alert.alert(
      t('sendScreen.alerts.cannot_send_title'),
      t('sendScreen.alerts.sender_needs_sol')
    );
    error.handled = true;
    return;
  }

  // 1-ب) خطأ الإيجار (رصيد غير كافٍ لإبقاء الحساب مفعّلًا): النص عام يغطي المرسِل والمستلم الجديد
  if (isRentError) {
    Alert.alert(
      t('sendScreen.alerts.cannot_send_title'),
      t('sendScreen.alerts.recipient_needs_sol')
    );
    error.handled = true;
    return;
  }

  // 2) أي خطأ محاكاة آخر غير متوقع
  if (isSimulationFailed) {
    Alert.alert(
      t('sendScreen.alerts.send_failed_title'),
      t('sendScreen.alerts.simulation_failed')
    );
    error.handled = true;
    return;
  }

  throw error;
}
  }, [state.networkFee, loadInitialBalance, t]);

  const handleMaxAmount = useCallback(() => {
    // SOL: كل الرصيد بعد الرسوم (يصبح الرصيد صفراً). العملات الأخرى: كامل رصيدها.
    const maxAmount = state.currency === 'SOL'
      ? maxSendableSolString(currentBalance)
      : (currentBalance > 0 ? currentBalance.toFixed(6) : '0');
    setState(prev => ({ ...prev, amount: maxAmount }));
  }, [currentBalance, state.currency]);

  const handlePercent = useCallback((pct) => {
    if (pct >= 1) { handleMaxAmount(); return; }
    const v = currentBalance * pct;
    setState(prev => ({ ...prev, amount: v > 0 ? v.toFixed(6) : '0' }));
  }, [currentBalance, handleMaxAmount]);

  const handlePasteAddress = useCallback(async () => {
    const text = await Clipboard.getStringAsync();
    if (text) setState(prev => ({ ...prev, recipient: text.trim() }));
  }, []);

  const handleOpenSaveModal = useCallback(() => {
    if (savedItem) {
      setSaveFormName(savedItem.name || '');
      setSaveFormCategory(savedItem.category || 'other');
      setSaveFormNote(savedItem.note || '');
    } else {
      setSaveFormName('');
      setSaveFormCategory('other');
      setSaveFormNote('');
    }
    setSaveAddressModalVisible(true);
  }, [savedItem]);

  const handleSaveAddressConfirm = async () => {
    if (!saveFormName.trim()) {
      Alert.alert(t('error'), t('enter_address_name'));
      return;
    }

    try {
      if (savedItem) {
        await updateAddress(savedItem.id, {
          name:     saveFormName.trim(),
          category: saveFormCategory,
          note:     saveFormNote.trim(),
        });
        Alert.alert(t('success'), t('address_book.updated_success'));
      } else {
        await saveAddress(
          saveFormName.trim(),
          state.recipient.trim(),
          saveFormCategory,
          saveFormNote.trim()
        );
        Alert.alert(t('success'), t('sendScreen.address_saved'));
      }
      await loadAddressBook();
      setSaveAddressModalVisible(false);
    } catch (e) {
      Alert.alert(t('error'), e.message);
    }
  };

  const handleDeleteSavedAddress = () => {
    if (!savedItem) return;
    Alert.alert(
      t('address_book.delete_title'),
      t('address_book.delete_confirm', { name: savedItem.name }),
      [
        { text: t('cancel'), style: 'cancel' },
        {
          text: t('delete'),
          style: 'destructive',
          onPress: async () => {
            await deleteAddressById(savedItem.id);
            await loadAddressBook();
            setSaveAddressModalVisible(false);
          },
        },
      ]
    );
  };

  useEffect(() => {
    isMounted.current = true;
    Animated.timing(fadeAnim, { toValue: 1, duration: 600, useNativeDriver: true }).start();
    return () => { isMounted.current = false; };
  }, []);

  const handleOpenTokenModal = () => {
    setState(prev => ({ ...prev, modalVisible: true }));
    loadAllTokenBalances();
  };

  const handleOpenAddressBook = () => {
    navigation.navigate('AddressBook', { mode: 'select', returnScreen: 'Send' });
  };

  // ✅ بطاقة عملة محسّنة — تعرض فقط عملات المستخدم
  const renderTokenItem = useCallback(({ item }) => {
    const isSelected = state.currency === item.symbol;
    const balance    = item.symbol === 'SOL' ? balances.sol : balances.tokens[item.symbol] || 0;

    return (
      <TouchableOpacity
        style={[
          styles.tokenItem,
          {
            backgroundColor: isSelected ? primaryColor + '14' : 'transparent',
          },
        ]}
        onPress={() => setState(prev => ({ ...prev, currency: item.symbol, modalVisible: false, amount: '' }))}
        activeOpacity={0.7}
      >
        <View style={styles.tokenItemContent}>
          <View style={[styles.tokenIconWrapper, { backgroundColor: colors.background }]}>
            <Image source={{ uri: resolveTokenImage(item) }} style={styles.tokenIcon} />
          </View>
          <View style={styles.tokenDetails}>
            <View style={styles.tokenTopRow}>
              <Text style={[styles.tokenItemName, { color: colors.text }]}>{item.symbol}</Text>
              {isSelected && (
                <Ionicons name="checkmark-circle" size={16} color={primaryColor} />
              )}
            </View>
            <Text style={[styles.tokenName, { color: colors.textSecondary }]} numberOfLines={1}>
              {item.name || item.symbol}
            </Text>
          </View>
          <View style={styles.tokenRight}>
            <Text style={[styles.tokenBalance, { color: colors.text }]}>
              {balance > 0 ? balance.toFixed(balance > 100 ? 2 : 4) : '0'}
            </Text>
          </View>
        </View>
      </TouchableOpacity>
    );
  }, [state.currency, colors, primaryColor, balances]);

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: colors.background }} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
      
      {/* ── شريط الحساب + دفتر العناوين (العنوان الرئيسي في هيدر التنقل) ── */}
      <View style={styles.headerNew}>
        <View style={styles.headerTitleContainer}>
          {activeAccount && (
            <View style={[styles.sendAccountBar, { backgroundColor: colors.card }]}>
              <View style={[styles.sendAccountIcon, { backgroundColor: primaryColor + '12' }]}>
                <Ionicons name="wallet-outline" size={16} color={primaryColor} />
              </View>
              <View style={{ flex: 1, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                <Text style={[styles.sendAccountName, { color: colors.text }]} numberOfLines={1}>{activeAccount.name}</Text>
                <Text style={[styles.sendAccountAddr, { color: colors.textSecondary }]} numberOfLines={1}>
                  {activeAccount.publicKey.slice(0, 4)}...{activeAccount.publicKey.slice(-4)}
                </Text>
              </View>
            </View>
          )}
        </View>

        <TouchableOpacity
          onPress={handleOpenAddressBook}
          style={[styles.addressBookButton, { backgroundColor: primaryColor + '1A' }]}
        >
          <Ionicons name="book-outline" size={16} color={primaryColor} />
          <Text style={[styles.addressBookLabel, { color: primaryColor }]} numberOfLines={1}>
            {t('address_book.title')}
          </Text>
        </TouchableOpacity>
      </View>

      <ScrollView contentContainerStyle={[styles.scrollContent, { paddingBottom: insets.bottom + 80 }]}>
        <Animated.View style={[styles.container, { opacity: fadeAnim }]}>

          {/* ── حقل المبلغ ── */}
          <View style={[styles.inputSection, { marginBottom: 20 }]}>
            <View style={styles.amountHeaderCenter}>
              <Text style={[styles.inputLabel, { color: colors.text, marginBottom: 4 }]}>{t('sendScreen.inputs.amount')}</Text>
              <Text style={[styles.balanceHintCenter, { color: colors.textSecondary }]}>
                {t('sendScreen.balance.short')}: {currentBalance.toFixed(6)} {state.currency}
              </Text>
            </View>

            <View style={[styles.inputContainerNew, { backgroundColor: colors.card, height: 64 }]}>
              <TextInput
                style={[styles.inputNew, { color: colors.text, fontSize: 24, fontWeight: '800', paddingVertical: 0 }]}
                placeholder="0.00"
                placeholderTextColor={colors.textSecondary}
                keyboardType="numeric"
                value={state.amount}
                onChangeText={text => setState(prev => ({ ...prev, amount: text.replace(/,/g, '.') }))}
                autoCorrect={false}
              />

              <TouchableOpacity style={[styles.tokenSelectorPill, { backgroundColor: colors.background }]} onPress={handleOpenTokenModal}>
                <Image source={{ uri: resolveTokenImage(currentToken) }} style={styles.selectedTokenIcon} />
                <Text style={[styles.tokenSymbolText, { color: colors.text }]}>{state.currency}</Text>
                <Ionicons name="chevron-down" size={13} color={colors.textSecondary} />
              </TouchableOpacity>
            </View>

            <View style={styles.quickRow}>
              {[0.25, 0.5, 0.75, 1].map(pct => (
                <TouchableOpacity
                  key={pct}
                  style={[styles.quickBtn, { backgroundColor: colors.card, borderColor: colors.border }]}
                  onPress={() => handlePercent(pct)}
                >
                  <Text style={[styles.quickBtnTxt, { color: colors.text }]}>{Math.round(pct * 100)}%</Text>
                </TouchableOpacity>
              ))}
            </View>
          </View>

          {/* ── حقل المستلم ── */}
          <View style={styles.inputSection}>
            <Text style={[styles.inputLabel, { color: colors.text }]}>{t('sendScreen.inputs.recipient')}</Text>
            <View style={[styles.inputContainerNew, { backgroundColor: colors.card }, state.recipientExists === false && { borderWidth: 1, borderColor: colors.error }]}>
              <TextInput
                style={[styles.inputNew, { color: colors.text, fontSize: 14, paddingVertical: 0 }]}
                placeholder={t('sendScreen.inputs.recipientPlaceholder')}
                placeholderTextColor={colors.textSecondary}
                value={state.recipient}
                onChangeText={text => setState(prev => ({ ...prev, recipient: text }))}
                autoCapitalize="none"
                autoCorrect={false}
              />
              <View style={styles.inputActions}>
                <TouchableOpacity onPress={handlePasteAddress} style={styles.iconBtn}>
                  <Ionicons name="clipboard-outline" size={18} color={primaryColor} />
                </TouchableOpacity>
                <TouchableOpacity onPress={() => navigation.navigate('QRScanner', { returnTo: 'Send' })} style={styles.iconBtn}>
                  <Ionicons name="qr-code-outline" size={18} color={primaryColor} />
                </TouchableOpacity>
                {state.recipient.length > 0 && (
                  <TouchableOpacity onPress={() => setState(prev => ({ ...prev, recipient: '' }))} style={styles.iconBtn}>
                    <Ionicons name="close-circle" size={16} color={colors.textSecondary} />
                  </TouchableOpacity>
                )}
              </View>
            </View>

            {state.recipient.length >= 32 && (
              <View style={styles.quickActions}>
                <TouchableOpacity
                  style={[
                    styles.quickActionBtn,
                    {
                      backgroundColor: isRecipientSaved ? 'rgba(16,185,129,0.08)' : 'rgba(245,158,11,0.08)',
                    },
                  ]}
                  onPress={handleOpenSaveModal}
                >
                  <Ionicons
                    name={isRecipientSaved ? 'bookmark' : 'bookmark-outline'}
                    size={14}
                    color={isRecipientSaved ? colors.success : colors.warning}
                  />
                  <Text style={[styles.quickActionText, { color: isRecipientSaved ? colors.success : colors.warning }]}>
                    {isRecipientSaved
                      ? t('sendScreen.edit_saved', 'تعديل المحفوظ')
                      : t('sendScreen.save_to_address_book', 'حفظ في دفتر العناوين')}
                  </Text>
                </TouchableOpacity>
              </View>
            )}
          </View>

          {/* ── زر الإرسال ── */}
          <TouchableOpacity
            style={[styles.sendButtonNew, { backgroundColor: primaryColor, opacity: state.loading ? 0.7 : 1 }]}
            onPress={handleSend}
            disabled={state.loading}
          >
            {state.loading
              ? <ActivityIndicator color="#FFF" />
              : <>
                  <Ionicons name="paper-plane" size={18} color="#FFF" />
                  <Text style={styles.sendButtonText}>{t('sendScreen.buttons.send')}</Text>
                </>
            }
          </TouchableOpacity>
        </Animated.View>
      </ScrollView>

      {/* ═══ Modal: اختيار العملة ═══ */}
      <Modal
        visible={state.modalVisible}
        transparent
        animationType="slide"
        onRequestClose={() => setState(prev => ({ ...prev, modalVisible: false }))}
      >
        <View style={styles.modalOverlay}>
          <View style={[styles.tokenSheet, { backgroundColor: colors.card, paddingBottom: Math.max(insets.bottom, 12) + 12 }]}>
            <View style={[styles.modalHandle, { backgroundColor: colors.border }]} />

            <View style={styles.modalHeader}>
              <Text style={[styles.modalTitle, { color: colors.text }]}>
                {t('sendScreen.modals.chooseCurrency')}
              </Text>
              <TouchableOpacity
                onPress={() => setState(prev => ({ ...prev, modalVisible: false }))}
                style={[styles.closeBtn, { backgroundColor: colors.background }]}
              >
                <Ionicons name="close" size={18} color={colors.text} />
              </TouchableOpacity>
            </View>

            {state.loadingTokens ? (
              <View style={styles.tokensLoading}>
                <ActivityIndicator size="large" color={primaryColor} />
                <Text style={[styles.tokensLoadingTxt, { color: colors.textSecondary }]}>
                  {t('sendScreen.modals.loadingBalances')}
                </Text>
              </View>
            ) : (
              <FlatList
                data={CORE_TOKENS.filter(tk => tk.symbol === 'SOL' || tk.symbol === 'MECO' || (balances.tokens[tk.symbol] || 0) > 0)}
                keyExtractor={item => item.symbol}
                renderItem={renderTokenItem}
                contentContainerStyle={styles.tokenList}
                showsVerticalScrollIndicator={false}
                ItemSeparatorComponent={() => <View style={{ height: 8 }} />}
              />
            )}
          </View>
        </View>
      </Modal>

      {/* ═══ Modal: حفظ/تعديل العنوان ═══ */}
      <Modal visible={saveAddressModalVisible} transparent animationType="slide" onRequestClose={() => setSaveAddressModalVisible(false)}>
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={styles.modalOverlay}>
          <View style={[styles.saveSheet, { backgroundColor: colors.card, paddingBottom: Math.max(insets.bottom, 12) + 12 }]}>
            <View style={[styles.modalHandle, { backgroundColor: colors.border }]} />

            <View style={styles.modalHeader}>
              <View style={styles.modalHeaderLeft}>
                <Ionicons
                  name={savedItem ? 'create-outline' : 'bookmark'}
                  size={20}
                  color={savedItem ? primaryColor : colors.warning}
                />
                <Text style={[styles.modalTitle, { color: colors.text }]}>
                  {savedItem
                    ? t('address_book.edit_title', 'تعديل العنوان')
                    : t('save_address', 'حفظ العنوان')}
                </Text>
              </View>
              <TouchableOpacity onPress={() => setSaveAddressModalVisible(false)} style={[styles.closeBtn, { backgroundColor: colors.background }]}>
                <Ionicons name="close" size={18} color={colors.text} />
              </TouchableOpacity>
            </View>

            <ScrollView showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">

              <View style={[styles.addressPreview, { backgroundColor: colors.background }]}>
                <Text style={[styles.addressPreviewText, { color: colors.textSecondary }]}>
                  {state.recipient.slice(0, 14)}...{state.recipient.slice(-8)}
                </Text>
              </View>

              <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
                {t('address_book.fields.name', 'الاسم')}
              </Text>
              <View style={[styles.inputRow, { backgroundColor: colors.background }]}>
                <Ionicons name="person-outline" size={16} color={colors.textSecondary} />
                <TextInput
                  style={[styles.inputTxt, { color: colors.text }]}
                  placeholder={t('address_book.fields.name_placeholder', 'مثل: أحمد، منصة Orca...')}
                  placeholderTextColor={colors.textSecondary}
                  value={saveFormName}
                  onChangeText={setSaveFormName}
                  autoFocus
                  autoCorrect={false}
                />
              </View>

              <Text style={[styles.fieldLabel, { color: colors.textSecondary, marginTop: 14 }]}>
                {t('address_book.fields.category', 'التصنيف')}
              </Text>
              <View style={styles.catGrid}>
                {AB_CATEGORIES.map(cat => {
                  const isActive = saveFormCategory === cat.id;
                  return (
                    <TouchableOpacity
                      key={cat.id}
                      style={[
                        styles.catOption,
                        {
                          backgroundColor: isActive ? cat.color + '26' : colors.background,
                        },
                      ]}
                      onPress={() => setSaveFormCategory(cat.id)}
                    >
                      <Ionicons name={cat.icon} size={14} color={isActive ? cat.color : colors.textSecondary} />
                      <Text style={[styles.catOptionTxt, { color: isActive ? cat.color : colors.text }]}>
                        {t(`address_book.categories.${cat.id}`)}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>

              <Text style={[styles.fieldLabel, { color: colors.textSecondary, marginTop: 14 }]}>
                {t('address_book.fields.note', 'ملاحظة (اختياري)')}
              </Text>
              <View style={[styles.inputRow, { backgroundColor: colors.background, height: 46 }]}>
                <Ionicons name="create-outline" size={16} color={colors.textSecondary} />
                <TextInput
                  style={[styles.inputTxt, { color: colors.text }]}
                  placeholder={t('address_book.fields.note_placeholder', 'ملاحظة قصيرة...')}
                  placeholderTextColor={colors.textSecondary}
                  value={saveFormNote}
                  onChangeText={setSaveFormNote}
                  autoCorrect={false}
                  maxLength={60}
                />
              </View>

              <View style={styles.sheetBtns}>
                <TouchableOpacity
                  style={[styles.sheetBtn, { backgroundColor: colors.background }]}
                  onPress={() => setSaveAddressModalVisible(false)}
                >
                  <Text style={[styles.sheetBtnTxt, { color: colors.text }]}>{t('cancel')}</Text>
                </TouchableOpacity>

                <TouchableOpacity
                  style={[styles.sheetBtnPrimary, { backgroundColor: primaryColor }]}
                  onPress={handleSaveAddressConfirm}
                >
                  <Ionicons name={savedItem ? 'checkmark' : 'bookmark'} size={16} color="#FFF" />
                  <Text style={styles.sheetBtnPrimaryTxt}>
                    {savedItem ? t('save', 'حفظ') : t('address_book.add_btn', 'إضافة')}
                  </Text>
                </TouchableOpacity>
              </View>

              {savedItem && (
                <TouchableOpacity
                  style={[styles.deleteBtn, { backgroundColor: colors.error + '14' }]}
                  onPress={handleDeleteSavedAddress}
                >
                  <Ionicons name="trash-outline" size={14} color={colors.error} />
                  <Text style={[styles.deleteBtnTxt, { color: colors.error }]}>
                    {t('address_book.delete_btn', 'حذف هذا العنوان')}
                  </Text>
                </TouchableOpacity>
              )}

            </ScrollView>
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  scrollContent:       { flexGrow: 1 },
  container:           { flex: 1, padding: 20 },
  headerNew:           { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingTop: 10, paddingBottom: 2, paddingHorizontal: 20, gap: 10 },

  headerTitleContainer:{ flex: 1 },
  sendAccountBar:      { flexDirection: 'row', alignItems: 'center', borderRadius: 14, padding: 10, gap: 10 },
  sendAccountIcon:     { width: 32, height: 32, borderRadius: 10, justifyContent: 'center', alignItems: 'center' },
  sendAccountName:     { fontSize: 14, fontWeight: '700', flexShrink: 1 },
  sendAccountAddr:     { fontSize: 12, fontWeight: '500' },
  headerSubText:       { fontSize: 12 },

  addressBookButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    height: 40,
    borderRadius: 12,
    flexShrink: 0,
    maxWidth: 130,
  },
  addressBookLabel: {
    fontSize: 11,
    fontWeight: '700',
    flexShrink: 1,
  },

  inputSection:        { marginBottom: 16 },
  inputLabel:          { fontSize: 14, fontWeight: '700', marginBottom: 10 },
  inputContainerNew:   { flexDirection: 'row', alignItems: 'center', borderRadius: 14, paddingLeft: 12, paddingRight: 8, height: 48 },
  inputNew:            { fontSize: 15, flex: 1, height: '100%' },
  inputActions:        { flexDirection: 'row', alignItems: 'center', gap: 4 },
  iconBtn:             { width: 32, height: 32, borderRadius: 8, justifyContent: 'center', alignItems: 'center' },
  amountHeaderCenter:  { alignItems: 'center', marginBottom: 12 },
  balanceHintCenter:   { fontSize: 12, fontWeight: '600' },
  quickRow:            { flexDirection: 'row', gap: 8, marginTop: 14 },
  quickBtn:            { flex: 1, paddingVertical: 10, borderRadius: 12, borderWidth: 1, alignItems: 'center' },
  quickBtnTxt:         { fontSize: 12, fontWeight: '700' },
  amountHeader:        { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 },
  maxButton:           { fontSize: 12, fontWeight: '700' },

  quickActions:        { flexDirection: 'row', marginTop: 10, gap: 8 },
  quickActionBtn:      { flexDirection: 'row', alignItems: 'center', paddingVertical: 9, paddingHorizontal: 14, borderRadius: 10, gap: 6 },
  quickActionText:     { fontSize: 12, fontWeight: '700' },

  sendButtonNew:       { flexDirection: 'row', justifyContent: 'center', alignItems: 'center', padding: 16, borderRadius: 18, gap: 10, marginTop: 10 },
  sendButtonText:      { color: '#FFF', fontSize: 16, fontWeight: '700' },

  modalOverlay:        { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'flex-end' },
  saveSheet:           { borderTopLeftRadius: 26, borderTopRightRadius: 26, padding: 20, paddingTop: 12, paddingBottom: Platform.OS === 'ios' ? 34 : 20, maxHeight: '90%' },
  modalHandle:         { width: 36, height: 4, borderRadius: 2, alignSelf: 'center', marginBottom: 16 },
  modalHeader:         { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 },
  modalHeaderLeft:     { flexDirection: 'row', alignItems: 'center', gap: 8 },
  closeBtn:            { width: 36, height: 36, borderRadius: 10, justifyContent: 'center', alignItems: 'center' },
  modalTitle:          { fontSize: 17, fontWeight: '800' },

  addressPreview:      { width: '100%', padding: 10, borderRadius: 10, marginBottom: 14 },
  addressPreviewText:  { fontSize: 11, textAlign: 'center', fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace' },

  fieldLabel:          { fontSize: 12, fontWeight: '700', marginBottom: 8 },
  inputRow:            { flexDirection: 'row', alignItems: 'center', borderRadius: 12, paddingHorizontal: 12, height: 52, gap: 8 },
  inputTxt:            { flex: 1, fontSize: 14, paddingVertical: 0 },

  catGrid:             { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  catOption:           { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, paddingVertical: 9, borderRadius: 12, gap: 6 },
  catOptionTxt:        { fontSize: 12, fontWeight: '700' },

  sheetBtns:           { flexDirection: 'row', gap: 10, marginTop: 20 },
  sheetBtn:            { flex: 1, padding: 14, borderRadius: 12, alignItems: 'center' },
  sheetBtnTxt:         { fontSize: 14, fontWeight: '700' },
  sheetBtnPrimary:     { flex: 1.5, flexDirection: 'row', justifyContent: 'center', alignItems: 'center', padding: 14, borderRadius: 12, gap: 6 },
  sheetBtnPrimaryTxt:  { color: '#FFF', fontSize: 14, fontWeight: '800' },

  deleteBtn:           { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', paddingVertical: 12, borderRadius: 12, marginTop: 12, gap: 6 },
  deleteBtnTxt:        { fontSize: 13, fontWeight: '700' },

  // ═══ Token Modal Styles ═══
  tokenSheet: {
    borderTopLeftRadius: 26,
    borderTopRightRadius: 26,
    padding: 20,
    paddingTop: 12,
    paddingBottom: Platform.OS === 'ios' ? 34 : 20,
    maxHeight: '80%',
    minHeight: 300,
  },
  tokensLoading: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 40,
    gap: 10,
  },
  tokensLoadingTxt: {
    fontSize: 12,
    fontWeight: '600',
  },
  tokenList: {
    paddingBottom: 12,
  },
  tokenItem: {
    borderRadius: 14,
    padding: 12,
  },
  tokenItemContent: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  tokenIconWrapper: {
    width: 42,
    height: 42,
    borderRadius: 21,
    justifyContent: 'center',
    alignItems: 'center',
  },
  tokenIcon: {
    width: 32,
    height: 32,
    borderRadius: 16,
  },
  tokenDetails: {
    flex: 1,
    paddingHorizontal: 12,
  },
  tokenTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginBottom: 2,
  },
  tokenItemName: {
    fontSize: 15,
    fontWeight: '800',
  },
  tokenName: {
    fontSize: 11,
  },
  tokenRight: {
    alignItems: 'flex-end',
  },
  tokenBalance: {
    fontSize: 14,
    fontWeight: '700',
  },

  tokenSelectorPill:   { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 10, paddingVertical: 5, borderRadius: 12, gap: 6 },
  selectedTokenIcon:   { width: 24, height: 24, borderRadius: 12 },
  tokenSymbolText:     { fontSize: 13, fontWeight: '700' },
  balanceHintText:     { fontSize: 11, marginTop: 6, fontWeight: '600', paddingLeft: 4 },
});
