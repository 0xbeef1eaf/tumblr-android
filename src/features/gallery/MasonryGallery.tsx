import {
  FlashList,
  type FlashListRef,
  type ListRenderItemInfo,
  type ViewToken,
} from '@shopify/flash-list';
import { router } from 'expo-router';
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react';
import { RefreshControl, StyleSheet, useWindowDimensions, View } from 'react-native';

import type { GalleryItem } from '@/domain/galleryItem';
import { useSetting } from '@/features/settings/settingsStore';
import { layout, useTheme } from '@/ui/theme';

import { GallerySkeleton } from './GallerySkeleton';
import { GalleryTile } from './GalleryTile';
import {
  columnWidthPx as toColumnWidthPx,
  filterByKind,
  FOOTER_SKELETON_COUNT,
  SKELETON_TILE_COUNT,
  type KindFilter,
} from './layout';
import { QuickActionsSheet } from './QuickActionsSheet';
import { markSeen } from './seenStore';
import { DEFAULT_VIEWER_BUFFER, useViewerReadAhead } from './useViewerReadAhead';
import { GIF_VIEWABILITY, useVisibleGifs } from './useVisibleGifs';
import { useViewerStore } from './viewerStore';

export interface MasonryGalleryProps {
  items: GalleryItem[];
  isLoading: boolean;
  isFetchingNextPage: boolean;
  hasNextPage: boolean;
  onEndReached: () => void;
  onRefresh?: () => void;
  isRefetching?: boolean;
  /** Scrolls with the grid (e.g. a blog header). */
  header?: ReactElement | null;
  /** Shown when loading finished with no (filtered) items. */
  emptyState?: ReactNode;
  kindFilter?: KindFilter;
  /** Adds a Like row to the long-press sheet (WP4). */
  onLike?: (item: GalleryItem) => void;
  /** Like state for the sheet's Like row (optimistic/bookmark aware; see `useIsLiked`). */
  isLiked?: (item: GalleryItem) => boolean;
  /** Items kept loaded ahead of the one shown in the full-screen viewer. */
  viewerBuffer?: number;
  /** Changing this scrolls the grid back to the top (e.g. bumped on every refresh). */
  scrollToTopSignal?: number;
  testID?: string;
}

const half = layout.gutter / 2;
/** Render this many screens ahead (ARCHITECTURE §8). */
export const DRAW_DISTANCE_SCREENS = 3;
/** Ask for the next page two screens before the end (fast flings outrun one screen). */
export const END_REACHED_THRESHOLD = 2;

/** Masonry gallery over FlashList (DESIGN §4/§7, ARCHITECTURE §8). Tap opens `/viewer`. */
export function MasonryGallery({
  items,
  isLoading,
  isFetchingNextPage,
  hasNextPage,
  onEndReached,
  onRefresh,
  isRefetching = false,
  header = null,
  emptyState = null,
  kindFilter = 'all',
  onLike,
  isLiked,
  viewerBuffer = DEFAULT_VIEWER_BUFFER,
  scrollToTopSignal,
  testID = 'masonry-gallery',
}: MasonryGalleryProps) {
  const { colors } = useTheme();
  const columns = useSetting('columns');
  const showBlogName = useSetting('showBlogName');
  const safeMode = useSetting('safeMode');
  const { width, height } = useWindowDimensions();
  const columnWidthPx = toColumnWidthPx(width, columns);
  const source = useId();
  const filtered = useMemo(() => filterByKind(items, kindFilter), [items, kindFilter]);
  const { animating, onViewableItemsChanged: onVisibleGifs } = useVisibleGifs();
  // Ids of the tiles on screen, so a closing viewer only scrolls when its item is off screen.
  const visibleIds = useRef<ReadonlySet<string>>(new Set());
  // Tiles on screen count as seen (Settings → Hide posts you've seen).
  const onViewableItemsChanged = useCallback(
    (info: { viewableItems: ViewToken<GalleryItem>[]; changed: ViewToken<GalleryItem>[] }) => {
      onVisibleGifs(info);
      const visible = info.viewableItems.flatMap((t) => (t.isViewable && t.item ? [t.item] : []));
      visibleIds.current = new Set(visible.map((item) => item.id));
      markSeen(visible);
    },
    [onVisibleGifs],
  );
  const [sheetItem, setSheetItem] = useState<GalleryItem | null>(null);
  const list = useRef<FlashListRef<GalleryItem>>(null);

  useEffect(() => {
    if (scrollToTopSignal) list.current?.scrollToOffset({ offset: 0, animated: true });
  }, [scrollToTopSignal]);

  // Latest paging state for the viewer's load-more callback (read only in event handlers).
  const paging = useRef({ hasNextPage, isFetchingNextPage, onEndReached });
  useEffect(() => {
    paging.current = { hasNextPage, isFetchingNextPage, onEndReached };
  }, [hasNextPage, isFetchingNextPage, onEndReached]);

  const loadMore = useCallback(() => {
    const state = paging.current;
    if (state.hasNextPage && !state.isFetchingNextPage) state.onEndReached();
  }, []);

  // New pages (or a filter change) reach an open viewer that came from this gallery.
  useEffect(() => {
    useViewerStore.getState().syncItems(source, filtered);
  }, [filtered, source]);

  // When a viewer opened here closes (dismissed, or left for a post, blog or its notes),
  // bring the item it last showed into view so going back lands on it.
  const returnTo = useViewerStore((s) => (s.returnTo?.source === source ? s.returnTo : null));
  useEffect(() => {
    if (!returnTo) return;
    useViewerStore.getState().clearReturn();
    if (visibleIds.current.has(returnTo.itemId)) return;
    const index = filtered.findIndex((item) => item.id === returnTo.itemId);
    if (index < 0) return;
    void list.current?.scrollToIndex({ index, animated: false, viewPosition: 0.5 });
  }, [returnTo, filtered]);

  // While that viewer is open, keep `viewerBuffer` items loaded ahead of the current one.
  useViewerReadAhead({
    source,
    itemCount: filtered.length,
    buffer: viewerBuffer,
    hasNextPage,
    isFetchingNextPage,
    loadMore,
  });

  const openViewer = useCallback(
    (_item: GalleryItem, index: number) => {
      useViewerStore.getState().open(filtered, index, { source, onLoadMore: loadMore });
      router.push('/viewer');
    },
    [filtered, source, loadMore],
  );
  const openSheet = useCallback((item: GalleryItem) => setSheetItem(item), []);
  const closeSheet = useCallback(() => setSheetItem(null), []);

  const renderItem = useCallback(
    ({ item, index }: ListRenderItemInfo<GalleryItem>) => (
      <View style={styles.cell}>
        <GalleryTile
          item={item}
          index={index}
          columnWidthPx={columnWidthPx}
          showBlogName={showBlogName}
          safeMode={safeMode}
          animateGifs={animating.has(item.id)}
          onPress={openViewer}
          onLongPress={openSheet}
        />
      </View>
    ),
    [animating, columnWidthPx, openSheet, openViewer, safeMode, showBlogName],
  );

  const handleEndReached = useCallback(() => {
    if (hasNextPage && !isFetchingNextPage && !isLoading) onEndReached();
  }, [hasNextPage, isFetchingNextPage, isLoading, onEndReached]);

  const refreshControl = onRefresh ? (
    <RefreshControl
      refreshing={isRefetching}
      onRefresh={onRefresh}
      tintColor={colors.accent}
      colors={[colors.accent]}
      progressBackgroundColor={colors.surfaceRaised}
    />
  ) : undefined;

  if (isLoading && filtered.length === 0) {
    return (
      <View style={[styles.root, { backgroundColor: colors.background }]} testID={testID}>
        {header}
        <View style={styles.skeletonTop}>
          <GallerySkeleton columns={columns} count={SKELETON_TILE_COUNT} />
        </View>
      </View>
    );
  }

  return (
    <View style={[styles.root, { backgroundColor: colors.background }]} testID={testID}>
      <FlashList
        ref={list}
        data={filtered}
        masonry
        numColumns={columns}
        keyExtractor={keyExtractor}
        renderItem={renderItem}
        extraData={animating}
        drawDistance={height * DRAW_DISTANCE_SCREENS}
        contentContainerStyle={styles.content}
        onEndReached={handleEndReached}
        onEndReachedThreshold={END_REACHED_THRESHOLD}
        onViewableItemsChanged={onViewableItemsChanged}
        viewabilityConfig={GIF_VIEWABILITY}
        refreshControl={refreshControl}
        ListHeaderComponent={header}
        ListEmptyComponent={isLoading ? null : <View testID="gallery-empty">{emptyState}</View>}
        ListFooterComponent={
          isFetchingNextPage ? (
            <View style={styles.footer}>
              <GallerySkeleton
                columns={columns}
                count={FOOTER_SKELETON_COUNT}
                seed={13}
                testID="gallery-footer-skeleton"
              />
            </View>
          ) : null
        }
        testID={`${testID}-list`}
      />
      <QuickActionsSheet item={sheetItem} onClose={closeSheet} onLike={onLike} isLiked={isLiked} />
    </View>
  );
}

function keyExtractor(item: GalleryItem): string {
  return item.id;
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  content: { padding: layout.outerMargin - half },
  cell: { padding: half },
  skeletonTop: { paddingTop: layout.outerMargin - half },
  // The footer skeleton already carries the outer margin; cancel the list padding.
  footer: { marginHorizontal: -(layout.outerMargin - half) },
});
