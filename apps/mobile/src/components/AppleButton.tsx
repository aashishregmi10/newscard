import { ActivityIndicator, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { textSize } from '../theme/tokens';

/**
 * "Sign in with Apple", drawn to Apple's guidelines: Apple's logo on a dark
 * pill on light, light pill on dark, rounded corners, equal visual weight to
 * the Google button beside it. Shown on iOS only — on Android the parent
 * never mounts this. Drawn in React Native rather than Apple's native button
 * component for the same reason the Google button is: a native view that
 * fails at first-run would stop the app opening.
 */

const LOOK = {
  light: { background: '#000000', text: '#FFFFFF' },
  dark: { background: '#FFFFFF', text: '#000000' },
} as const;

export function AppleButton({
  label,
  busy,
  onDark,
  onPress,
}: {
  label: string;
  busy: boolean;
  onDark: boolean;
  onPress: () => void;
}) {
  if (Platform.OS !== 'ios') return null;
  const look = LOOK[onDark ? 'dark' : 'light'];
  return (
    <Pressable
      style={({ pressed }) => [
        styles.button,
        { backgroundColor: look.background, opacity: pressed || busy ? 0.85 : 1 },
      ]}
      disabled={busy}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ busy, disabled: busy }}
    >
      {busy ? (
        <ActivityIndicator color={look.text} />
      ) : (
        <View style={styles.row}>
          <AppleLogo color={look.text} />
          <Text style={[styles.text, { color: look.text }]} numberOfLines={1}>
            {label}
          </Text>
        </View>
      )}
    </Pressable>
  );
}

/* A compact Apple glyph. Drawn as text (U+F8FF is the private-use Apple logo
   in system fonts on iOS) rather than an image asset, so the button has no
   extra file to ship. */
function AppleLogo({ color }: { color: string }) {
  return (
    <Text style={{ fontSize: textSize(18), color, marginRight: 8, lineHeight: textSize(18) }}>
      {'\uF8FF'}
    </Text>
  );
}

const styles = StyleSheet.create({
  button: {
    height: 52,
    borderRadius: 26,
    paddingHorizontal: 20,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 12,
  },
  row: { flexDirection: 'row', alignItems: 'center' },
  text: { fontSize: textSize(15), fontWeight: '600' },
});
