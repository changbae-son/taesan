import type { Trade, Stock } from '../types';

// ─────────────────────────────────────────────────────────────
// 매매 기록 원장 — 실현손익 계산의 단일 기준 (매매일지 · 통계 공용)
//  · 종목별로 시간순 누적 평단(이동평균)을 따라가며 매도 시점 평단으로 손익 계산
//  · 매수 기록이 부족하면 종목 평단(stock.avgPrice)으로 추정 (isEstimated)
//  · applyFees=true 이면 매도금액 × 0.195% (거래세 0.18% + 수수료 0.015%) 차감
// ─────────────────────────────────────────────────────────────

export interface TradeContext {
  planLevel: number;       // buyPlans/sellPlans 차수 (계획 차수 - 날짜 그룹 기준)
  tradeOrder: number;      // 종목의 N번째 매수/매도 거래 (참고용)
  exceedsPlan: boolean;    // 계획 차수 초과 (예: 6번째 날짜인데 계획은 5차까지)
  qtyBefore: number;
  qtyAfter: number;
  avgBefore: number;
  avgAfter: number;
  realizedPnL?: number;    // 매도 시 실현 손익 (수수료/세금 차감 포함)
  pnlPercent?: number;     // 매도 시 수익률
  fees?: number;           // 매도 시 차감된 수수료/세금
  isEstimated?: boolean;   // 매수 이력 부족으로 stock.avgPrice 사용한 추정값
  estimatedReason?: string; // 추정 사유
  isKiwoom: boolean;
  // Fix 4: 계획가 대비
  planPrice?: number;      // 매칭된 계획 차수의 가격
  planGap?: number;        // (실제가 - 계획가) / 계획가 * 100
  // Fix 2: 검증 - 종목 단위로 묶음
  stockVerifyStatus?: 'match' | 'mismatch' | 'estimated' | 'no-stock';
}

export interface StockVerification {
  stockName: string;
  hasStock: boolean;
  expectedQty: number;     // stock.totalQuantity
  computedQty: number;     // trades 기반 누적
  qtyMatch: boolean;
  expectedAvg: number;     // stock.avgPrice
  computedAvg: number;     // trades 기반 누적
  avgMatch: boolean;
  qtyDiff: number;
  avgDiffPct: number;
  hasEstimated: boolean;
  status: 'match' | 'mismatch' | 'estimated' | 'no-stock';
  mismatchReason?: 'qty' | 'avg' | 'both';   // 불일치 원인 분류
  missingBuyQty?: number;                     // 매도 시 매수 이력 부족 수량
}

// 한국 주식 매도 비용: 거래세 0.18% + 증권사 수수료 약 0.015% = 약 0.195%
export const FEE_RATE = 0.00195;
const QTY_TOLERANCE = 0;        // 수량은 정확 일치 요구
const AVG_TOLERANCE_PCT = 1;    // 평단은 1% 이내 오차 허용

// ── 트레이드별 문맥 계산 ─────────────────────────────────────
// 종목별로 시간순 정렬 후 누적 평단/보유/손익 계산
// 차수는 buyPlans/sellPlans와 날짜 그룹으로 매칭 (StockDetail과 동일 로직)
export function computeContexts(
  trades: Trade[],
  stocks: Stock[],
  applyFees: boolean,
): { contexts: Map<string, TradeContext>; verifications: Map<string, StockVerification> } {
  const map = new Map<string, TradeContext>();
  const verifications = new Map<string, StockVerification>();
  const byStock: Record<string, Trade[]> = {};

  for (const t of trades) {
    if (!byStock[t.stockName]) byStock[t.stockName] = [];
    byStock[t.stockName].push(t);
  }

  Object.entries(byStock).forEach(([stockName, list]) => {
    const stock = stocks.find((s) => s.name === stockName);
    const stockAvg = stock?.avgPrice || 0;
    const buyPlans = stock?.buyPlans || [];
    const sellPlans = stock?.sellPlans || [];

    // 시간순 (오래된 것 → 최신)
    const sorted = [...list].sort((a, b) => {
      if (a.date !== b.date) return a.date.localeCompare(b.date);
      return (a.createdAt || 0) - (b.createdAt || 0);
    });

    // 차수 매칭: StockDetail과 동일하게 날짜별 그룹 기준
    // 같은 날 매수는 같은 차수, 새 날짜는 다음 차수
    const buyDateOrder: string[] = [];
    const sellDateOrder: string[] = [];
    sorted.forEach((t) => {
      if (t.type === 'buy' && !buyDateOrder.includes(t.date)) buyDateOrder.push(t.date);
      if (t.type === 'sell' && !sellDateOrder.includes(t.date)) sellDateOrder.push(t.date);
    });
    const dateToBuyPlanLevel: Record<string, number> = {};
    buyDateOrder.forEach((d, i) => (dateToBuyPlanLevel[d] = i + 1));
    const dateToSellPlanLevel: Record<string, number> = {};
    sellDateOrder.forEach((d, i) => (dateToSellPlanLevel[d] = i + 1));

    let avg = 0;
    let qty = 0;
    let buyCount = 0;
    let sellCount = 0;
    let stockHasEstimated = false;
    let totalMissingBuyQty = 0;  // 매도 시 매수 이력 부족 누적량

    for (const t of sorted) {
      const isKiwoom = t.id.startsWith('trade_kiwoom_');
      if (t.type === 'buy') {
        buyCount += 1;
        const prevAvg = avg;
        const prevQty = qty;
        const newQty = qty + t.quantity;
        const newAvg = newQty > 0 ? (avg * qty + t.price * t.quantity) / newQty : 0;
        avg = newAvg;
        qty = newQty;

        // 차수 매칭 (날짜 그룹 기준)
        const planLevel = dateToBuyPlanLevel[t.date] || 0;
        const exceedsPlan = buyPlans.length > 0 && planLevel > buyPlans.length;
        const matchedPlan = !exceedsPlan && planLevel > 0 ? buyPlans[planLevel - 1] : undefined;
        const planPrice = matchedPlan?.price;
        const planGap = planPrice && planPrice > 0
          ? ((t.price - planPrice) / planPrice) * 100
          : undefined;

        map.set(t.id, {
          planLevel,
          tradeOrder: buyCount,
          exceedsPlan,
          qtyBefore: prevQty,
          qtyAfter: qty,
          avgBefore: prevAvg,
          avgAfter: avg,
          planPrice,
          planGap,
          isKiwoom,
        });
      } else if (t.type === 'sell') {
        sellCount += 1;
        const prevQty = qty;
        const prevAvg = avg;

        // 평단 결정: 매수 이력이 충분하면 자체 계산 평단, 부족하면 stock.avgPrice
        let useAvg: number;
        let isEstimated = false;
        let estimatedReason: string | undefined;
        let pnl: number | undefined;
        let pnlPct: number | undefined;
        let fees: number | undefined;

        const fullCost = t.price * t.quantity;
        const calcFees = applyFees ? fullCost * FEE_RATE : 0;

        if (qty >= t.quantity && avg > 0) {
          // 매수 이력 충분 — 자체 계산 평단 사용
          useAvg = avg;
          pnl = (t.price - useAvg) * t.quantity - calcFees;
          pnlPct = ((t.price - useAvg) / useAvg) * 100;
          fees = applyFees ? calcFees : undefined;
        } else if (qty > 0 && avg > 0) {
          // 매수 이력 일부 있음 — 부분 추정 (보유분은 실제 평단, 초과분은 종목 평단)
          const knownPnl = (t.price - avg) * qty - (applyFees ? t.price * qty * FEE_RATE : 0);
          const shortQty = t.quantity - qty;
          const fallbackAvg = stockAvg > 0 ? stockAvg : avg;
          const unknownPnl = (t.price - fallbackAvg) * shortQty - (applyFees ? t.price * shortQty * FEE_RATE : 0);
          useAvg = avg;
          pnl = knownPnl + unknownPnl;
          pnlPct = ((t.price - avg) / avg) * 100;  // 알려진 평단 기준
          fees = applyFees ? calcFees : undefined;
          isEstimated = true;
          stockHasEstimated = true;
          totalMissingBuyQty += shortQty;
          estimatedReason = `매수 이력 부족(보유 ${qty}주 / 매도 ${t.quantity}주) — 초과분 ${shortQty}주는 종목 평단 사용`;
        } else if (stockAvg > 0) {
          // 매수 이력 전무 — stock.avgPrice 전체 사용
          useAvg = stockAvg;
          isEstimated = true;
          stockHasEstimated = true;
          totalMissingBuyQty += t.quantity;
          estimatedReason = `매수 기록 없음 — 종목 평단(${stockAvg.toLocaleString()}원) 사용`;
          pnl = (t.price - useAvg) * t.quantity - calcFees;
          pnlPct = ((t.price - useAvg) / useAvg) * 100;
          fees = applyFees ? calcFees : undefined;
        } else {
          useAvg = 0;
          isEstimated = true;
          stockHasEstimated = true;
          totalMissingBuyQty += t.quantity;
          estimatedReason = '평단 데이터 없음 — 손익 계산 불가';
          pnl = undefined;
          pnlPct = undefined;
        }

        qty = Math.max(0, qty - t.quantity);

        // 매도 차수 매칭
        const planLevel = dateToSellPlanLevel[t.date] || 0;
        const exceedsPlan = sellPlans.length > 0 && planLevel > sellPlans.length;
        const matchedPlan = !exceedsPlan && planLevel > 0 ? sellPlans[planLevel - 1] : undefined;
        const planPrice = matchedPlan?.price;
        const planGap = planPrice && planPrice > 0
          ? ((t.price - planPrice) / planPrice) * 100
          : undefined;

        map.set(t.id, {
          planLevel,
          tradeOrder: sellCount,
          exceedsPlan,
          qtyBefore: prevQty,
          qtyAfter: qty,
          avgBefore: prevAvg,
          avgAfter: prevAvg,
          realizedPnL: pnl,
          pnlPercent: pnlPct,
          fees,
          isEstimated,
          estimatedReason,
          planPrice,
          planGap,
          isKiwoom,
        });
        void useAvg;
      } else {
        map.set(t.id, {
          planLevel: 0,
          tradeOrder: 0,
          exceedsPlan: false,
          qtyBefore: qty,
          qtyAfter: qty,
          avgBefore: avg,
          avgAfter: avg,
          isKiwoom,
        });
      }
    }

    // ── 검증: trades 누적 vs stock 실제값 ─────────────────────
    const expectedQty = stock?.totalQuantity || 0;
    const expectedAvg = stock?.avgPrice || 0;
    const qtyDiff = qty - expectedQty;
    const avgDiffPct = expectedAvg > 0 && expectedQty > 0
      ? Math.abs((avg - expectedAvg) / expectedAvg) * 100
      : 0;
    const qtyMatch = Math.abs(qtyDiff) <= QTY_TOLERANCE;
    // 완전 매도(expectedQty=0)이면 평단 검증 생략 — stock.avgPrice는 잔고 없을 때 의미 없음
    const avgMatch = expectedQty === 0
      ? true
      : expectedAvg > 0
        ? avgDiffPct <= AVG_TOLERANCE_PCT
        : true;
    let mismatchReason: StockVerification['mismatchReason'];
    if (!qtyMatch && !avgMatch) mismatchReason = 'both';
    else if (!qtyMatch) mismatchReason = 'qty';
    else if (!avgMatch) mismatchReason = 'avg';
    let status: StockVerification['status'];
    if (!stock) status = 'no-stock';
    else if (stockHasEstimated) status = 'estimated';
    else if (qtyMatch && avgMatch) status = 'match';
    else status = 'mismatch';

    const verification: StockVerification = {
      stockName,
      hasStock: !!stock,
      expectedQty,
      computedQty: qty,
      qtyMatch,
      expectedAvg,
      computedAvg: avg,
      avgMatch,
      qtyDiff,
      avgDiffPct,
      hasEstimated: stockHasEstimated,
      status,
      mismatchReason,
      missingBuyQty: totalMissingBuyQty > 0 ? totalMissingBuyQty : undefined,
    };
    verifications.set(stockName, verification);

    // 트레이드 컨텍스트에도 검증 상태 주입
    sorted.forEach((t) => {
      const ctx = map.get(t.id);
      if (ctx) ctx.stockVerifyStatus = status;
    });
  });

  return { contexts: map, verifications };
}
