export const MAX_REPLAYS_PER_HOST = 10;

export function readReplayRetention(value) {
  // Collectors predating this field retained two archives per host for seven days.
  if (value === undefined) return { maxPerHost: 2, maxAgeDays: 7 };
  if (!Number.isInteger(value?.maxPerHost) || value.maxPerHost < 1 || value.maxPerHost > MAX_REPLAYS_PER_HOST
      || !Number.isFinite(value.maxAgeDays) || value.maxAgeDays <= 0 || value.maxAgeDays > 7) return null;
  return { maxPerHost: value.maxPerHost, maxAgeDays: value.maxAgeDays };
}
