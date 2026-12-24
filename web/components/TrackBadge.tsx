import type { SearchTrack } from '../../src/domain.ts';

export function TrackBadge({ track }: { track: SearchTrack }) {
  const [label, tone] = !track.enabled ? ['Paused', ''] : track.approved ? ['Approved', 'approved'] : ['Draft', 'draft'];
  return <span className={`badge ${tone}`}>{label}</span>;
}
