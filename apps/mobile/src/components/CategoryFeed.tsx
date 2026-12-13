import { memo, useCallback, useEffect, useMemo, useRef } from 'react';
import {
  View,
  Text,
  FlatList,
  StyleSheet,
  Pressable,
  RefreshControl,
  Platform,
  type ListRenderItemInfo,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ViewToken,
} from 'react-native';
import * as Haptics from 'expo-haptics';
import { CardBoundary } from './CardBoundary';
import { NewsCard } from './NewsCard';
import { CardSkeleton } from './CardSkeleton';
import { SponsoredCard } from './SponsoredCard';
import { InteractionCard } from './InteractionCard';
import { useFeed } from '../hooks/useFeed';
import { useFilters } from '../state/FiltersContext';
import { useDevice } from '../state/DeviceContext';
import { useNetwork } from '../state/NetworkContext';
import {
  failureText,
  isAd,
  isInteraction,
  isStory,
  type AdCard,
  type Card,
  type FeedEntry,
  type InlineAd,
} from '../api/client';
import {
  noteAdVisible,
  noteAdHidden,
  noteAdClick,
  flushAdEvents,
  setAdDeviceId,
} from '../lib/adTracker';
import { onFeedTabPress } from '../lib/feedTabSignal';
import { withoutAnswered } from '../lib/answeredInteractions';
import { useReader } from '../state/ReaderContext';
import { noteRead, flushEvents, setTelemetryDeviceId } from '../lib/telemetry';
import type { Theme } from '../theme/tokens';
import { textSize } from '../theme/tokens';

/**
 * One category's vertical card feed — a single page inside the horizontal
 * CategoryPager.
 *
 * Extracted from the screen so each category owns its own scroll position,
 * cursor and cache state. Swiping back to नेपाल returns to where the reader
 * was, instead of resetting to the top.
 */

/**
 * A card counts as read only once it has settled and been on screen a moment —
 * flicking past ten is not reading ten (Ch. 7.4).
 *
 * Module-level because FlatList captures this on mount; a fresh object literal
 * each render is both wasted work and, for onViewableItemsChanged, an outright
 * invariant violation.
 */
const VIEWABILITY = { itemVisiblePercentThreshold: 90, minimumViewTime: 800 } as const;

interface Props {
  category: string;
  languages: Array<'ne' | 'en'>;
  theme: Theme;
  textScale: number;
  dataSaver: boolean;
  height: number;
  labelLang: 'ne' | 'en';
  /** Only the visible page loads and counts reads. */
  active: boolean;
  onMenu: (card: Card) => void;
}

function CategoryFeedInner({
  category,
  languages,
  theme,
  textScale,
  dataSaver,
  height,
  labelLang,
  active,
  onMenu,
}: Props) {
  const filters = useFilters();
  const device = useDevice();
  const counted = useRef<Set<string>>(new Set());
  /** Ad ids on screen at the last viewability change, so we can tell which ones
   *  have since scrolled away and close out their dwell. */
  const visibleAds = useRef<Set<string>>(new Set());

  /**
   * `active` read through a ref, not the closure.
   *
   * FlatList captures onViewableItemsChanged once and treats a later identity
   * change as an invariant violation. Keeping the callback stable means it
   * cannot close over `active`, so the current value is read from here instead.
   */
  const activeRef = useRef(active);
  activeRef.current = active;
  const categoryRef = useRef(category);
  categoryRef.current = category;
  const noteCardReadRef = useRef(device.noteCardRead);
  noteCardReadRef.current = device.noteCardRead;

  /** When each visible article came on screen, so leaving it yields a dwell. */
  const shownAt = useRef<Map<string, number>>(new Map());
  const visibleArticles = useRef<Map<string, Card>>(new Map());

  const listRef = useRef<FlatList<FeedEntry>>(null);
  /** Whether the list is resting at the top. Updated only when scrolling stops,
   *  so it costs nothing during the scroll itself. */
  const atTop = useRef(true);

  const { cards: raw, status, error, fromCache, refreshing, reload, refresh, loadMore } = useFeed(
    languages,
    category,
  );
  const { answered } = useReader();

  /**
   * The card resting on screen, from where the last scroll stopped, and the
   * list it was read from. An Interaction the reader has answered leaves the
   * feed only AFTER this card (withoutAnswered): the one just answered stays,
   * its results showing. Read off the scroll position rather than from
   * viewability, which reports a card only after it has been on screen for
   * 800 ms — a quick vote would beat it, and the card would vanish mid-tap.
   */
  const currentId = useRef<string | null>(null);
  const shown = useRef<FeedEntry[] | null>(null);

  // Mute filters are editorial — an ad has neither a category the reader chose
  // to mute nor a publisher they distrust, so it passes through unexamined.
  //
  // Then the Interactions this reader has already answered, among the cards
  // ahead of them (see currentId above).
  //
  // Memoised because a new array identity on every render makes FlatList
  // rebuild its cells, and this component re-renders on every horizontal swipe.
  const cards: FeedEntry[] | null = useMemo(() => {
    const kept = raw?.filter((c) => !isStory(c) || !filters.isMuted(c.category.slug, c.source.name, category));
    return kept === undefined ? null : withoutAnswered(kept, answered, currentId.current);
  }, [raw, filters, category, answered]);
  shown.current = cards;

  useEffect(() => {
    setAdDeviceId(device.deviceId);
    setTelemetryDeviceId(device.deviceId);
  }, [device.deviceId]);

  // Leaving the category (or the screen) closes out anything still on screen.
  // Without this an ad the reader was looking at when they swiped away is never
  // reported, and the advertiser is under-credited for a real impression.
  useEffect(
    () => () => {
      visibleAds.current.clear();
      void flushAdEvents();
      // Close out anything still on screen before the events are sent, or the
      // last card a reader looked at is never counted.
      for (const [id, card] of visibleArticles.current) {
        const at = shownAt.current.get(id);
        if (at) noteRead(card, Date.now() - at);
      }
      visibleArticles.current.clear();
      shownAt.current.clear();
      void flushEvents();
    },
    [],
  );

  useEffect(() => {
    if (!active) {
      for (const id of visibleAds.current) noteAdHidden(id);
      visibleAds.current.clear();
    }
  }, [active]);

  /* ----------------------------------------------------------- list plumbing
   *
   * Every prop below is memoised on purpose. This component re-renders on each
   * horizontal swipe (its `active` prop flips), and a FlatList handed a fresh
   * renderItem or getItemLayout closure rebuilds every visible cell. Seven
   * categories doing that at once, mid-animation, is exactly the stutter a
   * reader feels as "the tabs are laggy".
   */

  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;

  /**
   * The connection came back: try again, without being asked.
   *
   * Only where it cannot pull a story out from under the reader. A refresh
   * replaces the list, so it runs when there is nothing on screen or the
   * reader is resting on the first card; mid-feed, the stories they have stay
   * put and pulling down (or tapping Feed) fetches when they are ready.
   */
  const { online } = useNetwork();
  const wasOnline = useRef(online);
  useEffect(() => {
    const cameBack = online && !wasOnline.current;
    wasOnline.current = online;
    if (!cameBack || !(error?.kind === 'offline' || fromCache)) return;
    if (!cards || cards.length === 0) void reload();
    else if (atTop.current) void refresh();
  }, [online, error, fromCache, cards, reload, refresh]);

  /**
   * Feed tab pressed while already on the Feed.
   *
   * Scrolled down  -> return to the top.
   * Already at top -> refresh.
   *
   * Refresh rather than a full reload: the cards stay on screen under the
   * spinner instead of collapsing to a skeleton and back, which is the
   * difference between the feed feeling responsive and feeling like it
   * restarted. Every mounted category hears this; only the visible one acts.
   */
  useEffect(
    () =>
      onFeedTabPress(() => {
        if (!activeRef.current) return;
        void Haptics.selectionAsync();

        if (!atTop.current) {
          listRef.current?.scrollToOffset({ offset: 0, animated: true });
          atTop.current = true;
          return;
        }
        void refreshRef.current();
      }),
    [],
  );

  /** Cheap because it fires only when a scroll comes to rest, never per frame. */
  const onScrollSettled = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      const y = e.nativeEvent.contentOffset.y;
      atTop.current = y <= 8;
      /* Every card is one page tall. */
      currentId.current = shown.current?.[Math.round(y / height)]?.id ?? null;
    },
    [height],
  );

  const keyExtractor = useCallback((e: FeedEntry) => e.id, []);
  const onEndReached = useCallback(() => void loadMore(), [loadMore]);

  const handleAdClick = useCallback(
    (ad: AdCard) => {
      noteAdClick(ad, category, 'card');
    },
    [category],
  );

  const handleInlineAdClick = useCallback(
    (ad: InlineAd) => {
      noteAdClick(ad, category, 'inline');
    },
    [category],
  );

  const renderItem = useCallback(
    ({ item }: ListRenderItemInfo<FeedEntry>) => (
      <CardBoundary theme={theme} height={height} lang={item.language === 'en' ? 'en' : 'ne'}>
        {isInteraction(item) ? (
          <InteractionCard
            card={item}
            theme={theme}
            height={height}
            textScale={textScale}
            dataSaver={dataSaver}
          />
        ) : isAd(item) ? (
          <SponsoredCard
            ad={item}
            theme={theme}
            height={height}
            textScale={textScale}
            dataSaver={dataSaver}
            lang={item.language}
            onClick={handleAdClick}
          />
        ) : (
          <NewsCard
            card={item}
            theme={theme}
            height={height}
            textScale={textScale}
            dataSaver={dataSaver}
            onMenu={onMenu}
            inlineAd={item.inlineAd}
            onInlineAd={handleInlineAdClick}
          />
        )}
      </CardBoundary>
    ),
    [theme, height, textScale, dataSaver, handleAdClick, handleInlineAdClick, onMenu],
  );

  const getItemLayout = useCallback(
    (_: ArrayLike<FeedEntry> | null | undefined, index: number) => ({
      length: height,
      offset: height * index,
      index,
    }),
    [height],
  );

  /**
   * Held in a ref and never replaced. FlatList throws on a changed
   * onViewableItemsChanged, so this reads everything it needs from refs rather
   * than from the render closure.
   */
  const onViewableItemsChanged = useRef(({ viewableItems }: { viewableItems: ViewToken[] }) => {
    if (!activeRef.current) return;

    const nowVisible = new Set<string>();
    const nowVisibleArticles = new Set<string>();
    for (const v of viewableItems) {
      const item = v.item as FeedEntry | undefined;
      if (!item) continue;

      if (isAd(item)) {
        // An ad is not a story: it never counts towards "cards read", the
        // signal that decides when to ask for notification permission.
        // Counting it would let advertising buy its way to a prompt.
        nowVisible.add(item.id);
        noteAdVisible(item, categoryRef.current, 'card');
        continue;
      }

      /* Not a story either: it is neither read nor counted. */
      if (isInteraction(item)) continue;

      /*
       * The small ad on this story is on screen exactly when the story is — it
       * sits in the story’s own action row. Tracked under its own id, so it
       * is one impression however often the reader scrolls back to it, and
       * closed out by the same hidden-check below as a full-card ad.
       */
      if (item.inlineAd) {
        nowVisible.add(item.inlineAd.id);
        noteAdVisible(item.inlineAd, categoryRef.current, 'inline');
      }

      nowVisibleArticles.add(item.id);
      if (!shownAt.current.has(item.id)) {
        shownAt.current.set(item.id, Date.now());
        visibleArticles.current.set(item.id, item);
      }

      if (!counted.current.has(item.id)) {
        counted.current.add(item.id);
        noteCardReadRef.current();
      }
    }

    for (const id of visibleAds.current) {
      if (!nowVisible.has(id)) noteAdHidden(id);
    }
    visibleAds.current = nowVisible;

    // An article that has left the screen: its dwell is now known.
    for (const [id, at] of shownAt.current) {
      if (nowVisibleArticles.has(id)) continue;
      const card = visibleArticles.current.get(id);
      if (card) noteRead(card, Date.now() - at);
      shownAt.current.delete(id);
      visibleArticles.current.delete(id);
    }
  }).current;

  const refreshControl = useMemo(
    () => (
      <RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={theme.textSecondary} />
    ),
    [refreshing, refresh, theme.textSecondary],
  );

  const banner =
    cards && cards.length > 0
      ? error?.kind === 'offline'
        ? // Deliberately not "you are offline": the same failure happens when
          // the reader has full signal and the server is unreachable, and
          // telling someone with four bars that they are offline reads as a
          // broken app rather than a broken connection.
          labelLang === 'ne'
          ? 'सर्भरसँग जोड्न सकिएन। सुरक्षित समाचार देखाइँदै।'
          : 'Could not reach the server. Showing saved stories.'
        : error
          ? failureText(error.kind, labelLang === 'ne' ? 'ne' : 'en')
          : fromCache
            ? labelLang === 'ne'
              ? 'सुरक्षित प्रतिलिपि देखाइँदै…'
              : 'Showing saved copy…'
            : null
      : null;

  if (status === 'loading' && !cards) {
    return <CardSkeleton theme={theme} height={height} />;
  }

  if (!cards || cards.length === 0) {
    return (
      <View style={styles.empty}>
        <Text style={[styles.emptyTitle, { color: theme.textPrimary }]}>
          {error
            ? labelLang === 'ne'
              ? 'समाचार ल्याउन सकिएन'
              : 'Could not load stories'
            : labelLang === 'ne'
              ? 'यहाँ केही छैन'
              : 'Nothing here yet'}
        </Text>
        <Text style={[styles.emptyBody, { color: theme.textSecondary }]}>
          {(error ? failureText(error.kind, labelLang === 'ne' ? 'ne' : 'en') : null) ??
            (labelLang === 'ne'
              ? 'यो श्रेणीमा अहिले कुनै समाचार छैन।'
              : 'This category has no stories right now.')}
        </Text>
        <Pressable style={[styles.retry, { borderColor: theme.divider }]} onPress={reload}>
          <Text style={{ color: theme.accent, fontWeight: '600' }}>
            {labelLang === 'ne' ? 'पुनः प्रयास' : 'Try again'}
          </Text>
        </Pressable>
      </View>
    );
  }

  return (
    <View style={styles.fill}>
      {/* One swipe = one card. `disableIntervalMomentum` is what enforces it:
       * pagingEnabled and snapToInterval only decide where a scroll RESTS, so
       * without it a fling keeps its momentum and travels several cards. */}
      <FlatList
        ref={listRef}
        data={cards}
        keyExtractor={keyExtractor}
        renderItem={renderItem}
        showsVerticalScrollIndicator={false}
        snapToInterval={height}
        snapToAlignment="start"
        disableIntervalMomentum
        decelerationRate="fast"
        getItemLayout={getItemLayout}
        viewabilityConfig={VIEWABILITY}
        onViewableItemsChanged={onViewableItemsChanged}
        onMomentumScrollEnd={onScrollSettled}
        onScrollEndDrag={onScrollSettled}
        onEndReached={onEndReached}
        onEndReachedThreshold={0.5}
        refreshControl={refreshControl}
        /* Cards are full-screen, so the defaults (10 initial, window of 21) mount
         * roughly twenty screens of content per category — multiplied by every
         * mounted category. These keep one screen either side ready and no more,
         * which is what the snap interval actually needs. */
        initialNumToRender={2}
        maxToRenderPerBatch={2}
        updateCellsBatchingPeriod={60}
        windowSize={3}
        /* Android only: detaches views scrolled out of the window, which is the
         * single biggest win on the entry-level devices this app targets. */
        removeClippedSubviews={Platform.OS === 'android'}
      />

      {/*
        * Floats over the top of the card rather than sitting above the list.
        * In the flow it made the list shorter than its pages, so while it
        * showed, the bottom of every card was cut off and each snap landed a
        * banner's height out. Clear of the corners, where the card keeps its
        * menu button, and it takes no touches.
        */}
      {banner && (
        <View style={styles.bannerWrap} pointerEvents="none">
          <View style={[styles.banner, { backgroundColor: theme.surfaceRaised, borderColor: theme.divider }]}>
            <Text style={[styles.bannerText, { color: theme.textSecondary }]} numberOfLines={2}>
              {banner}
            </Text>
          </View>
        </View>
      )}
    </View>
  );
}

/**
 * Memoised because the feed screen re-renders every category on each swipe.
 * Without this, moving from नेपाल to राजनीति re-renders all seven lists during
 * the settle animation, and the reader feels it as a hitch on arrival.
 *
 * Only `active` differs between renders for the two pages involved, and the
 * list props above are stable, so a re-render costs almost nothing.
 */
export const CategoryFeed = memo(CategoryFeedInner);

const styles = StyleSheet.create({
  fill: { flex: 1 },
  bannerWrap: { position: 'absolute', top: 10, left: 56, right: 56, alignItems: 'center' },
  banner: {
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    opacity: 0.96,
  },
  bannerText: { fontSize: textSize(12.5), textAlign: 'center' },
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32 },
  emptyTitle: { fontSize: textSize(17), fontWeight: '600', marginBottom: 6 },
  emptyBody: { fontSize: textSize(14), textAlign: 'center', marginBottom: 18 },
  retry: { paddingHorizontal: 18, paddingVertical: 10, borderRadius: 22, borderWidth: 1 },
});
