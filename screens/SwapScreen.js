// screens/SwapScreen.js
import React, { useState, useEffect, useCallback, useRef } from 'react';
import { resolveTokenImage } from '../services/jupiterMarketService';
import {
  View, Text, StyleSheet, TouchableOpacity, TextInput,
  SafeAreaView, ScrollView, Alert, ActivityIndicator,
  Modal, FlatList, Image, Linking, Animated, Dimensions, Platform, Keyboard
} from 'react-native';
import { useNavigation, useFocusEffect, useRoute } from '@react-navigation/native';
import { useTranslation } from 'react-i18next';
import { useAppStore } from '../store';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as Clipboard from 'expo-clipboard';
import { requireAuth } from '../services/appLock';
import * as SwapAPI from '../services/swapService';
import NetInfo from '@react-native-community/netinfo';
import { CORE_TOKENS, getSolPriceUsd, ensureTokenImages } from '../services/jupiterMarketService';
import { GUARDED_SYMBOLS } from '../services/guardedTokens';
import TokenSafetyCard from '../components/TokenSafetyCard';
import { getSolBalance, getTokenAccounts } from '../services/heliusService';
import { addNotification, NOTIF_TYPES } from '../services/notificationsService';

const { height, width } = Dimensions.get('window');

// يتوافق مع شرط swapService.checkBalance (رسوم المنصة 0.0005 + هامش الشبكة 0.001) ليعمل زر «الحد الأقصى» دون فشل
const SOL_FEE_RESERVE  = 0.0015;
const PLATFORM_FEE_SOL = 0.0005;

const ERROR_TYPE = {
  NETWORK: 'network',
  ROUTE:   'route',
  GENERAL: 'general',
  NONE:    null,
};

const TokenImg = ({ uri, style, symbol }) => {
  const [failed, setFailed] = useState(false);
  useEffect(() => { setFailed(false); }, [uri]);
  if (!uri || failed) {
    const sz = (StyleSheet.flatten(style) || {}).width || 32;
    return (
      <View style={[style, { backgroundColor: 'rgba(128,128,128,0.2)', alignItems: 'center', justifyContent: 'center' }]}>
        <Text style={{ fontSize: sz * 0.42, fontWeight: '800', color: '#8A8A8E' }}>{(symbol || '?').charAt(0)}</Text>
      </View>
    );
  }
  return <Image source={{ uri }} style={style} onError={() => setFailed(true)} />;
};

export default function SwapScreen() {
  const navigation   = useNavigation();
  const route        = useRoute();
  const { t }        = useTranslation();
  const theme        = useAppStore(state => state.theme);
  const primaryColor = useAppStore(state => state.primaryColor || '#6C63FF');
  const isDark       = theme === 'dark';
  const insets       = useSafeAreaInsets();

  const fadeAnim       = useRef(new Animated.Value(0)).current;
  const slideAnim      = useRef(new Animated.Value(20)).current;
  const swapRotateAnim = useRef(new Animated.Value(0)).current;

  const activeAccount = useAppStore(state => {
    const accounts    = state.accounts;
    const activeIndex = state.activeAccountIndex;
    return accounts.length > 0 ? accounts[activeIndex] : null;
  });

  const initialSymbol    = route.params?.fromToken || 'SOL';
  const targetSymbol     = route.params?.toToken;   // شراء عملة معيّنة (مثل cbBTC) من شاشة تفاصيل الأصل
  const initialFromToken = targetSymbol
    ? (CORE_TOKENS.find(tk => tk.symbol === 'SOL') || CORE_TOKENS[0])
    : (CORE_TOKENS.find(tk => tk.symbol === initialSymbol) || CORE_TOKENS[0]);
  const initialToToken   = (targetSymbol && CORE_TOKENS.find(tk => tk.symbol === targetSymbol))
    || CORE_TOKENS.find(tk => tk.symbol === 'USDC')        || CORE_TOKENS[3];

  const [fromToken,        setFromToken]        = useState(initialFromToken);
  const [toToken,          setToToken]          = useState(initialToToken);
  const [fromAmount,       setFromAmount]       = useState('');
  const [toAmount,         setToAmount]         = useState('');
  const [rate,             setRate]             = useState(null);
  const [priceImpact,      setPriceImpact]      = useState(0);
  const [impactUnknown,    setImpactUnknown]    = useState(false);
  const [riskAccepted,     setRiskAccepted]     = useState(false);
  const [loading,          setLoading]          = useState(false);
  const [quoteLoading,     setQuoteLoading]     = useState(false);
  const [balances,         setBalances]         = useState({});
  const [balancesCached,   setBalancesCached]   = useState(false);
  const [, bumpImages] = useState(0);
  useEffect(() => {
    let alive = true;
    ensureTokenImages().then(() => { if (alive) bumpImages(n => n + 1); });
    return () => { alive = false; };
  }, []);
  const [fromModalVisible, setFromModalVisible] = useState(false);
  const [toModalVisible,   setToModalVisible]   = useState(false);
  const [errorMsg,         setErrorMsg]         = useState('');
  const [errorType,        setErrorType]        = useState(ERROR_TYPE.NONE);
  const [isOffline,        setIsOffline]        = useState(false);
  const [solPriceUsd,      setSolPriceUsd]      = useState(0);

  const colors = {
    background:    isDark ? '#000000' : '#F4F5F9',
    card:          isDark ? '#141414' : '#FFFFFF',
    card2:         isDark ? '#1E1E1E' : '#ECECF4',
    text:          isDark ? '#F2F2F2' : '#1C1C24',
    textSecondary: isDark ? '#8A8A8E' : '#8A8A9E',
    border:        isDark ? '#262626' : '#E8E8F2',
    success:       '#10B981',
    error:         '#EF4444',
    warning:       '#F59E0B',
  };

  useEffect(() => {
    Animated.parallel([
      Animated.timing(fadeAnim,  { toValue: 1, duration: 600, useNativeDriver: true }),
      Animated.spring(slideAnim, { toValue: 0, friction: 8,   useNativeDriver: true }),
    ]).start();
  }, []);

  useEffect(() => {
    const unsub = NetInfo.addEventListener(state => setIsOffline(!state.isConnected));
    return () => unsub();
  }, []);

  useEffect(() => {
    getSolPriceUsd().then(p => setSolPriceUsd(p || 0)).catch(() => {});
  }, []);

  useFocusEffect(
    useCallback(() => {
      if (activeAccount?.publicKey && !balancesCached) {
        loadBalances();
      }
    }, [activeAccount?.publicKey, balancesCached])
  );

  const loadBalances = async () => {
    if (!activeAccount?.publicKey) return;
    try {
      const pubKey = activeAccount.publicKey;

      // SOL والرموز بالتوازي: طلبان للرموز (SPL + Token-2022) بدل طلبين-ثلاثة لكل رمز بالتسلسل
      const solPromise = getSolBalance(true, pubKey).catch(() => 0);
      const accPromise = getTokenAccounts(pubKey).catch(() => []);

      // يظهر رصيد SOL فور وصوله دون انتظار بقية الرموز
      const solBal = (await solPromise) || 0;
      setBalances(prev => ({ ...prev, SOL: solBal }));

      const accounts = await accPromise;
      const byMint = {};
      for (const acc of accounts) {
        byMint[acc.mint] = (byMint[acc.mint] || 0) + (Number(acc.amount) || 0);
      }

      const newBalances = { SOL: solBal };
      for (const token of CORE_TOKENS) {
        if (!token.swapAvailable || token.symbol === 'SOL') continue;
        newBalances[token.symbol] = byMint[token.mint] || 0;
      }

      setBalances(newBalances);
      setBalancesCached(true);
    } catch (err) {
      console.error('Error loading balances:', err);
    }
  };

  const fetchSwapRate = async () => {
    if (!fromAmount || parseFloat(fromAmount) <= 0) {
      setToAmount('');
      setRate(null);
      setErrorMsg('');
      setErrorType(ERROR_TYPE.NONE);
      return;
    }

    const netState = await NetInfo.fetch();
    if (!netState.isConnected) {
      setErrorMsg(t('network_error'));
      setErrorType(ERROR_TYPE.NETWORK);
      setToAmount('');
      setRate(null);
      return;
    }

    setQuoteLoading(true);
    setErrorMsg('');
    setErrorType(ERROR_TYPE.NONE);

    try {
      const result = await SwapAPI.getSwapRate(
        fromToken.symbol,
        toToken.symbol,
        parseFloat(fromAmount),
      );
      setToAmount(result.outputAmount.toFixed(6));
      setRate(result.rate);
      setPriceImpact(result.priceImpact);
      setImpactUnknown(!!result.impactUnknown);
      setRiskAccepted(false);
    } catch (err) {
      const msg = err.message || '';
      if (msg.includes('Network') || msg.includes('Timeout') || msg.includes('fetch')) {
        setErrorMsg(t('network_error'));
        setErrorType(ERROR_TYPE.NETWORK);
      } else if (msg.includes('مسار') || msg.includes('Route') || msg.includes('route') || err.code === 'SVC_no_route') {
        setErrorMsg(t('swap_no_route'));
        setErrorType(ERROR_TYPE.ROUTE);
      } else {
        setErrorMsg(t('swap_error'));
        setErrorType(ERROR_TYPE.GENERAL);
      }
      setToAmount('');
      setRate(null);
    } finally {
      setQuoteLoading(false);
    }
  };

  useEffect(() => {
    const timer = setTimeout(fetchSwapRate, 600);
    return () => clearTimeout(timer);
  }, [fromAmount, fromToken, toToken]);

  // حارس التأثير السعري للعملات المغلّفة: تحذير فوق 2%، وإيقاف التنفيذ فوق 5%
  const isWrappedSwap  = GUARDED_SYMBOLS.includes(fromToken.symbol) || GUARDED_SYMBOLS.includes(toToken.symbol);
  const isMecoSwap     = !isWrappedSwap && (fromToken.symbol === 'MECO' || toToken.symbol === 'MECO');
  const impactWarn     = (isWrappedSwap || isMecoSwap) && priceImpact > 2 && priceImpact <= 5 && !impactUnknown;
  const impactBlocked  = isWrappedSwap && priceImpact > 5;
  // MECO: لا منع — تأكيد صريح عند تأثير > 5% أو تعذّر القياس
  const impactConfirm  = isMecoSwap && (priceImpact > 5 || impactUnknown) && !!toAmount;
  const confirmPending = impactConfirm && !riskAccepted;

  const handleSwap = async () => {
    if (impactBlocked) {
      Alert.alert(t('error'), t('wrapped_impact_block'));
      return;
    }
    if (confirmPending) return;
    if (!fromAmount || parseFloat(fromAmount) <= 0) {
      Alert.alert(t('error'), t('swap_enter_amount'));
      return;
    }

    if (!toAmount || parseFloat(toAmount) <= 0) {
      Alert.alert(t('error'), t('swap_error'));
      return;
    }

    const fromBalance = balances[fromToken.symbol] || 0;
    if (parseFloat(fromAmount) > fromBalance) {
      Alert.alert(t('error'), t('swap_insufficient_balance'));
      return;
    }
    if (fromToken.symbol === 'SOL' && parseFloat(fromAmount) > fromBalance - SOL_FEE_RESERVE) {
      Alert.alert(t('error'), t('sol_reserve_msg', { reserve: SOL_FEE_RESERVE }));
      return;
    }

    if (!activeAccount) {
      Alert.alert(t('error'), t('no_active_account'));
      return;
    }

    const isMecoInvolved = fromToken.symbol === 'MECO' || toToken.symbol === 'MECO';
    const slippageBps    = isMecoInvolved ? 300 : 100;

    const feeUsdText = solPriceUsd > 0 ? ` (≈ $${(PLATFORM_FEE_SOL * solPriceUsd).toFixed(2)})` : '';
    const feeNotice = t('swap_platform_fee_notice', {
      fee: PLATFORM_FEE_SOL,
      feeUsd: feeUsdText,
      defaultValue: `رسوم المنصة: {{fee}} SOL{{feeUsd}} + رسوم شبكة سولانا`,
    });

    Alert.alert(
      t('swap_confirm'),
      `${t('swap_from')}: ${fromAmount} ${fromToken.symbol}\n${t('swap_to')}: ${parseFloat(toAmount).toFixed(6)} ${toToken.symbol}\n${t('swap_rate')}: 1 ${fromToken.symbol} = ${rate?.toFixed(6)} ${toToken.symbol}\n\n${feeNotice}`,
      [
        { text: t('cancel'), style: 'cancel' },
        {
          text: t('confirm'),
          onPress: async () => {
            if (!(await requireAuth())) return;
            setLoading(true);
            setErrorMsg('');
            setErrorType(ERROR_TYPE.NONE);
            try {
              const privateKey = useAppStore.getState().walletPrivateKey;
              const result = await SwapAPI.executeSwap(
                fromToken.symbol,
                toToken.symbol,
                parseFloat(fromAmount),
                slippageBps,
                3,
                activeAccount.publicKey,
                privateKey,
              );

              if (result.success) {
                await addNotification({
                  type:       NOTIF_TYPES.SWAP,
                  titleKey:   'notif_swap_title',
                  messageKey: 'notif_swap_message',
                  params:     {
                    fromAmount: fromAmount,
                    fromSymbol: fromToken.symbol,
                    toAmount:   result.outputAmount.toFixed(6),
                    toSymbol:   toToken.symbol,
                  },
                  data: {
                    signature:  result.signature || result.txid,
                    fromToken:  fromToken.symbol,
                    toToken:    toToken.symbol,
                    fromAmount: parseFloat(fromAmount),
                    toAmount:   result.outputAmount,
                  },
                });

                Alert.alert(
                  t('swap_completed'),
                  `${fromAmount} ${fromToken.symbol} → ${result.outputAmount.toFixed(6)} ${toToken.symbol}`,
                  [
                    { text: t('view_on_solscan'), onPress: () => Linking.openURL(result.explorerUrl) },
                    {
                      text: t('ok'),
                      onPress: () => {
                        setBalancesCached(false);
                        loadBalances();
                        setFromAmount('');
                        setToAmount('');
                        setRate(null);
                        setPriceImpact(0);
                        setImpactUnknown(false);
                        setRiskAccepted(false);
                      },
                    },
                  ],
                );
              } else {
                Alert.alert(t('error'), result.error === 'PRICE_IMPACT_TOO_HIGH' ? t('wrapped_impact_block') : result.error);
              }
            } catch (err) {
              Alert.alert(t('error'), err.message);
            } finally {
              setLoading(false);
            }
          },
        },
      ],
    );
  };

  const swapTokens = () => {
    if (fromToken.mint === toToken.mint) {
      Alert.alert(t('error'), t('swap_same_token'));
      return;
    }

    Animated.sequence([
      Animated.timing(swapRotateAnim, { toValue: 1, duration: 300, useNativeDriver: true }),
      Animated.timing(swapRotateAnim, { toValue: 0, duration: 300, useNativeDriver: true }),
    ]).start();

    const prev = fromToken;
    setFromToken(toToken);
    setToToken(prev);
    setFromAmount('');
    setToAmount('');
    setRate(null);
    setPriceImpact(0);
    setImpactUnknown(false);
    setRiskAccepted(false);
    setErrorMsg('');
    setErrorType(ERROR_TYPE.NONE);
  };

  const useMaxBalance = () => {
    let balance = balances[fromToken.symbol] || 0;
    if (fromToken.symbol === 'SOL') {
      balance = Math.max(0, balance - SOL_FEE_RESERVE);
    }
    if (balance > 0) setFromAmount(balance.toString());
  };

  const handlePercent = (pct) => {
    if (pct >= 1) { useMaxBalance(); return; }
    let balance = balances[fromToken.symbol] || 0;
    if (fromToken.symbol === 'SOL') balance = Math.max(0, balance - SOL_FEE_RESERVE);
    const v = balance * pct;
    if (v > 0) setFromAmount(v.toFixed(6));
  };

  const copyMintAddress = async (address) => {
    if (!address) return;
    await Clipboard.setStringAsync(address);
    Alert.alert(t('success'), t('copied_to_clipboard'));
  };

  const rotateInterpolate = swapRotateAnim.interpolate({
    inputRange:  [0, 1],
    outputRange: ['0deg', '180deg'],
  });

  const renderTokenModal = (visible, onClose, onSelect, selectedToken) => (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      {/* استخدام TouchableOpacity لإغلاق المودال عند الضغط خارج البطاقة */}
      <TouchableOpacity
        style={[styles.modalOverlay, { paddingBottom: Math.max(insets.bottom, 20) }]}
        activeOpacity={1}
        onPress={onClose}
      >
        <TouchableOpacity
          activeOpacity={1}
          style={[styles.modalContent, { backgroundColor: colors.card }]}
        >
          <View style={[styles.modalHandle, { backgroundColor: colors.border }]} />

          <View style={styles.modalHeader}>
            <TouchableOpacity onPress={onClose} style={[styles.closeBtn, { backgroundColor: colors.background }]}>
              <Ionicons name="close" size={18} color={colors.text} />
            </TouchableOpacity>
            <Text style={[styles.modalTitle, { color: colors.text }]}>{t('select_token')}</Text>
            {/* Spacer لموازنة العنصرين */}
            <View style={{ width: 36 }} />
          </View>

          <FlatList
            data={CORE_TOKENS.filter(tk => tk.swapAvailable)}
            keyExtractor={item => item.symbol}
            showsVerticalScrollIndicator={false}
            renderItem={({ item }) => (
              <TouchableOpacity
                style={styles.tokenItem}
                onPress={() => { onSelect(item); onClose(); }}
              >
                <View style={[styles.tokenIconWrapper, { backgroundColor: isDark ? '#1E1E1E' : '#ECECF4' }]}>
                  <TokenImg uri={resolveTokenImage(item)} symbol={item.symbol} style={styles.tokenIcon} />
                </View>
                <View style={styles.tokenInfo}>
                  <Text style={[styles.tokenSymbolTxt, { color: colors.text }]}>{item.symbol}</Text>
                  <Text style={[styles.tokenName,      { color: colors.textSecondary }]}>{item.name}</Text>
                </View>
                <View style={styles.tokenBalanceWrapper}>
                  <Text style={[styles.tokenBalance, { color: colors.text }]}>
                    {balances[item.symbol]?.toFixed(4) || '0.0000'}
                  </Text>
                  {item.symbol === selectedToken.symbol && (
                    <Ionicons name="checkmark-circle" size={18} color={primaryColor} />
                  )}
                </View>
              </TouchableOpacity>
            )}
          />
        </TouchableOpacity>
      </TouchableOpacity>
    </Modal>
  );

  const renderError = () => {
    if (!errorMsg) return null;
    const isNetworkErr = errorType === ERROR_TYPE.NETWORK;
    return (
      <View style={[styles.errCard, { backgroundColor: colors.error + '14' }]}>
        <Ionicons name={isNetworkErr ? 'cloud-offline-outline' : 'warning-outline'} size={16} color={colors.error} />
        <Text style={[styles.errTxt, { color: colors.error }]}>{errorMsg}</Text>
        {isNetworkErr && (
          <TouchableOpacity onPress={fetchSwapRate} style={[styles.retryBtn, { backgroundColor: colors.error + '20' }]}>
            <Text style={{ color: colors.error, fontSize: 11, fontWeight: '700' }}>{t('browser_reload') || 'تحديث'}</Text>
          </TouchableOpacity>
        )}
      </View>
    );
  };

  return (
    <SafeAreaView style={[styles.container, { backgroundColor: colors.background, paddingTop: 0 }]}>
      <Animated.View style={[styles.mainContent, { opacity: fadeAnim, transform: [{ translateY: slideAnim }] }]}>

        <ScrollView contentContainerStyle={[styles.scrollContent, { paddingBottom: insets.bottom + 80 }]} showsVerticalScrollIndicator={false}>

          {activeAccount && (
            <View style={[styles.accountBar, { backgroundColor: colors.card }]}>
              <View style={[styles.accountIconWrapper, { backgroundColor: primaryColor + '12' }]}>
                <Ionicons name="wallet-outline" size={16} color={primaryColor} />
              </View>
              <View style={{ flex: 1, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                <Text style={[styles.accountName, { color: colors.text }]}>{activeAccount.name}</Text>
                <Text style={[styles.accountAddress, { color: colors.textSecondary }]}>
                  {activeAccount.publicKey.slice(0, 6)}...{activeAccount.publicKey.slice(-4)}
                </Text>
              </View>
            </View>
          )}

          {isOffline && (
            <View style={[styles.offlineBanner, { backgroundColor: colors.warning + '14' }]}>
              <Ionicons name="cloud-offline" size={16} color={colors.warning} />
              <Text style={[styles.offlineText, { color: colors.warning }]}>{t('offline_mode')}</Text>
            </View>
          )}

          <View style={{ backgroundColor: colors.card, borderRadius: 20 }}>
            <View style={styles.swapInputRow}>
              <View style={styles.swapInputLeft}>
                <Text style={[styles.rowLabel, { color: colors.textSecondary }]}>{t('swap_from')}</Text>
                <TextInput
                  style={[styles.amountInput, { color: colors.text, paddingVertical: 0 }]}
                  placeholder="0.00"
                  placeholderTextColor={colors.textSecondary}
                  keyboardType="numeric"
                  value={fromAmount}
                  onChangeText={setFromAmount}
                  autoCorrect={false}
                />
                <Text style={[styles.balanceHint, { color: colors.textSecondary }]}>
                  {t('swap_balance')}: {balances[fromToken.symbol]?.toFixed(4) || '0.0000'}
                </Text>
              </View>
              <View style={styles.swapInputRight}>
                <TouchableOpacity
                  style={[styles.tokenSelectorPill, { backgroundColor: colors.background }]}
                  onPress={() => setFromModalVisible(true)}
                >
                  <TokenImg uri={resolveTokenImage(fromToken)} symbol={fromToken.symbol} style={styles.tokenImage} />
                  <Text style={[styles.tokenSelectorTxt, { color: colors.text }]}>{fromToken.symbol}</Text>
                  <Ionicons name="chevron-down" size={13} color={colors.textSecondary} />
                </TouchableOpacity>
              </View>
            </View>

          </View>

          <View style={{ flexDirection: 'row', gap: 8, marginTop: 10 }}>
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

          <View style={{ alignItems: 'center', marginVertical: 10 }}>
              <TouchableOpacity
                onPress={swapTokens}
                style={[styles.swapButtonCircle, { backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border }]}
                activeOpacity={0.8}
              >
                <Animated.View style={{ transform: [{ rotate: rotateInterpolate }] }}>
                  <Ionicons name="swap-vertical" size={18} color={primaryColor} />
                </Animated.View>
              </TouchableOpacity>
          </View>

          <View style={{ backgroundColor: colors.card, borderRadius: 20 }}>
            <View style={styles.swapInputRow}>
              <View style={styles.swapInputLeft}>
                <Text style={[styles.rowLabel, { color: colors.textSecondary }]}>{t('swap_to')}</Text>
                <Text style={[styles.amountOutput, { color: colors.text }]} numberOfLines={1}>
                  {toAmount || '0.00'}
                </Text>
              </View>
              <View style={styles.swapInputRight}>
                <TouchableOpacity onPress={() => copyMintAddress(toToken.mint)} style={[styles.copyPill, { backgroundColor: colors.background }]}>
                  <Ionicons name="link" size={12} color={primaryColor} />
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.tokenSelectorPill, { backgroundColor: colors.background }]}
                  onPress={() => setToModalVisible(true)}
                >
                  <TokenImg uri={resolveTokenImage(toToken)} symbol={toToken.symbol} style={styles.tokenImage} />
                  <Text style={[styles.tokenSelectorTxt, { color: colors.text }]}>{toToken.symbol}</Text>
                  <Ionicons name="chevron-down" size={13} color={colors.textSecondary} />
                </TouchableOpacity>
              </View>
            </View>

          </View>

          {quoteLoading && (
            <View style={[styles.loadingCard, { backgroundColor: colors.card }]}>
              <ActivityIndicator size="small" color={primaryColor} />
              <Text style={[styles.loadingText, { color: colors.textSecondary }]}>{t('swap_loading_quote')}</Text>
            </View>
          )}

          {rate && !quoteLoading && (
            <Animated.View style={[styles.rateCard, { backgroundColor: colors.card }]}>
              <View style={styles.rateRow}>
                <View style={styles.rateLabelWrapper}>
                  <Ionicons name="swap-horizontal" size={14} color={colors.textSecondary} />
                  <Text style={[styles.rateLabel, { color: colors.textSecondary }]}>{t('swap_rate')}</Text>
                </View>
                <Text style={[styles.rateValue, { color: colors.text, flex: 1, marginStart: 12, textAlign: 'left' }]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7}>
                  1 {fromToken.symbol} = {rate.toFixed(6)} {toToken.symbol}
                </Text>
              </View>

              {priceImpact > 0 && (
                <View style={styles.rateRow}>
                  <View style={styles.rateLabelWrapper}>
                    <Ionicons name="trending-down" size={14} color={colors.textSecondary} />
                    <Text style={[styles.rateLabel, { color: colors.textSecondary }]}>{t('price_impact')}</Text>
                  </View>
                  <Text style={[styles.rateValue, { color: priceImpact > 5 ? colors.error : (priceImpact > 2 ? '#F59E0B' : colors.success) }]}>
                    {priceImpact.toFixed(2)}%
                  </Text>
                </View>
              )}

              {impactConfirm && (
                <View style={{ borderWidth: 1, borderColor: colors.error + '55', backgroundColor: colors.error + '1A', borderRadius: 14, padding: 12, marginTop: 6, marginBottom: 6 }}>
                  <Text style={{ color: colors.error, fontSize: 13, fontWeight: '800', marginBottom: 6 }}>
                    {t('impact_confirm_title')}
                  </Text>
                  <Text style={{ color: colors.text, fontSize: 12, lineHeight: 20 }}>
                    {impactUnknown ? t('impact_confirm_unknown') : t('impact_confirm_body', { impact: priceImpact.toFixed(2) })}
                  </Text>
                  <TouchableOpacity
                    style={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 10 }}
                    onPress={() => setRiskAccepted(v => !v)}
                    activeOpacity={0.8}
                  >
                    <View style={{ width: 20, height: 20, borderRadius: 6, borderWidth: 2, borderColor: colors.error, backgroundColor: riskAccepted ? colors.error : 'transparent', alignItems: 'center', justifyContent: 'center' }}>
                      {riskAccepted && <Ionicons name="checkmark" size={14} color="#FFF" />}
                    </View>
                    <Text style={{ color: colors.text, fontSize: 12, fontWeight: '700', flex: 1 }}>
                      {t('impact_confirm_check')}
                    </Text>
                  </TouchableOpacity>
                </View>
              )}

              {!!toToken.mint && <TokenSafetyCard mint={toToken.mint} variant="strip" />}

              {(impactWarn || impactBlocked) && (
                <Text style={{ color: impactBlocked ? colors.error : '#F59E0B', fontSize: 12, lineHeight: 18, marginTop: 4, marginBottom: 4 }}>
                  {impactBlocked ? t('wrapped_impact_block') : t('wrapped_impact_warn', { impact: priceImpact.toFixed(2) })}
                </Text>
              )}

              <View style={styles.rateRow}>
                <View style={styles.rateLabelWrapper}>
                  <Ionicons name="receipt-outline" size={14} color={colors.textSecondary} />
                  <Text style={[styles.rateLabel, { color: colors.textSecondary }]}>{t('platform_fee_label', { defaultValue: 'رسوم المنصة' })}</Text>
                </View>
                <Text style={[styles.rateValue, { color: colors.text }]}>
                  {PLATFORM_FEE_SOL} SOL{solPriceUsd > 0 ? ` (≈ $${(PLATFORM_FEE_SOL * solPriceUsd).toFixed(2)})` : ''}
                </Text>
              </View>

              <View style={[styles.rateRow, { marginBottom: 0, paddingTop: 10, borderTopWidth: 1, borderTopColor: colors.border }]}>
                <View style={styles.rateLabelWrapper}>
                  <Ionicons name="arrow-down-circle" size={14} color={colors.textSecondary} />
                  <Text style={[styles.rateLabel, { color: colors.textSecondary }]}>{t('swap_receive')}</Text>
                </View>
                <Text style={[styles.rateValueHighlight, { color: colors.success }]}>
                  {toAmount} {toToken.symbol}
                </Text>
              </View>
            </Animated.View>
          )}

          {renderError()}

          <TouchableOpacity
            style={[
              styles.executeButton,
              {
                backgroundColor: primaryColor,
                opacity: (loading || quoteLoading || !fromAmount || isOffline || impactBlocked || confirmPending) ? 0.45 : 1,
              },
            ]}
            onPress={handleSwap}
            disabled={loading || quoteLoading || !fromAmount || isOffline || impactBlocked || confirmPending}
            activeOpacity={0.8}
          >
            {loading ? (
              <ActivityIndicator color="#FFF" />
            ) : (
              <>
                <Ionicons name="swap-horizontal" size={18} color="#FFF" />
                <Text style={styles.executeButtonText}>
                  {isOffline ? t('offline_mode') : t('swap_confirm')}
                </Text>
              </>
            )}
          </TouchableOpacity>

        </ScrollView>
      </Animated.View>

      {renderTokenModal(fromModalVisible, () => setFromModalVisible(false), setFromToken, fromToken)}
      {renderTokenModal(toModalVisible,   () => setToModalVisible(false),   setToToken,   toToken)}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container:     { flex: 1 },
  mainContent:   { flex: 1 },
  scrollContent: { padding: 20, paddingBottom: 40 },

  accountBar: {
    flexDirection: 'row', alignItems: 'center',
    borderRadius: 14, padding: 10, marginBottom: 16, gap: 10
  },
  accountIconWrapper: { width: 32, height: 32, borderRadius: 10, justifyContent: 'center', alignItems: 'center' },
  accountName:        { fontSize: 14, fontWeight: '700' },
  accountAddress:     { fontSize: 12, fontWeight: '500' },
  copyBtn:            { padding: 6 },

  offlineBanner: { flexDirection: 'row', alignItems: 'center', padding: 10, borderRadius: 12, marginBottom: 16, gap: 8 },
  offlineText:   { fontSize: 12, fontWeight: '700' },

  unifiedSwapContainer: { borderRadius: 20, overflow: 'hidden' },
  swapInputRow: { padding: 16, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  swapInputLeft: { flex: 1, alignItems: 'flex-start' },
  swapInputRight: { alignItems: 'flex-end', gap: 6 },
  rowLabel: { fontSize: 12, fontWeight: '600', marginBottom: 6 },
  amountInput: { fontSize: 26, fontWeight: '800', padding: 0, height: 36, width: '100%' },
  amountOutput: { fontSize: 26, fontWeight: '800', height: 36, paddingVertical: 0 },
  balanceHint: { fontSize: 11, marginTop: 6, fontWeight: '600' },
  quickBtn: { flex: 1, paddingVertical: 10, borderRadius: 12, borderWidth: 1, alignItems: 'center' },
  quickBtnTxt: { fontSize: 12, fontWeight: '700' },
  maxBtn: { paddingHorizontal: 10, paddingVertical: 5, borderRadius: 10 },
  tokenSelectorPill: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 10, paddingVertical: 6, borderRadius: 14, gap: 6 },
  tokenImage: { width: 22, height: 22, borderRadius: 11 },
  tokenSelectorTxt: { fontSize: 13, fontWeight: '700' },
  copyPill: { width: 32, height: 32, borderRadius: 8, justifyContent: 'center', alignItems: 'center' },

  swapDivider: { height: 1, position: 'relative', alignItems: 'center', justifyContent: 'center', zIndex: 10 },
  swapButtonCircle: { width: 36, height: 36, borderRadius: 18, justifyContent: 'center', alignItems: 'center' },

  loadingCard: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', padding: 12, borderRadius: 16, marginTop: 14, gap: 8 },
  loadingText: { fontSize: 13, fontWeight: '600' },

  rateCard: { borderRadius: 16, padding: 14, marginTop: 14 },
  rateRow:            { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 },
  rateLabelWrapper:   { flexDirection: 'row', alignItems: 'center', gap: 6 },
  rateLabel:          { fontSize: 12, fontWeight: '600' },
  rateValue:          { fontSize: 12, fontWeight: '700' },
  rateValueHighlight: { fontSize: 14, fontWeight: '800' },

  errCard:    { flexDirection: 'row', alignItems: 'center', padding: 12, borderRadius: 14, marginTop: 14, gap: 8 },
  errTxt:     { flex: 1, fontSize: 12, fontWeight: '600' },
  retryBtn:   { paddingHorizontal: 8, paddingVertical: 4, borderRadius: 8 },

  executeButton: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
    padding: 16, borderRadius: 16, marginTop: 16, gap: 8,
    shadowColor: '#000', shadowOpacity: 0.15, shadowRadius: 10, elevation: 4
  },
  executeButtonText: { color: '#FFF', fontSize: 16, fontWeight: '700' },

  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.5)',
    justifyContent: 'flex-end',
    paddingHorizontal: 16,
  },
  modalContent: {
    borderRadius: 24,
    padding: 20,
    paddingTop: 12,
    maxHeight: height * 0.75,
    width: '100%',
  },
  modalHandle: {
    width: 36,
    height: 4,
    borderRadius: 2,
    alignSelf: 'center',
    marginBottom: 16,
  },
  modalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 16,
  },
  modalTitle: {
    fontSize: 18,
    fontWeight: '800',
    flex: 1,
    textAlign: 'center',
  },
  closeBtn: {
    width: 36,
    height: 36,
    borderRadius: 10,
    justifyContent: 'center',
    alignItems: 'center',
  },
  tokenItem:     { flexDirection: 'row', alignItems: 'center', paddingVertical: 12 },
  tokenIconWrapper:   { width: 40, height: 40, borderRadius: 10, justifyContent: 'center', alignItems: 'center', marginRight: 12 },
  tokenIcon:          { width: 24, height: 24, borderRadius: 12 },
  tokenInfo:          { flex: 1 },
  tokenSymbolTxt:     { fontSize: 14, fontWeight: '700' },
  tokenName:          { fontSize: 11, marginTop: 2 },
  tokenBalanceWrapper:{ flexDirection: 'row', alignItems: 'center', gap: 6 },
  tokenBalance:       { fontSize: 13, fontWeight: '700' },
});
