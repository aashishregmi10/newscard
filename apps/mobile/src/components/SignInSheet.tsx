import { useState } from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useReader } from '../state/ReaderContext';
import { useSettings } from '../state/SettingsContext';
import { textSize, type Theme } from '../theme/tokens';
import { GoogleButton } from './GoogleButton';
import { AppleButton } from './AppleButton';

/**
 * "Sign in with Google to vote" — the only place the app asks anyone to sign in.
 *
 * It says what is kept before the reader decides: the account's name and
 * email, with it, and one vote per account — and that nobody is shown what
 * they chose. Then
 * Google's own account chooser. `onSignedIn` carries on with whatever the
 * reader was doing — the vote they pressed is sent without a second tap.
 */

const COPY = {
  ne: {
    title: 'मत दिन साइन इन गर्नुहोस्',
    body: 'एउटा खाताबाट एक पटक मात्र मत दिन मिल्छ। तपाईंको नाम र इमेल खातासँगै राखिन्छ, तर तपाईंले के रोज्नुभयो कसैलाई देखाइँदैन। सेटिङबाट खाता जुनसुकै बेला मेटाउन सकिन्छ।',
    google: 'Google बाट साइन इन',
    apple: 'Apple बाट साइन इन',
    cancelled: 'साइन इन रद्द गरियो। फेरि प्रयास गर्नुहोस्।',
    later: 'अहिले होइन',
    failed: 'साइन इन हुन सकेन। फेरि प्रयास गर्नुहोस्।',
    notReady: 'मतदान अहिले तयार छैन। केही समयपछि प्रयास गर्नुहोस्।',
    update: 'मत दिन एपको नयाँ संस्करण चाहिन्छ।',
  },
  en: {
    title: 'Sign in to vote',
    body: 'One vote per account. We keep your name and email with your account, and never show anyone what you chose. Delete it any time in Settings.',
    google: 'Sign in with Google',
    apple: 'Sign in with Apple',
    cancelled: 'Sign-in was cancelled. Please try again.',
    later: 'Not now',
    failed: 'Could not sign in. Please try again.',
    notReady: 'Voting is not ready yet. Please try again later.',
    update: 'Voting needs the latest version of the app.',
  },
} as const;

export function SignInSheet({
  visible,
  lang,
  theme,
  onClose,
  onSignedIn,
}: {
  visible: boolean;
  lang: 'ne' | 'en';
  theme: Theme;
  onClose: () => void;
  onSignedIn: (token: string) => void;
}) {
  const reader = useReader();
  const { isDark } = useSettings();
  const insets = useSafeAreaInsets();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const t = COPY[lang];

  const go = async () => {
    setBusy(true);
    setProblem(null);
    const r = await reader.signIn();
    setBusy(false);
    console.info('[SignInSheet] google sign-in result:', r.ok ? 'ok' : r.reason);
    if (r.ok) {
      onClose();
      onSignedIn(r.token);
      return;
    }
    setProblem(
      r.reason === 'cancelled'
        ? t.cancelled
        : r.reason === 'unavailable'
          ? t.update
          : r.reason === 'not_set_up'
            ? t.notReady
            : t.failed,
    );
  };

  const goApple = async () => {
    setBusy(true);
    setProblem(null);
    const r = await reader.signInWithApple();
    setBusy(false);
    console.info('[SignInSheet] apple sign-in result:', r.ok ? 'ok' : r.reason);
    if (r.ok) {
      onClose();
      onSignedIn(r.token);
      return;
    }
    setProblem(
      r.reason === 'cancelled'
        ? t.cancelled
        : r.reason === 'unavailable'
          ? t.update
          : r.reason === 'not_set_up'
            ? t.notReady
            : t.failed,
    );
  };

  return (
    <Modal visible={visible} transparent animationType="slide" statusBarTranslucent onRequestClose={onClose}>
      <Pressable style={styles.scrim} onPress={busy ? undefined : onClose} accessibilityLabel={t.later} />
      <View
        style={[styles.sheet, { backgroundColor: theme.surface, paddingBottom: insets.bottom + 20 }]}
        accessibilityViewIsModal
      >
        <View style={[styles.grip, { backgroundColor: theme.divider }]} />
        <Text style={[styles.title, { color: theme.textPrimary }]}>{t.title}</Text>
        <Text style={[styles.body, { color: theme.textSecondary }]}>{t.body}</Text>
        {problem !== null && <Text style={[styles.problem, { color: theme.adMark }]}>{problem}</Text>}

        <GoogleButton label={t.google} busy={busy} onDark={isDark} onPress={() => void go()} />
        {reader.appleAvailable && (
          <AppleButton label={t.apple} busy={busy} onDark={isDark} onPress={() => void goApple()} />
        )}
        <Pressable style={styles.later} disabled={busy} onPress={onClose} accessibilityRole="button">
          <Text style={[styles.laterText, { color: theme.textSecondary }]}>{t.later}</Text>
        </Pressable>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  scrim: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)' },
  sheet: {
    paddingHorizontal: 22,
    paddingTop: 10,
    borderTopLeftRadius: 18,
    borderTopRightRadius: 18,
  },
  grip: { alignSelf: 'center', width: 40, height: 4, borderRadius: 2, marginBottom: 16 },
  title: { fontSize: textSize(18), fontWeight: '700', marginBottom: 8 },
  body: { fontSize: textSize(14), lineHeight: textSize(14) * 1.55, marginBottom: 18 },
  problem: { fontSize: textSize(13), marginBottom: 12 },
  later: { alignSelf: 'center', paddingVertical: 14, paddingHorizontal: 24 },
  laterText: { fontSize: textSize(14) },
});
