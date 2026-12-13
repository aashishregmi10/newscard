import { View, Text, Pressable, StyleSheet, ScrollView } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { FONT_DEVANAGARI, type Theme, textSize } from '../theme/tokens';
import { SaarLogo } from './SaarMark';

/**
 * The first launch.
 *
 * ── What this deliberately is not ───────────────────────────────────────────
 *
 * A multi-screen onboarding carousel was rejected for this product and that
 * decision stands: review mining found them to be a leading cause of a
 * first-session uninstall, and the app is meant to be readable in four seconds.
 *
 * But "no onboarding" had become "no first run at all", and that is a different
 * thing. The app opened straight into a feed with both languages enabled, so a
 * Nepali-only reader met English cards within seconds and had to find Settings
 * to stop it. And the two-axis gesture — vertical for stories, horizontal for
 * sections — is the entire navigation model, discovered by accident or not at
 * all.
 *
 * So: one screen, one decision, and two lines telling the reader how the app
 * moves. It can be answered in a single tap and never appears again.
 *
 * Two choices since 1 Nov 2026, not three: English readers get the Nepali
 * stories too, in English our editors have checked, so "both" would show each
 * of those stories twice. A reader who had chosen both sees this once more.
 */

interface Props {
  theme: Theme;
  isDark: boolean;
  onChoose: (lang: 'ne' | 'en') => void;
}

const CHOICES: Array<{ key: 'ne' | 'en'; label: string; sub: string }> = [
  { key: 'ne', label: 'नेपाली', sub: 'समाचार नेपालीमा · News in Nepali' },
  { key: 'en', label: 'English', sub: 'Nepali stories in English, checked by our editors' },
];

export function FirstRun({ theme, isDark, onChoose }: Props) {
  const insets = useSafeAreaInsets();

  // Scrolls only if it must: on a short phone at a large text size the
  // choices and the two hints are taller than the screen, and the hints are
  // the part that would otherwise be lost under the navigation bar.
  return (
    <ScrollView
      style={{ backgroundColor: theme.surface }}
      contentContainerStyle={[
        styles.root,
        { paddingTop: insets.top + 40, paddingBottom: insets.bottom },
      ]}
      bounces={false}
    >
      <View style={styles.top}>
        <SaarLogo height={112} onDark={isDark} />
        <Text style={[styles.tag, { color: theme.textSecondary }]}>
          समाचार, ६० शब्दमा{'\n'}
          <Text style={styles.tagEn}>The news, in sixty words</Text>
        </Text>
      </View>

      <View style={styles.choices}>
        <Text style={[styles.ask, { color: theme.textSecondary }]}>
          कुन भाषामा पढ्नुहुन्छ?  ·  Which language?
        </Text>

        {CHOICES.map((c) => (
          <Pressable
            key={c.key}
            style={({ pressed }) => [
              styles.choice,
              { borderColor: theme.divider, backgroundColor: pressed ? theme.surfaceRaised : 'transparent' },
            ]}
            onPress={() => onChoose(c.key)}
            accessibilityRole="button"
            accessibilityLabel={`${c.label}. ${c.sub}`}
          >
            <View style={styles.choiceText}>
              <Text style={[styles.choiceLabel, { color: theme.textPrimary }]}>{c.label}</Text>
              <Text style={[styles.choiceSub, { color: theme.textSecondary }]}>{c.sub}</Text>
            </View>
            <MaterialCommunityIcons name="chevron-right" size={22} color={theme.textSecondary} />
          </Pressable>
        ))}

        <Text style={[styles.later, { color: theme.textSecondary }]}>
          सेटिङमा गएर कहिल्यै पनि बदल्न सकिन्छ · Change any time in Settings
        </Text>
      </View>

      {/* How the app moves. Two lines, shown once — the alternative is a reader
          who never discovers that the sections are a sideways swipe. */}
      <View style={[styles.hints, { borderTopColor: theme.divider }]}>
        <View style={styles.hint}>
          <MaterialCommunityIcons name="gesture-swipe-vertical" size={20} color={theme.accent} />
          <Text style={[styles.hintText, { color: theme.textSecondary }]}>
            माथि स्वाइप — अर्को समाचार{'\n'}
            <Text style={styles.hintEn}>Swipe up for the next story</Text>
          </Text>
        </View>
        <View style={styles.hint}>
          <MaterialCommunityIcons name="gesture-swipe-horizontal" size={20} color={theme.accent} />
          <Text style={[styles.hintText, { color: theme.textSecondary }]}>
            छेउतिर स्वाइप — अर्को विषय{'\n'}
            <Text style={styles.hintEn}>Swipe sideways for the next section</Text>
          </Text>
        </View>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: { flexGrow: 1, paddingHorizontal: 28, justifyContent: 'space-between' },
  top: { paddingBottom: 24 },
  tag: {
    fontFamily: FONT_DEVANAGARI,
    fontSize: textSize(26),
    lineHeight: textSize(26) * 1.7,
    marginTop: 14,
  },
  tagEn: { fontFamily: undefined, fontSize: textSize(17), lineHeight: textSize(17) * 1.55 },

  choices: { paddingBottom: 8 },
  ask: { fontSize: textSize(13), marginBottom: 14, letterSpacing: 0.2 },
  choice: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderRadius: 12,
    paddingVertical: 16,
    paddingHorizontal: 18,
    marginBottom: 10,
  },
  choiceText: { flex: 1 },
  choiceLabel: { fontSize: textSize(19), fontWeight: '600', fontFamily: FONT_DEVANAGARI },
  choiceSub: { fontSize: textSize(13), marginTop: 3 },
  later: { fontSize: textSize(12), textAlign: 'center', marginTop: 6 },

  hints: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: 18,
    paddingBottom: 34,
    gap: 12,
  },
  hint: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  hintText: { fontFamily: FONT_DEVANAGARI, fontSize: textSize(14), lineHeight: textSize(14) * 1.6, flex: 1 },
  hintEn: { fontFamily: undefined, fontSize: textSize(12.5) },
});
