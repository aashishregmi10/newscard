import { View, Text, StyleSheet, Pressable, Share, Animated } from 'react-native';
import { shareMessage, stripText } from '../lib/translation';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { useCallback, useMemo, useRef, useState, memo } from 'react';
import type { Card, InlineAd as InlineAdData } from '../api/client';
import { InlineAd } from './InlineAd';
import { CardImage } from './CardImage';
import { ImageViewer } from './ImageViewer';
import { SaarMark } from './SaarMark';
import { relativeTime } from '../lib/relativeTime';
import { useBookmarkActions, useIsSaved } from '../state/BookmarksContext';
import { LINE_HEIGHT, TYPE, fontFor, type Theme, textSize } from '../theme/tokens';
import { notePublisherOpen } from '../lib/telemetry';
import { openArticleInApp } from '../lib/openArticle';
import { useCardFit } from '../hooks/useCardFit';

/**
 * The reader's text size times the phone's own font scale may not pass this.
 * Beyond it a headline is a few words a line and the card is mostly type (Ch.
 * 11.6.1).
 */
const MAX_COMBINED_SCALE = 1.8;

/**
 * One story card.  Spec Ch. 7.2.
 *
 * Layout order is fixed: image → action row → headline → summary → attribution
 * → read-more strip. The attribution line is NOT optional and NOT conditional
 * (Ch. 7.2.2) — it is an ethical commitment, what our publishers get in return
 * for licensing to us, and a legal protection, all at once.
 *
 * Taps: the photograph opens full screen (ImageViewer). The headline and
 * summary open the publisher's story, as the strip at the bottom does — a
 * reader who taps the words they are reading wants more of them.
 */

interface Props {
  card: Card;
  theme: Theme;
  height: number;
  textScale: number;
  dataSaver: boolean;
  isDark?: boolean;
  /** Opens the overflow menu (Ch. 7.8). */
  onMenu?: (card: Card) => void;
  /** The small ad this story carries, if the feed attached one. */
  inlineAd?: InlineAdData | undefined;
  /** Reported before the ad’s page opens. */
  onInlineAd?: (ad: InlineAdData) => void;
}

function NewsCardInner({
  card,
  theme,
  height,
  textScale,
  dataSaver,
  onMenu,
  inlineAd,
  onInlineAd,
}: Props) {
  // Subscribes to this story only: saving another card does not re-render this one.
  const saved = useIsSaved(card.id);
  const { toggle } = useBookmarkActions();
  const [viewingPhoto, setViewingPhoto] = useState(false);
  const openPhoto = useCallback(() => setViewingPhoto(true), []);
  const closePhoto = useCallback(() => setViewingPhoto(false), []);

  // Saving is otherwise invisible — nothing leaves the device and there is no
  // spinner — so the icon itself has to confirm it. Native driver, so this
  // costs no JS frames on the reference device (Ch. 12.4).
  const pop = useRef(new Animated.Value(1)).current;
  const toggleSave = () => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    toggle(card);
    Animated.sequence([
      Animated.timing(pop, { toValue: 1.25, duration: 90, useNativeDriver: true }),
      Animated.spring(pop, { toValue: 1, friction: 4, useNativeDriver: true }),
    ]).start();
  };
  // Photograph first, then type: see hooks/cardFit for the order and why.
  const { fit, collapseImage, textHidden, onTextLayout, onStripLayout } = useCardFit(
    `${card.id}|${height}|${textScale}`,
    height,
  );
  const imageStyle = useMemo(
    () => ({
      flexBasis: height * 0.38,
      flexShrink: 1,
      minHeight: collapseImage ? 0 : height * 0.2,
    }),
    [height, collapseImage],
  );

  const lh = LINE_HEIGHT[card.language];
  // undefined for English, which means the platform's own sans.
  const fontFamily = fontFor(card.language);
  const summarySize = TYPE.summary.size * textScale * fit;
  const headlineSize = TYPE.headline.size * textScale * fit;
  const maxFontScale = Math.max(1, MAX_COMBINED_SCALE / textScale);

  const when = card.sourcePublishedAt ?? card.publishedAt;
  const attribution = [
    relativeTime(new Date(when), card.language),
    card.author,
    // A wire story republished by an outlet must credit the agency, not just the
    // outlet that carried it (plan §2c).
    card.originatingAgency ?? card.source.name,
  ]
    .filter(Boolean)
    .join('  ·  ');

  /* An English version of a Nepali story says so, and that the link is to a Nepali page. */
  const strip = stripText(card);

  const openArticle = () => {
    // Reported before the browser takes over: once the app is in the
    // background a queued event may never be sent.
    notePublisherOpen(card);
    // In-app, so dismissing returns to this card rather than to a cold start.
    void openArticleInApp(card.publisherUrl, theme);
  };

  return (
    <View style={[styles.card, { height, backgroundColor: theme.surface }]}>
      {onMenu && card.image && (
        <Pressable
          style={styles.overflow}
          hitSlop={12}
          onPress={() => onMenu(card)}
          accessibilityRole="button"
          accessibilityLabel="More options"
        >
          <MaterialCommunityIcons name="dots-horizontal" size={20} color="#fff" />
        </Pressable>
      )}

      <CardImage
        lang={card.language}
        image={card.image}
        theme={theme}
        style={imageStyle}
        dataSaver={dataSaver}
        onPress={openPhoto}
        pressLabel={card.language === 'ne' ? 'तस्बिर ठूलो गरी हेर्नुहोस्' : 'View photo full screen'}
      />
      {viewingPhoto && card.image && (
        <ImageViewer
          image={card.image}
          ne={card.language === 'ne'}
          dataSaver={dataSaver}
          onClose={closePhoto}
        />
      )}

      <View style={[styles.actionRow, { borderBottomColor: theme.divider }]}>
        {/*
          * SAAR's mark, then the publisher's name. With a small ad, the two
          * keep up to half the row — enough for the mark and a name like
          * "Kathmandu Post" — and the ad takes what is left, centred between
          * the name and the icons, shortening before the name ever does.
          * Without one, they have the row as before.
          */}
        <View style={inlineAd ? styles.creditWithAd : styles.credit}>
          <SaarMark />
          <Text style={[styles.sourceChip, { color: theme.accent }]} numberOfLines={1}>
            {card.source.name}
          </Text>
        </View>
        {inlineAd && onInlineAd && (
          <>
            <View style={styles.spacer} />
            <InlineAd ad={inlineAd} theme={theme} lang={card.language} onPress={onInlineAd} />
            <View style={styles.spacer} />
          </>
        )}
        <View style={styles.actions}>
          {/* Optimistic and instant — nothing leaves the device, so there is
              nothing to fail and no spinner to show (Ch. 9.4). */}
          <Pressable
            onPress={toggleSave}
            hitSlop={12}
            accessibilityRole="button"
            accessibilityLabel={saved ? 'Remove from saved' : 'Save story'}
          >
            <Animated.View style={{ transform: [{ scale: pop }] }}>
              <MaterialCommunityIcons
                name={saved ? 'bookmark' : 'bookmark-outline'}
                size={21}
                color={saved ? theme.accent : theme.textSecondary}
              />
            </Animated.View>
          </Pressable>
          <Pressable
            onPress={() => {
              // Attribution travels with the share — the source name is part of
              // the payload, not something the recipient has to guess.
              void Share.share({ message: shareMessage(card) });
            }}
            hitSlop={12}
            accessibilityRole="button"
            accessibilityLabel="Share story"
          >
            <MaterialCommunityIcons name="share-variant-outline" size={20} color={theme.textSecondary} />
          </Pressable>
          {/* A story with no photograph has nowhere to float the menu button —
              over this row it covered the share icon — so it joins the row. */}
          {onMenu && !card.image && (
            <Pressable
              onPress={() => onMenu(card)}
              hitSlop={12}
              accessibilityRole="button"
              accessibilityLabel="More options"
            >
              <MaterialCommunityIcons name="dots-horizontal" size={21} color={theme.textSecondary} />
            </Pressable>
          )}
        </View>
      </View>

      <View style={styles.body}>
        {/* The pause before the press shows keeps a swipe to the next card
            from flickering the words it started on. */}
        <Pressable
          onLayout={onTextLayout}
          onPress={openArticle}
          unstable_pressDelay={90}
          style={({ pressed }) => [pressed && styles.pressed, textHidden && styles.hidden]}
          accessibilityRole="link"
        >
          <Text
            style={[
              styles.headline,
              {
                color: theme.textPrimary,
                fontSize: headlineSize,
                lineHeight: headlineSize * TYPE.headline.lineHeight,
                fontFamily,
              },
            ]}
            numberOfLines={TYPE.headline.maxLines}
            maxFontSizeMultiplier={maxFontScale}
          >
            {card.headline}
          </Text>

          {/* Never truncated. The summary IS the product; a cut-off short is a
              broken product (Ch. 7.7). If it does not fit, the card makes room —
              see hooks/cardFit. */}
          <Text
            maxFontSizeMultiplier={maxFontScale}
            style={[
              styles.summary,
              {
                color: theme.textPrimary,
                fontSize: summarySize,
                lineHeight: summarySize * lh,
                fontFamily,
              },
            ]}
          >
            {card.summary}
          </Text>
        </Pressable>

        <Text
          style={[
            styles.attribution,
            { color: theme.textSecondary, fontSize: TYPE.attribution.size * textScale },
          ]}
          numberOfLines={1}
        >
          {attribution}
        </Text>
      </View>

      <Pressable
        style={[styles.strip, { backgroundColor: theme.strip }]}
        onLayout={onStripLayout}
        onPress={openArticle}
        accessibilityRole="link"
        accessibilityLabel={strip.note ? `${strip.note}. ${strip.cta}` : strip.cta}
      >
        {strip.note ? (
          <Text style={[styles.pullQuote, { color: theme.stripText }]} numberOfLines={1}>
            {strip.note}
          </Text>
        ) : card.pullQuote ? (
          <Text style={[styles.pullQuote, { color: theme.stripText }]} numberOfLines={1}>
            {card.pullQuote}
          </Text>
        ) : null}
        <View style={styles.stripRow}>
          <Text style={[styles.stripCta, { color: theme.stripText }]}>
            {strip.cta}
          </Text>
          <MaterialCommunityIcons name="chevron-right" size={20} color={theme.stripText} />
        </View>
      </Pressable>
    </View>
  );
}

/**
 * Cards are the most numerous component in the app and their props are stable
 * for the life of a card. Memoising them means a parent re-render — a category
 * swipe, a settings change — does not rebuild every visible card's subtree.
 */
export const NewsCard = memo(NewsCardInner);

const styles = StyleSheet.create({
  /* Hidden overflow: while a long story is being fitted, nothing may paint
     past the card onto the next one. */
  card: { justifyContent: 'flex-start', overflow: 'hidden' },
  hidden: { opacity: 0 },
  pressed: { opacity: 0.6 },
  overflow: {
    position: 'absolute',
    top: 10,
    right: 10,
    zIndex: 10,
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(0,0,0,0.35)',
  },
  actionRow: {
    flexShrink: 0,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    /* A minimum, not a height: the publisher’s name and the small ad are
       text, and text grows with BASE_TEXT_SCALE and the reader’s own setting. */
    minHeight: 46,
    paddingVertical: 4,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  credit: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 7 },
  creditWithAd: {
    flexShrink: 0,
    maxWidth: '50%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
  },
  sourceChip: { fontSize: TYPE.chip.size, fontWeight: TYPE.chip.weight, flexShrink: 1 },
  spacer: { flex: 1, minWidth: 0 },
  actions: { flexDirection: 'row', gap: 20 },
  /* Grows into spare room, never shrinks: the photograph is the only part of
     the card that gives way. */
  body: { flexGrow: 1, flexShrink: 0, paddingHorizontal: 18, paddingTop: 16 },
  headline: { fontWeight: TYPE.headline.weight, marginBottom: 10 },
  summary: { marginBottom: 14 },
  attribution: { marginTop: 'auto', marginBottom: 12 },
  strip: { flexShrink: 0, paddingHorizontal: 18, paddingVertical: 12, minHeight: 64, justifyContent: 'center' },
  pullQuote: { fontSize: textSize(15), fontWeight: '600', marginBottom: 3 },
  stripCta: { fontSize: textSize(13), opacity: 0.8 },
  stripRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
});
