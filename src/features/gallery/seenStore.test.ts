import { setActiveProfileScope } from '@/lib/profileScope';

import { makeItem } from './items.testutil';
import {
  clearSeen,
  clearSeenForProfile,
  flushSeen,
  hideSeen,
  markSeen,
  MAX_SEEN,
  mediaKey,
  migrateLegacySeenToProfile,
  resetSeenForTest,
  seenAt,
  seenCount,
} from './seenStore';

const tumblrUrl = (hash: string, size = 's640x960') =>
  `https://64.media.tumblr.com/${hash}/9d3149ff778d1851-6e/${size}/724771fdfb.jpg`;

const withUrl = (id: string, url: string) =>
  makeItem({ id, variants: [{ url, width: 640, height: 960 }] });

beforeEach(() => {
  setActiveProfileScope(null);
  clearSeen();
  clearSeenForProfile('profile-a');
  clearSeenForProfile('profile-b');
  resetSeenForTest();
});

afterEach(() => {
  setActiveProfileScope(null);
});

describe('mediaKey', () => {
  it('is the same for every size and every reblog of a Tumblr image', () => {
    const a = withUrl('1:0', tumblrUrl('007710edf49079c3cdca83309e37bea2'));
    const b = withUrl('2:0', tumblrUrl('007710edf49079c3cdca83309e37bea2', 's1280x1920'));
    expect(mediaKey(a)).toBe(mediaKey(b));
    expect(mediaKey(a)).not.toBe(mediaKey(withUrl('1:1', tumblrUrl('0341fb8aec363c132800c60c'))));
  });

  it('falls back to the file name without size suffix', () => {
    const a = withUrl('1:0', 'https://va.media.tumblr.com/tumblr_abc123_720.mp4');
    const b = withUrl('2:0', 'https://va.media.tumblr.com/tumblr_abc123_480.mp4');
    expect(mediaKey(a)).toBe(mediaKey(b));
  });
});

describe('seen history', () => {
  it('hides media seen before the cut-off and repeats within the list', () => {
    const old = withUrl('1:0', tumblrUrl('aaaaaaaaaaaaaaaaaaaa'));
    const fresh = withUrl('2:0', tumblrUrl('bbbbbbbbbbbbbbbbbbbb'));
    const reblogOfFresh = withUrl('3:0', tumblrUrl('bbbbbbbbbbbbbbbbbbbb'));
    const unseen = withUrl('4:0', tumblrUrl('cccccccccccccccccccc'));
    markSeen([old], 1_000);
    markSeen([fresh], 3_000);
    const kept = hideSeen([old, fresh, reblogOfFresh, unseen], 2_000);
    expect(kept.map((i) => i.id)).toEqual(['2:0', '4:0']);
  });

  it('persists across restarts and can be cleared', () => {
    const item = withUrl('1:0', tumblrUrl('dddddddddddddddddddd'));
    markSeen([item], 5_000);
    flushSeen();
    resetSeenForTest();
    expect(seenAt(mediaKey(item))).toBe(5_000);
    clearSeen();
    expect(seenCount()).toBe(0);
  });

  it('drops the oldest entries beyond MAX_SEEN', () => {
    const items = Array.from({ length: MAX_SEEN + 5 }, (_, i) =>
      withUrl(`${i}:0`, tumblrUrl(i.toString(16).padStart(20, '0'))),
    );
    markSeen(items, 1);
    flushSeen();
    expect(seenCount()).toBe(MAX_SEEN);
    expect(seenAt(mediaKey(items[0]!))).toBeUndefined();
    expect(seenAt(mediaKey(items.at(-1)!))).toBe(1);
  });

  it('keeps distinct non-Tumblr posters apart', () => {
    const a = withUrl('1:0', 'https://i.ytimg.com/vi/abc/hqdefault.jpg');
    const b = withUrl('2:0', 'https://i.ytimg.com/vi/xyz/hqdefault.jpg');
    expect(mediaKey(a)).not.toBe(mediaKey(b));
  });

  it('isolates seen history per profile and flushes pending writes on switch', () => {
    const itemA = withUrl('1:0', tumblrUrl('aaaaaaaaaaaaaaaaaaaa'));
    const itemB = withUrl('2:0', tumblrUrl('bbbbbbbbbbbbbbbbbbbb'));

    setActiveProfileScope('profile-a');
    markSeen([itemA], 1_000);
    // Switch without calling flushSeen() manually: pending timer flushes to profile-a.
    setActiveProfileScope('profile-b');
    expect(seenCount()).toBe(0);
    expect(seenAt(mediaKey(itemA))).toBeUndefined();

    markSeen([itemB], 2_000);
    setActiveProfileScope('profile-a');
    expect(seenAt(mediaKey(itemA))).toBe(1_000);
    expect(seenAt(mediaKey(itemB))).toBeUndefined();

    clearSeenForProfile('profile-b');
    setActiveProfileScope('profile-b');
    expect(seenCount()).toBe(0);
    setActiveProfileScope('profile-a');
    expect(seenAt(mediaKey(itemA))).toBe(1_000);
  });

  it('migrates legacy guest seen history to a profile once', () => {
    const item = withUrl('1:0', tumblrUrl('eeeeeeeeeeeeeeeeeeee'));
    markSeen([item], 4_000);
    migrateLegacySeenToProfile('profile-a');

    expect(seenCount()).toBe(0);
    setActiveProfileScope('profile-a');
    expect(seenAt(mediaKey(item))).toBe(4_000);
  });
});
