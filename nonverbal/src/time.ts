let pageId: string | undefined;
/** Only captures from the same page lifetime can share the monotonic media clock. */
export function mediaClockId(): string { return pageId ??= crypto.randomUUID(); }

/** Use a monotonic epoch clock in milliseconds for observations and events. */
export function nowEpochMs(): number {
  return performance.timeOrigin + performance.now();
}
