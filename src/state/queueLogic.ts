import type { QueueItem, RepeatMode, SleepTimerState, Track } from '../shared/types.ts';

let queueSeq = 0;

export function createQueueItem(track: Track): QueueItem {
  queueSeq += 1;
  return {
    ...track,
    queueId: `${track.videoId}-${Date.now().toString(36)}-${queueSeq}`,
  };
}

export function insertNext(
  queue: QueueItem[],
  currentIndex: number,
  track: Track,
): { queue: QueueItem[]; currentIndex: number } {
  const item = createQueueItem(track);
  if (queue.length === 0 || currentIndex < 0) {
    return { queue: [item, ...queue], currentIndex: queue.length === 0 ? 0 : currentIndex };
  }
  const insertAt = Math.min(queue.length, currentIndex + 1);
  const nextQueue = [...queue.slice(0, insertAt), item, ...queue.slice(insertAt)];
  return { queue: nextQueue, currentIndex };
}

export function moveQueueItem(
  queue: QueueItem[],
  currentIndex: number,
  fromIndex: number,
  toIndex: number,
): { queue: QueueItem[]; currentIndex: number } {
  if (
    fromIndex === toIndex ||
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= queue.length ||
    toIndex >= queue.length
  ) {
    return { queue, currentIndex };
  }
  const nextQueue = [...queue];
  const [moved] = nextQueue.splice(fromIndex, 1);
  if (!moved) return { queue, currentIndex };
  nextQueue.splice(toIndex, 0, moved);

  let nextCurrent = currentIndex;
  if (currentIndex === fromIndex) {
    nextCurrent = toIndex;
  } else if (fromIndex < currentIndex && toIndex >= currentIndex) {
    nextCurrent = currentIndex - 1;
  } else if (fromIndex > currentIndex && toIndex <= currentIndex) {
    nextCurrent = currentIndex + 1;
  }

  return { queue: nextQueue, currentIndex: nextCurrent };
}

export function removeQueueItem(
  queue: QueueItem[],
  currentIndex: number,
  removeIndex: number,
): { queue: QueueItem[]; currentIndex: number; removedCurrent: boolean } {
  if (removeIndex < 0 || removeIndex >= queue.length) {
    return { queue, currentIndex, removedCurrent: false };
  }
  const nextQueue = queue.filter((_, i) => i !== removeIndex);
  if (nextQueue.length === 0) {
    return { queue: [], currentIndex: -1, removedCurrent: removeIndex === currentIndex };
  }
  if (removeIndex < currentIndex) {
    return { queue: nextQueue, currentIndex: currentIndex - 1, removedCurrent: false };
  }
  if (removeIndex === currentIndex) {
    return {
      queue: nextQueue,
      currentIndex: Math.min(currentIndex, nextQueue.length - 1),
      removedCurrent: true,
    };
  }
  return { queue: nextQueue, currentIndex, removedCurrent: false };
}

/**
 * Fisher-Yates shuffle that places currentIndex first to protect active playback cursor.
 */
export function buildShuffleOrder(
  length: number,
  currentIndex: number,
  rng: () => number = Math.random,
): number[] {
  if (length <= 0) return [];
  const rest: number[] = [];
  for (let i = 0; i < length; i += 1) {
    if (i !== currentIndex) rest.push(i);
  }
  for (let i = rest.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = rest[i]!;
    rest[i] = rest[j]!;
    rest[j] = tmp;
  }
  if (currentIndex >= 0 && currentIndex < length) {
    return [currentIndex, ...rest];
  }
  return rest;
}

export function getNextIndex(params: {
  length: number;
  currentIndex: number;
  repeat: RepeatMode;
  shuffle: boolean;
  shuffleOrder: number[];
  fromEnded?: boolean;
}): number | null {
  const { length, currentIndex, repeat, shuffle, shuffleOrder, fromEnded = false } = params;
  if (length <= 0) return null;

  if (fromEnded && repeat === 'one' && currentIndex >= 0 && currentIndex < length) {
    return currentIndex;
  }

  if (shuffle && shuffleOrder.length === length) {
    const pos = shuffleOrder.indexOf(currentIndex);
    if (pos >= 0 && pos + 1 < shuffleOrder.length) {
      return shuffleOrder[pos + 1] ?? null;
    }
    if (repeat === 'all') {
      return shuffleOrder[0] ?? 0;
    }
    return null;
  }

  if (currentIndex + 1 < length) {
    return currentIndex + 1;
  }
  if (repeat === 'all') {
    return 0;
  }
  return null;
}

export function getPrevIndex(params: {
  length: number;
  currentIndex: number;
  repeat: RepeatMode;
  shuffle: boolean;
  shuffleOrder: number[];
}): number | null {
  const { length, currentIndex, repeat, shuffle, shuffleOrder } = params;
  if (length <= 0) return null;

  if (shuffle && shuffleOrder.length === length) {
    const pos = shuffleOrder.indexOf(currentIndex);
    if (pos > 0) {
      return shuffleOrder[pos - 1] ?? null;
    }
    if (repeat === 'all') {
      return shuffleOrder[shuffleOrder.length - 1] ?? null;
    }
    return shuffleOrder[0] ?? 0;
  }

  if (currentIndex > 0) {
    return currentIndex - 1;
  }
  if (repeat === 'all') {
    return length - 1;
  }
  return 0;
}

export function computeSleepRemainingMs(timer: SleepTimerState, nowMs = Date.now()): number | null {
  if (timer.mode !== 'countdown' || timer.endsAtMs === null) return null;
  return Math.max(0, timer.endsAtMs - nowMs);
}
