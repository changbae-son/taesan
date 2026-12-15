import type { Stock, WatchItem } from '../types';
import { watchState } from './watchStatus';

// ─────────────────────────────────────────────────────────────
// 브라우저 화면 알림 — 목표가 도달 판정 (표시 전용, Firestore에 아무것도 쓰지 않음)
//  · 보유 종목: 다음 매수 차수 기준가 이하 / 다음 매도 차수 목표가 이상
//  · 관심종목: 1차 진입가 이하
//  같은 목표는 하루(한국시간) 1번만 알린다 → key에 날짜 포함
//  텔레그램(서버)과 별개. 앱을 열어 둔 동안 currentPrice 스냅샷이 바뀔 때 판정한다.
// ─────────────────────────────────────────────────────────────

export interface PriceAlertHit {
  key: string; // 중복 방지 키 (날짜|종류|id|차수|가격)
  title: string;
  body: string;
  stockId?: string; // 보유 종목이면 클릭 시 상세로 이동
}

export function kstToday(now: Date = new Date()): string {
  const kst = new Date(now.getTime() + (now.getTimezoneOffset() + 540) * 60000);
  const mm = String(kst.getMonth() + 1).padStart(2, '0');
  const dd = String(kst.getDate()).padStart(2, '0');
  return `${kst.getFullYear()}-${mm}-${dd}`;
}

const won = (n: number) => `${Math.round(n).toLocaleString()}원`;

export function collectPriceAlertHits(stocks: Stock[], watchItems: WatchItem[], today: string): PriceAlertHit[] {
  const hits: PriceAlertHit[] = [];
  const heldNames = new Set<string>();

  for (const s of stocks) {
    if (!s.name || !s.name.trim()) continue;
    if ((s.totalQuantity || 0) <= 0) continue; // 보유 중인 종목만
    heldNames.add(s.name);
    const cur = Number(s.currentPrice) || 0;
    if (cur <= 0) continue;

    // 다음 매수 차수 (종목 상세 '오늘 할 일'과 같은 기준: 첫 미체결 차수)
    const nextBuy = (s.buyPlans || []).find((b) => !b.filled);
    if (nextBuy && nextBuy.price > 0 && cur <= nextBuy.price) {
      hits.push({
        key: `${today}|buy|${s.id}|${nextBuy.level}|${nextBuy.price}`,
        title: `${s.name} ${nextBuy.level}차 매수 기준가 도달`,
        body: `현재가 ${won(cur)} · 기준가 ${won(nextBuy.price)}\n첫 양봉 확인 후 종가 매수`,
        stockId: s.id,
      });
    }

    // 다음 매도 차수 (첫 미체결 수익 매도)
    const nextSell = (s.sellPlans || []).find((p) => !p.filled);
    if (nextSell && nextSell.price > 0 && cur >= nextSell.price) {
      hits.push({
        key: `${today}|sell|${s.id}|${nextSell.percent}|${nextSell.price}`,
        title: `${s.name} +${nextSell.percent}% 매도 목표가 도달`,
        body: `현재가 ${won(cur)} · 목표가 ${won(nextSell.price)}`,
        stockId: s.id,
      });
    }
  }

  for (const w of watchItems) {
    if (!w.name || w.status === 'bought' || heldNames.has(w.name)) continue;
    const st = watchState(w);
    if (!st.reached || st.target <= 0) continue;
    hits.push({
      key: `${today}|watch|${w.id}|${st.target}`,
      title: `관심종목 ${w.name} 1차 진입가 도달`,
      body: `현재가 ${won(Number(w.currentPrice) || 0)} · 진입가 ${won(st.target)}\n첫 양봉 확인 후 종가 매수`,
    });
  }

  return hits;
}
