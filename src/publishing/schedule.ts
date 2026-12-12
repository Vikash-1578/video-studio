import type { ChannelProfile } from '../channel/profile.js';

/** Offset in minutes of `timeZone` from UTC at `date` (e.g. -300 for New York in winter). */
function zoneOffsetMinutes(date: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(date);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  return Math.round((asUtc - date.getTime()) / 60000);
}

/**
 * The next fixed upload slot (in the channel's audience time zone) after `from`,
 * as a UTC ISO string for YouTube's `status.publishAt`. One consistent slot,
 * instead of uploads scattered across the day.
 */
export function nextPublishSlot(
  profile: Pick<ChannelProfile, 'publish_slot'>,
  kind: 'long' | 'short',
  from: Date = new Date(),
  minLeadMinutes = 60,
): string {
  const { timezone } = profile.publish_slot;
  const local = kind === 'long' ? profile.publish_slot.long_form_local_time : profile.publish_slot.shorts_local_time;
  const [hh, mm] = local.split(':').map(Number);
  const earliest = from.getTime() + minLeadMinutes * 60000;

  for (let dayOffset = 0; dayOffset < 3; dayOffset += 1) {
    const probe = new Date(from.getTime() + dayOffset * 86400000);
    const ymd = new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(probe); // YYYY-MM-DD
    const [y, m, d] = ymd.split('-').map(Number);
    const guess = Date.UTC(y, m - 1, d, hh, mm);
    const slot = guess - zoneOffsetMinutes(new Date(guess), timezone) * 60000;
    if (slot >= earliest) return new Date(slot).toISOString();
  }
  throw new Error('Could not find a publish slot.');
}
