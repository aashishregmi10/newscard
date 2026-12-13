import { useState } from 'react';
import { View, Text, ScrollView, StyleSheet, Switch, Pressable, Linking, Alert } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import Constants from 'expo-constants';
import { SITE_LINKS } from '../../src/api/client';
import { useSettings, type ThemeMode } from '../../src/state/SettingsContext';
import { useBookmarks } from '../../src/state/BookmarksContext';
import { useFilters } from '../../src/state/FiltersContext';
import { useDevice } from '../../src/state/DeviceContext';
import { useReader } from '../../src/state/ReaderContext';
import { TEXT_SCALE, type TextSizeSetting, textSize } from '../../src/theme/tokens';
import type { Theme } from '../../src/theme/tokens';

/**
 * Settings.  Spec Ch. 11.2, 11.6.1, 12.2.
 *
 * Everything the reader can change lives here and nowhere else. Notably ABSENT,
 * and deliberately so:
 *
 *   Login / profile     — the MVP has no accounts (Ch. 13.1)
 *   Autoplay            — no video in the MVP
 *   Auto-start          — we do not run at boot
 *   Notification prefs  — the surface arrives with notifications in M6; adding a
 *                         dead toggle now would be a promise we cannot keep
 */

function Section({ title, theme, children }: { title: string; theme: Theme; children: React.ReactNode }) {
  return (
    <View style={styles.section}>
      <Text style={[styles.sectionTitle, { color: theme.textSecondary }]}>{title}</Text>
      <View style={[styles.card, { backgroundColor: theme.surfaceRaised, borderColor: theme.divider }]}>
        {children}
      </View>
    </View>
  );
}

function Row({
  label,
  hint,
  theme,
  right,
  onPress,
  last,
}: {
  label: string;
  hint?: string;
  theme: Theme;
  right?: React.ReactNode;
  onPress?: () => void;
  last?: boolean;
}) {
  const Wrapper = onPress ? Pressable : View;
  return (
    <Wrapper
      onPress={onPress}
      /**
       * Only a TAPPABLE row is announced as one control.
       *
       * A row whose `right` is a Switch must leave that switch individually
       * focusable, or a screen-reader user can hear the setting and not change
       * it — which is worse than an unlabelled control. So grouping is applied
       * to rows that are themselves buttons, and the switches carry their own
       * labels at each call site.
       */
      accessible={onPress ? true : undefined}
      accessibilityRole={onPress ? 'button' : undefined}
      accessibilityLabel={onPress ? label : undefined}
      accessibilityHint={onPress ? hint : undefined}
      style={[
        styles.row,
        !last && { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.divider },
      ]}
    >
      <View style={styles.rowLabel}>
        <Text style={[styles.rowText, { color: theme.textPrimary }]}>{label}</Text>
        {hint ? <Text style={[styles.rowHint, { color: theme.textSecondary }]}>{hint}</Text> : null}
      </View>
      {right}
    </Wrapper>
  );
}

function Segmented<T extends string>({
  options,
  value,
  onChange,
  theme,
}: {
  options: Array<{ key: T; label: string }>;
  value: T;
  onChange: (v: T) => void;
  theme: Theme;
}) {
  return (
    <View style={[styles.seg, { borderColor: theme.divider }]}>
      {options.map((o) => {
        const on = o.key === value;
        return (
          <Pressable
            key={o.key}
            onPress={() => onChange(o.key)}
            // A segmented control is a radio group: without the role and the
            // state, a screen reader announces four unrelated buttons and never
            // says which one is currently chosen.
            accessibilityRole="radio"
            accessibilityState={{ selected: on, checked: on }}
            accessibilityLabel={o.label}
            style={[styles.segItem, on && { backgroundColor: theme.accent }]}
          >
            <Text
              style={{
                fontSize: textSize(12.5),
                fontWeight: '600',
                color: on ? '#fff' : theme.textSecondary,
              }}
            >
              {o.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export default function SettingsScreen() {
  const s = useSettings();
  const { items, clear } = useBookmarks();
  const filters = useFilters();
  const device = useDevice();
  const reader = useReader();
  const insets = useSafeAreaInsets();
  const t = s.theme;
  const ne = s.lang === 'ne';
  const [diagnostics, setDiagnostics] = useState(false);
  const openLink = (url: string) =>
    void Linking.openURL(url).catch(() =>
      Alert.alert(ne ? 'खोल्न सकिएन' : 'Could not open the page', url),
    );

  const confirmDelete = () =>
    Alert.alert(
      ne ? 'खाता मेटाउने?' : 'Delete your account?',
      ne
        ? 'तपाईंका सबै मत र रेटिङ SAAR बाट हटाइन्छ र तपाईं साइन आउट हुनुहुन्छ। यो फिर्ता गर्न मिल्दैन।'
        : 'All your votes and ratings are removed from SAAR and you are signed out. This cannot be undone.',
      [
        { text: ne ? 'रद्द' : 'Cancel', style: 'cancel' },
        {
          text: ne ? 'मेटाउनुहोस्' : 'Delete',
          style: 'destructive',
          onPress: () =>
            void reader.deleteAccount().then((r) =>
              r === 'ok'
                ? Alert.alert(ne ? 'खाता मेटाइयो' : 'Account deleted')
                : r === 'signIn'
                  ? Alert.alert(
                      ne ? 'फेरि साइन इन गर्नुहोस्' : 'Please sign in again',
                      ne
                        ? 'तपाईंको साइन इन सकिएको थियो। फेरि साइन इन गरेर मेटाउनुहोस्।'
                        : 'Your sign-in had ended. Sign in again, then delete.',
                    )
                  : Alert.alert(
                      ne ? 'मेटाउन सकिएन' : 'Could not delete',
                      ne ? 'इन्टरनेट जाँचेर फेरि प्रयास गर्नुहोस्।' : 'Check your connection and try again.',
                    ),
            ),
        },
      ],
    );

  return (
    <View style={[styles.root, { backgroundColor: t.surface, paddingTop: insets.top }]}>
      <View style={[styles.header, { borderBottomColor: t.divider }]}>
        <Text style={[styles.title, { color: t.textPrimary }]}>
          {ne ? 'सेटिङ' : 'Settings'}
        </Text>
      </View>

      <ScrollView contentContainerStyle={{ padding: 14, paddingBottom: 40 }}>
        {/* One reading language (since 1 Nov 2026): English readers get the
            Nepali stories too, in English our editors have checked. */}
        <Section title={ne ? 'पढ्ने भाषा' : 'READING LANGUAGE'} theme={t}>
          <Row
            label={ne ? 'भाषा' : 'Language'}
            theme={t}
            last
            right={
              <Segmented<'ne' | 'en'>
                theme={t}
                value={s.lang}
                onChange={s.setReadingLanguage}
                options={[
                  { key: 'ne', label: 'नेपाली' },
                  { key: 'en', label: 'English' },
                ]}
              />
            }
          />
        </Section>
        <Text style={[styles.note, { color: t.textSecondary }]}>
          {ne
            ? 'English छान्दा नेपाली समाचारहरू अङ्ग्रेजीमा देखिन्छन्। अनुवाद AI को सहयोगमा हुन्छ र हाम्रा सम्पादकले जाँचेपछि मात्र देखाइन्छ।'
            : 'In English you also get our Nepali stories, translated with help from AI and checked by our editors before they appear.'}
        </Text>

        <Section title={ne ? 'डाटा' : 'DATA'} theme={t}>
          <Row
            label={ne ? 'डाटा सेभर' : 'Data Saver'}
            hint={
              ne
                ? 'तस्बिर आफैँ लोड हुँदैन — ट्याप गरेपछि मात्र।'
                : 'Images load only when you tap them.'
            }
            theme={t}
            last
            right={
              <Switch
                accessibilityLabel={ne ? 'डाटा सेभर' : 'Data Saver'}
                value={s.dataSaver}
                onValueChange={s.setDataSaver}
                trackColor={{ true: t.accent }}
              />
            }
          />
        </Section>

        {/* The cap is user-lowerable but never raisable: three a day is a
            product decision expressed in code, not a preference (Ch. 10.1). */}
        <Section title={ne ? 'सूचना' : 'NOTIFICATIONS'} theme={t}>
          <Row
            label={ne ? 'सूचना' : 'Notifications'}
            hint={
              device.permission === 'denied'
                ? ne
                  ? 'फोनको सेटिङबाट अनुमति दिनुहोस्।'
                  : 'Blocked — allow them in your phone settings.'
                : undefined
            }
            theme={t}
            right={
              device.permission === 'undetermined' ? (
                <Pressable
                  onPress={() => void device.requestPermission()}
                  accessibilityRole="button"
                  accessibilityLabel={ne ? 'सूचना सुरु गर्नुहोस्' : 'Turn on notifications'}
                  accessibilityHint={
                    ne
                      ? 'फोनले अनुमति सोध्नेछ।'
                      : 'Your phone will ask for permission.'
                  }
                >
                  <Text style={{ color: t.accent, fontWeight: '600' }}>
                    {ne ? 'सुरु गर्नुहोस्' : 'Turn on'}
                  </Text>
                </Pressable>
              ) : (
                <Switch
                  accessibilityLabel={ne ? 'सूचना' : 'Notifications'}
                  value={device.prefs.enabled && device.permission === 'granted'}
                  disabled={device.permission === 'denied'}
                  onValueChange={(v) => device.setPrefs({ enabled: v })}
                  trackColor={{ true: t.accent }}
                />
              )
            }
          />
          <Row
            label={ne ? 'ठूला समाचार' : 'Breaking news'}
            theme={t}
            right={
              <Switch
                accessibilityLabel={ne ? 'ठूला समाचार' : 'Breaking news'}
                value={device.prefs.channels.breaking}
                disabled={!device.prefs.enabled}
                onValueChange={(v) => device.setPrefs({ channels: { ...device.prefs.channels, breaking: v } })}
                trackColor={{ true: t.accent }}
              />
            }
          />
          <Row
            label={ne ? 'दैनिक सारांश' : 'Daily digest'}
            hint={ne ? 'बिहान ७:३० बजे' : '7:30am'}
            theme={t}
            right={
              <Switch
                accessibilityLabel={ne ? 'दैनिक सारांश' : 'Daily digest'}
                value={device.prefs.channels.digest}
                disabled={!device.prefs.enabled}
                onValueChange={(v) => device.setPrefs({ channels: { ...device.prefs.channels, digest: v } })}
                trackColor={{ true: t.accent }}
              />
            }
          />
          <Row
            label={ne ? 'मन पर्ने विषय' : 'Topics you follow'}
            theme={t}
            right={
              <Switch
                accessibilityLabel={ne ? 'मन पर्ने विषय' : 'Topics you follow'}
                value={device.prefs.channels.categories}
                disabled={!device.prefs.enabled}
                onValueChange={(v) =>
                  device.setPrefs({ channels: { ...device.prefs.channels, categories: v } })
                }
                trackColor={{ true: t.accent }}
              />
            }
          />
          <Row
            label={ne ? 'दैनिक सीमा' : 'Daily limit'}
            hint={ne ? 'बढीमा ३ — घटाउन सकिन्छ' : 'Maximum 3 — you can lower it'}
            theme={t}
            last
            right={
              <Segmented<string>
                theme={t}
                value={String(device.prefs.dailyCap)}
                onChange={(v) => device.setPrefs({ dailyCap: Number(v) })}
                options={[
                  { key: '0', label: '0' },
                  { key: '1', label: '1' },
                  { key: '2', label: '2' },
                  { key: '3', label: '3' },
                ]}
              />
            }
          />
        </Section>
        <Text style={[styles.note, { color: t.textSecondary }]}>
          {ne
            ? 'राति ९:३० देखि बिहान ६:३० सम्म कुनै सूचना पठाइँदैन।'
            : 'Nothing is sent between 9:30pm and 6:30am.'}
        </Text>

        <Section title={ne ? 'देखिने रूप' : 'APPEARANCE'} theme={t}>
          <Row
            label={ne ? 'थिम' : 'Theme'}
            theme={t}
            right={
              <Segmented<ThemeMode>
                theme={t}
                value={s.themeMode}
                onChange={s.setThemeMode}
                options={[
                  { key: 'system', label: ne ? 'स्वतः' : 'Auto' },
                  { key: 'light', label: ne ? 'उज्यालो' : 'Light' },
                  { key: 'dark', label: ne ? 'अँध्यारो' : 'Dark' },
                ]}
              />
            }
          />
          <Row
            label={ne ? 'अक्षरको आकार' : 'Text size'}
            theme={t}
            last
            right={
              <Segmented<TextSizeSetting>
                theme={t}
                value={s.textSize}
                onChange={s.setTextSize}
                options={(Object.keys(TEXT_SCALE) as TextSizeSetting[]).map((k) => ({
                  key: k,
                  label: k === 'default' ? 'M' : k === 'small' ? 'S' : k === 'large' ? 'L' : 'XL',
                }))}
              />
            }
          />
        </Section>

        {/* Signed in: who, and Sign out. Not signed in: the way to the sign-in
            screen — offered once after the first run, and here after that. */}
        {reader.session === null && reader.available && (
          <Section title={ne ? 'खाता' : 'ACCOUNT'} theme={t}>
            <Row
              label={ne ? 'Google बाट साइन इन' : 'Sign in with Google'}
              hint={
                ne
                  ? 'मत र रेटिङका लागि। तपाईंको Google नाम र इमेल खातासँगै राखिन्छ।'
                  : 'For votes and ratings. Your Google name and email are kept with your account.'
              }
              theme={t}
              last
              right={
                <Pressable onPress={() => router.push('/sign-in')} accessibilityRole="button">
                  <Text style={{ color: t.accent, fontWeight: '600' }}>{ne ? 'साइन इन' : 'Sign in'}</Text>
                </Pressable>
              }
            />
          </Section>
        )}
        {reader.session !== null && (
          <Section title={ne ? 'खाता' : 'ACCOUNT'} theme={t}>
            <Row
              label={
                reader.session.name !== null
                  ? `${ne ? 'साइन इन' : 'Signed in as'} ${reader.session.name}`
                  : ne
                    ? 'Google बाट साइन इन'
                    : 'Signed in with Google'
              }
              hint={
                ne
                  ? 'मत र रेटिङका लागि मात्र। खाता नमेटाउँदासम्म तपाईंको नाम र इमेल यससँगै रहन्छ।'
                  : 'For votes and ratings only. Your name and email stay with it until you delete it.'
              }
              theme={t}
              right={
                <Pressable
                  onPress={() =>
                    Alert.alert(ne ? 'साइन आउट गर्ने?' : 'Sign out?', undefined, [
                      { text: ne ? 'रद्द' : 'Cancel', style: 'cancel' },
                      { text: ne ? 'साइन आउट' : 'Sign out', onPress: () => void reader.signOut() },
                    ])
                  }
                  accessibilityRole="button"
                >
                  <Text style={{ color: t.accent, fontWeight: '600' }}>{ne ? 'साइन आउट' : 'Sign out'}</Text>
                </Pressable>
              }
            />
            {/* Google Play's rule for any app where readers make an account: they
                can delete it, and what it holds, from inside the app. */}
            <Row
              label={ne ? 'खाता र डेटा मेटाउनुहोस्' : 'Delete account and data'}
              hint={
                ne
                  ? 'तपाईंका मत, रेटिङ र साइन इन SAAR बाट सधैंका लागि हटाइन्छ।'
                  : 'Removes your votes, ratings and sign-in from SAAR for good.'
              }
              theme={t}
              last
              right={
                <Pressable onPress={confirmDelete} accessibilityRole="button">
                  <Text style={{ color: s.isDark ? '#F2B8B5' : '#B3261E', fontWeight: '600' }}>
                    {ne ? 'मेटाउनुहोस्' : 'Delete'}
                  </Text>
                </Pressable>
              }
            />
          </Section>
        )}

        <Section title={ne ? 'सुरक्षित समाचार' : 'SAVED STORIES'} theme={t}>
          <Row
            label={ne ? 'सुरक्षित संख्या' : 'Saved on this device'}
            hint={
              ne
                ? 'यो यन्त्रमा मात्र सुरक्षित छ। एप हटाए हराउँछ।'
                : 'Stored on this device only. Lost if you uninstall the app.'
            }
            theme={t}
            last
            right={
              <Pressable
                disabled={items.length === 0}
                onPress={() =>
                  Alert.alert(
                    ne ? 'सबै हटाउने?' : 'Clear all saved?',
                    ne ? 'यो फिर्ता गर्न मिल्दैन।' : 'This cannot be undone.',
                    [
                      { text: ne ? 'रद्द' : 'Cancel', style: 'cancel' },
                      { text: ne ? 'हटाउने' : 'Clear', style: 'destructive', onPress: clear },
                    ],
                  )
                }
              >
                <Text style={{ color: items.length ? '#C0392B' : t.textSecondary, fontWeight: '600' }}>
                  {items.length} {items.length ? (ne ? 'हटाउने' : 'Clear') : ''}
                </Text>
              </Pressable>
            }
          />
        </Section>

        {/* Every "not interested" tap is reversible here. A filter the reader
            cannot find and undo is a trap, not a preference (Ch. 7.8). */}
        {(filters.mutedCategories.length > 0 || filters.mutedSources.length > 0) && (
          <>
            <Section title={ne ? 'लुकाइएका' : 'HIDDEN'} theme={t}>
              {filters.mutedCategories.map((slug, i, arr) => (
                <Row
                  key={`c-${slug}`}
                  label={slug}
                  hint={ne ? 'विषय लुकाइएको' : 'Topic hidden'}
                  theme={t}
                  last={i === arr.length - 1 && filters.mutedSources.length === 0}
                  right={
                    <Pressable onPress={() => filters.unmuteCategory(slug)} hitSlop={8}>
                      <Text style={{ color: t.accent, fontWeight: '600' }}>
                        {ne ? 'देखाउने' : 'Unhide'}
                      </Text>
                    </Pressable>
                  }
                />
              ))}
              {filters.mutedSources.map((name, i, arr) => (
                <Row
                  key={`s-${name}`}
                  label={name}
                  hint={ne ? 'स्रोत लुकाइएको' : 'Source hidden'}
                  theme={t}
                  last={i === arr.length - 1}
                  right={
                    <Pressable onPress={() => filters.unmuteSource(name)} hitSlop={8}>
                      <Text style={{ color: t.accent, fontWeight: '600' }}>
                        {ne ? 'देखाउने' : 'Unhide'}
                      </Text>
                    </Pressable>
                  }
                />
              ))}
            </Section>
          </>
        )}

        <Section title={ne ? 'बारेमा' : 'ABOUT'} theme={t}>
          <Row
            label={ne ? 'गोपनीयता नीति' : 'Privacy policy'}
            theme={t}
            onPress={() => openLink(SITE_LINKS.privacy)}
          />
          <Row
            label={ne ? 'सर्तहरू' : 'Terms of use'}
            theme={t}
            onPress={() => openLink(SITE_LINKS.terms)}
          />
          {/* Who publishes SAAR and how to reach them — corrections, takedowns,
              publishers, advertisers. Google Play's News policy wants it
              reachable from inside the app. */}
          <Row
            label={ne ? 'सम्पर्क र सुधार' : 'Contact and corrections'}
            theme={t}
            onPress={() => openLink(SITE_LINKS.contact)}
          />
          {/*
            * The device id and push status: needed to answer "why did my phone
            * not buzz", but noise to a reader — and the full id is what links
            * this phone's reading on the server. So they wait behind a long
            * press on the version, which support can talk anyone through.
            */}
          {diagnostics && (
            <>
              <Row
                label={ne ? 'डिभाइस आइडी' : 'Device id'}
                hint={ne ? 'थिच्दा प्रतिलिपि हुन्छ' : 'Tap to copy'}
                theme={t}
                onPress={() => {
                  if (!device.deviceId) return;
                  void Clipboard.setStringAsync(device.deviceId);
                  Alert.alert(ne ? 'प्रतिलिपि भयो' : 'Copied', device.deviceId);
                }}
                right={
                  <Text style={{ color: t.textSecondary }}>
                    {device.deviceId ? `${device.deviceId.slice(0, 8)}…` : '—'}
                  </Text>
                }
              />
              <Row
                label={ne ? 'पुश दर्ता' : 'Push registration'}
                hint={device.pushRegistered ? undefined : (device.pushUnavailable ?? undefined)}
                theme={t}
                right={
                  <Text style={{ color: t.textSecondary }}>
                    {device.pushRegistered ? (ne ? 'दर्ता भयो' : 'Registered') : ne ? 'छैन' : 'None'}
                  </Text>
                }
              />
            </>
          )}
          <Row
            label={ne ? 'संस्करण' : 'Version'}
            theme={t}
            last
            right={
              <Pressable
                onLongPress={() => setDiagnostics((d) => !d)}
                delayLongPress={700}
                accessibilityHint={ne ? 'लामो थिच्दा प्राविधिक विवरण' : 'Long press for technical details'}
              >
                <Text style={{ color: t.textSecondary }}>{Constants.expoConfig?.version ?? '—'}</Text>
              </Pressable>
            }
          />
        </Section>

        <Text style={[styles.note, { color: t.textSecondary, marginTop: 4 }]}>
          {ne
            ? 'यो एप कुनै विज्ञापन पहिचानकर्ता, स्थान वा सम्पर्क सङ्कलन गर्दैन।'
            : 'This app collects no advertising ID, no location, and no contacts.'}
        </Text>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  header: { paddingHorizontal: 18, paddingVertical: 14, borderBottomWidth: StyleSheet.hairlineWidth },
  title: { fontSize: textSize(20), fontWeight: '700' },
  section: { marginBottom: 20 },
  sectionTitle: {
    fontSize: textSize(11),
    fontWeight: '700',
    letterSpacing: 0.8,
    marginBottom: 7,
    marginLeft: 4,
  },
  card: { borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 13,
    minHeight: 54,
    gap: 12,
  },
  rowLabel: { flex: 1 },
  rowText: { fontSize: textSize(15), fontWeight: '500' },
  rowHint: { fontSize: textSize(12), marginTop: 2, lineHeight: textSize(16) },
  note: { fontSize: textSize(12), lineHeight: textSize(17), marginTop: -12, marginBottom: 20, marginHorizontal: 4 },
  seg: { flexDirection: 'row', borderRadius: 8, borderWidth: 1, overflow: 'hidden' },
  segItem: { paddingHorizontal: 11, paddingVertical: 6 },
});
