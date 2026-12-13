import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useColorScheme } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { light, dark, TEXT_SCALE, type TextSizeSetting, type Theme } from '../theme/tokens';
import { normaliseReadingLanguage, readingLanguageOf, type Lang } from './readingLanguage';

/**
 * User settings.  Spec Ch. 11.2, 11.6.1, 12.2.
 *
 * Persisted locally because the MVP has no accounts (Ch. 13.1). Every one of
 * these is reachable in Settings — nothing here is hidden behind a gesture or a
 * hidden menu.
 */

export type { Lang };
export type ThemeMode = 'system' | 'light' | 'dark';

interface Settings {
  /** Always exactly one: the reading language. See readingLanguage.ts. */
  languages: Lang[];
  textSize: TextSizeSetting;
  dataSaver: boolean;
  themeMode: ThemeMode;
  /**
   * Whether the reader has ever chosen a language.
   *
   * Distinct from "languages is at its default", because ['ne'] is both the
   * default and a perfectly reasonable deliberate choice — the two cannot be
   * told apart from the value alone.
   */
  languageChosen: boolean;
  /**
   * Shorts play with sound unless the reader has turned it off. Their choice
   * holds for every short after, and across restarts, until they change it
   * (decided 6 Oct 2026).
   */
  shortsMuted: boolean;
  /**
   * Whether the sign-in screen has been shown once, after the language choice.
   * Signing in is never required — reading needs no account — so it is offered
   * once and then lives in Settings (decided 7 Oct 2026).
   */
  signInOffered: boolean;
}

const DEFAULTS: Settings = {
  languages: ['ne'],
  textSize: 'default',
  dataSaver: false,
  themeMode: 'system',
  languageChosen: false,
  shortsMuted: false,
  signInOffered: false,
};

const KEY = 'saar.settings.v1';

interface Ctx extends Settings {
  ready: boolean;
  theme: Theme;
  isDark: boolean;
  textScale: number;
  /** The reading language: `languages[0]`, named. */
  lang: Lang;
  setReadingLanguage: (l: Lang) => void;
  /** The first-run answer: records the choice and that one was made. */
  chooseReadingLanguage: (l: Lang) => void;
  setTextSize: (t: TextSizeSetting) => void;
  setDataSaver: (v: boolean) => void;
  setThemeMode: (m: ThemeMode) => void;
  setShortsMuted: (muted: boolean) => void;
  /** The first-run sign-in screen was answered: signed in, or "not now". */
  markSignInOffered: () => void;
}

const SettingsCtx = createContext<Ctx | null>(null);

export function SettingsProvider({ children }: { children: ReactNode }) {
  const scheme = useColorScheme();
  const [settings, setSettings] = useState<Settings>(DEFAULTS);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    AsyncStorage.getItem(KEY)
      .then((raw) => {
        if (raw) {
          const stored = JSON.parse(raw) as Partial<Settings>;
          /* A reader of both languages from before 1 Nov 2026 is asked again. */
          setSettings({ ...DEFAULTS, ...stored, ...normaliseReadingLanguage(stored) });
        }
      })
      .catch(() => {
        // A corrupt or unreadable store must not stop the app booting; defaults
        // are always a valid state.
      })
      .finally(() => setReady(true));
  }, []);

  const update = (patch: Partial<Settings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      void AsyncStorage.setItem(KEY, JSON.stringify(next)).catch(() => undefined);
      return next;
    });
  };

  const isDark = settings.themeMode === 'system' ? scheme === 'dark' : settings.themeMode === 'dark';

  const value = useMemo<Ctx>(
    () => ({
      ...settings,
      ready,
      isDark,
      theme: isDark ? dark : light,
      textScale: TEXT_SCALE[settings.textSize],
      lang: readingLanguageOf(settings.languages),
      setReadingLanguage: (l) => update({ languages: [l] }),
      chooseReadingLanguage: (l) => update({ languages: [l], languageChosen: true }),
      setTextSize: (textSize) => update({ textSize }),
      setDataSaver: (dataSaver) => update({ dataSaver }),
      setThemeMode: (themeMode) => update({ themeMode }),
      setShortsMuted: (shortsMuted) => update({ shortsMuted }),
      markSignInOffered: () => update({ signInOffered: true }),
    }),
     
    [settings, ready, isDark],
  );

  return <SettingsCtx.Provider value={value}>{children}</SettingsCtx.Provider>;
}

export function useSettings(): Ctx {
  const c = useContext(SettingsCtx);
  if (!c) throw new Error('useSettings must be used inside SettingsProvider');
  return c;
}
