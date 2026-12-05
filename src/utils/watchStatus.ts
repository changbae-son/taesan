import type { WatchItem } from '../types';

// ─────────────────────────────────────────────────────────────
// 관심종목 화면 상태 (표시 전용 — 서버 status는 바꾸지 않음)
//  서버: ready = 진입가 이하 + 양봉, approaching = −40%~ (진입가 이하 음봉 포함)
//  화면: 진입가 이하 음봉을 "양봉 대기"로 분리해 4단계로 보여준다
// ─────────────────────────────────────────────────────────────

export type WatchGroup = 'ready' | 'waiting' | 'approaching' | 'watching';

export interface WatchState {
  group: WatchGroup;
  hasPrice: boolean;
  target: number; // 1차 진입가
  drop: number; // 최고점 대비 % (음수)
  candle: number | null; // 시가 대비 %
  reached: boolean;
}

export function watchState(item: WatchItem): WatchState {
  const cur = Number(item.currentPrice) || 0;
  const peak = Number(item.peakPrice) || 0;
  const tp = Number(item.targetPercent) || -50;
  const target = Math.round(peak * (1 + tp / 100));
  const hasPrice = cur > 0 && peak > 0;
  const drop = hasPrice ? ((cur - peak) / peak) * 100 : 0;
  const candle = item.openPrice > 0 && cur > 0 ? ((cur - item.openPrice) / item.openPrice) * 100 : null;
  const reached = hasPrice && cur <= target;
  const yang = candle !== null && candle > 0;
  const group: WatchGroup = item.status === 'ready' || (reached && yang) ? 'ready'
    : reached ? 'waiting'
    : item.status === 'approaching' || (hasPrice && drop <= tp * 0.8) ? 'approaching'
    : 'watching';
  return { group, hasPrice, target, drop, candle, reached };
}

export function watchCounts(items: WatchItem[]): Record<WatchGroup, number> {
  const c: Record<WatchGroup, number> = { ready: 0, waiting: 0, approaching: 0, watching: 0 };
  items.forEach((it) => { c[watchState(it).group]++; });
  return c;
}

// 장 상태 (한국시간 기준, 정규장 09:00–15:30)
export function marketStatus(now: Date): { label: string; sub: string; live: boolean } {
  const kst = new Date(now.getTime() + (now.getTimezoneOffset() + 540) * 60000);
  const day = kst.getDay();
  const mins = kst.getHours() * 60 + kst.getMinutes();
  if (day === 0 || day === 6) return { label: '휴장', sub: '주말', live: false };
  if (mins < 9 * 60) return { label: '장 시작 전', sub: '09:00 개장', live: false };
  if (mins < 15 * 60 + 30) {
    const left = 15 * 60 + 30 - mins;
    return { label: '장중', sub: left <= 60 ? `마감 ${left}분 전` : `마감 ${Math.floor(left / 60)}시간 ${left % 60}분 전`, live: true };
  }
  return { label: '장 마감', sub: '15:30 종료', live: false };
}
