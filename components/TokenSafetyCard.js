// components/TokenSafetyCard.js
// فحص أمان العملة (قراءة مباشرة من السلسلة). variant: 'card' (تفاصيل العملة) أو 'strip' (شاشة التبديل).
// الحكم يعتمد على الصلاحيات فقط؛ تركّز كبار الحاملين معلومة محايدة بلا لون حكم.
import React, { useEffect, useState } from 'react';
import { View, Text, StyleSheet, ActivityIndicator } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTranslation } from 'react-i18next';
import { getTokenSafety } from '../services/tokenSafetyService';

const C = {
  card: '#141414', card2: '#1E1E1E', text: '#F2F2F2', muted: '#8A8A8E', dim: '#5A5A5E',
  ok: '#10B981', warn: '#F59E0B', bad: '#EF4444', neutral: '#CFCFCF',
};

const useSafety = (mint) => {
  const [res, setRes] = useState(undefined);   // undefined = جارٍ التحميل، null = لا ينطبق
  useEffect(() => {
    let alive = true;
    setRes(undefined);
    if (!mint) { setRes(null); return () => {}; }
    getTokenSafety(mint).then(r => { if (alive) setRes(r); }).catch(() => { if (alive) setRes({ error: true }); });
    return () => { alive = false; };
  }, [mint]);
  return res;
};

const verdictStyle = (verdict) => ({
  clean:  { color: C.ok,      icon: 'shield-checkmark', badge: 'safety_badge_clean'  },
  listed: { color: C.neutral, icon: 'shield-half',      badge: 'safety_badge_listed' },
  danger: { color: C.bad,     icon: 'warning',          badge: 'safety_badge_danger' },
}[verdict]);

export default function TokenSafetyCard({ mint, variant = 'card' }) {
  const { t } = useTranslation();
  const res = useSafety(mint);
  if (res === null) return null;   // SOL الأصلية أو بلا عنوان عقد

  // ─── شريط التبديل ───────────────────────────────────────────────
  if (variant === 'strip') {
    if (res === undefined) {
      return (
        <View style={S.strip}>
          <ActivityIndicator size="small" color={C.muted} />
          <Text style={[S.stripTxt, { color: C.muted }]}>{t('safety_loading')}</Text>
        </View>
      );
    }
    if (res.error) {
      return (
        <View style={S.strip}>
          <Ionicons name="shield-outline" size={16} color={C.muted} />
          <Text style={[S.stripTxt, { color: C.muted }]}>{t('safety_unavailable')}</Text>
        </View>
      );
    }
    const v = verdictStyle(res.verdict);
    return (
      <View>
        <View style={S.strip}>
          <Ionicons name={v.icon} size={16} color={v.color} />
          <Text style={[S.stripTxt, { color: C.text }]}>
            {t('safety_strip_label')} <Text style={{ color: v.color, fontWeight: '800' }}>{t(v.badge)}</Text>
          </Text>
        </View>
        {res.verdict === 'danger' && (
          <View style={S.warnBox}>
            <Text style={S.warnTitle}>{t('safety_warn_title')}</Text>
            <Text style={S.warnBody}>{t('safety_warn_body')}</Text>
          </View>
        )}
      </View>
    );
  }

  // ─── بطاقة تفاصيل العملة ────────────────────────────────────────
  if (res === undefined) {
    return (
      <View style={S.card}>
        <View style={S.hd}>
          <View style={S.ic}><ActivityIndicator size="small" color={C.muted} /></View>
          <Text style={S.ttl}>{t('safety_title')}</Text>
        </View>
        <Text style={S.note}>{t('safety_loading')}</Text>
      </View>
    );
  }
  if (res.error) {
    return (
      <View style={S.card}>
        <View style={S.hd}>
          <View style={S.ic}><Ionicons name="shield-outline" size={20} color={C.muted} /></View>
          <View style={{ flex: 1 }}>
            <Text style={S.ttl}>{t('safety_title')}</Text>
            <Text style={S.sub}>{t('safety_sub')}</Text>
          </View>
        </View>
        <Text style={S.note}>{t('safety_unavailable')}</Text>
      </View>
    );
  }

  const v = verdictStyle(res.verdict);
  const row = (label, sub, value, color) => (
    <View style={S.row}>
      <View style={{ flex: 1 }}>
        <Text style={S.rl}>{label}</Text>
        <Text style={S.rs}>{sub}</Text>
      </View>
      <Text style={[S.rv, { color }]}>{value}</Text>
    </View>
  );
  const authVal   = (active) => active ? `⚠ ${t('safety_active')}` : `✓ ${t('safety_revoked')}`;
  const authColor = (active) => !active ? C.ok : (res.verdict === 'danger' ? C.bad : C.neutral);
  const noteKey   = res.verdict === 'danger' ? 'safety_note_danger' : (res.verdict === 'listed' ? 'safety_note_listed' : 'safety_note_clean');

  return (
    <View style={S.card}>
      <View style={S.hd}>
        <View style={S.ic}><Ionicons name={v.icon} size={20} color={v.color} /></View>
        <View style={{ flex: 1 }}>
          <Text style={S.ttl}>{t('safety_title')}</Text>
          <Text style={S.sub}>{t('safety_sub')}</Text>
        </View>
        <View style={[S.badge, { backgroundColor: v.color + '22' }]}>
          <Text style={[S.badgeTxt, { color: v.color }]}>{t(v.badge)}</Text>
        </View>
      </View>
      {row(t('safety_mint'),   t('safety_mint_sub'),   authVal(res.mintActive),   authColor(res.mintActive))}
      {row(t('safety_freeze'), t('safety_freeze_sub'), authVal(res.freezeActive), authColor(res.freezeActive))}
      {res.riskyExt.length > 0 && row(t('safety_ext'), t('safety_ext_sub'), `⚠ ${t('safety_active')}`, res.verdict === 'danger' ? C.bad : C.neutral)}
      {row(t('safety_conc'), t('safety_conc_sub'), res.concentration == null ? '—' : `${res.concentration.toFixed(res.concentration >= 10 ? 0 : 1)}%`, C.neutral)}
      <Text style={S.note}>{t(noteKey)}</Text>
    </View>
  );
}

const S = StyleSheet.create({
  card:  { backgroundColor: C.card, borderRadius: 18, padding: 16, marginBottom: 16 },
  hd:    { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 14 },
  ic:    { width: 40, height: 40, borderRadius: 20, backgroundColor: C.card2, alignItems: 'center', justifyContent: 'center' },
  ttl:   { color: C.text, fontSize: 16, fontWeight: '700' },
  sub:   { color: C.muted, fontSize: 11, marginTop: 2 },
  badge: { paddingHorizontal: 11, paddingVertical: 5, borderRadius: 12 },
  badgeTxt: { fontSize: 12, fontWeight: '700' },
  row:   { flexDirection: 'row', alignItems: 'center', backgroundColor: C.card2, borderRadius: 12, paddingHorizontal: 14, paddingVertical: 12, marginBottom: 8, gap: 10 },
  rl:    { color: C.text, fontSize: 13 },
  rs:    { color: C.muted, fontSize: 10.5, marginTop: 2 },
  rv:    { fontSize: 13, fontWeight: '700' },
  note:  { color: C.dim, fontSize: 10.5, textAlign: 'center', lineHeight: 17, marginTop: 6 },
  strip: { flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: C.card2, borderRadius: 12, paddingHorizontal: 14, paddingVertical: 11, marginTop: 8, marginBottom: 12 },
  stripTxt: { flex: 1, fontSize: 12.5 },
  warnBox:  { backgroundColor: '#F59E0B14', borderWidth: 1, borderColor: '#F59E0B55', borderRadius: 12, padding: 12, marginTop: 8 },
  warnTitle:{ color: C.warn, fontSize: 13, fontWeight: '800' },
  warnBody: { color: '#D8D8D8', fontSize: 12, lineHeight: 20, marginTop: 4 },
});
