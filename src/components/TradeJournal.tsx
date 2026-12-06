import { useState, useMemo } from 'react';
import type { Trade, Stock } from '../types';
import styles from './TradeJournal.module.css';

interface Props {
  trades: Trade[];
  stocks: Stock[];
  onAdd: (trade: Omit<Trade, 'id' | 'createdAt'>) => void;
  onUpdate: (trade: Trade) => void;
  onDelete: (id: string) => void;
}

const today = new Date().toISOString().slice(0, 10);

// ── 타입 정의 ────────────────────────────────────────────────
type TypeFilter = 'all' | 'buy' | 'sell' | 'watch';
type PeriodFilter = 'all' | '1m' | '3m' | '6m' | '1y';
type PnLFilter = 'all' | 'profit' | 'loss';

interface TradeContext {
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

interface StockVerification {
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
const FEE_RATE = 0.00195;
const QTY_TOLERANCE = 0;        // 수량은 정확 일치 요구
const AVG_TOLERANCE_PCT = 1;    // 평단은 1% 이내 오차 허용

// ── 트레이드별 문맥 계산 ─────────────────────────────────────
// 종목별로 시간순 정렬 후 누적 평단/보유/손익 계산
// 차수는 buyPlans/sellPlans와 날짜 그룹으로 매칭 (StockDetail과 동일 로직)
function computeContexts(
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

// ── 기간 필터 계산 ────────────────────────────────────────────
function isWithinPeriod(dateStr: string, period: PeriodFilter): boolean {
  if (period === 'all') return true;
  const d = new Date(dateStr);
  const now = new Date();
  const monthsAgo = new Date();
  const m = period === '1m' ? 1 : period === '3m' ? 3 : period === '6m' ? 6 : 12;
  monthsAgo.setMonth(now.getMonth() - m);
  return d >= monthsAgo;
}

// ── 숫자 포맷 ─────────────────────────────────────────────────
function fmt(n: number): string {
  return Math.round(n).toLocaleString('ko-KR');
}
function fmtSigned(n: number): string {
  return (n >= 0 ? '+' : '') + Math.round(n).toLocaleString('ko-KR');
}

// ── 상대 날짜 라벨 (오늘/어제/N일전) ──────────────────────────
function relativeDateLabel(dateStr: string): string | null {
  const d = new Date(dateStr + 'T00:00:00');
  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const diffDays = Math.floor((todayStart.getTime() - d.getTime()) / (1000 * 60 * 60 * 24));
  if (diffDays === 0) return '오늘';
  if (diffDays === 1) return '어제';
  if (diffDays > 0 && diffDays <= 7) return `${diffDays}일 전`;
  if (diffDays < 0) return '미래';
  return null;
}

// ── 월별 집계 ────────────────────────────────────────────────
interface MonthSummary {
  buyCount: number;
  sellCount: number;
  watchCount: number;
  buyAmount: number;
  sellAmount: number;
  realizedPnL: number;
  estimatedPnL: number;       // 추정 매도건의 P&L 합 (전체 P&L에 포함된 값)
  estimatedSellCount: number; // 추정 매도건수
  uncalculatedCount: number;  // 평단 데이터 없어 계산 못한 건수
  totalFees: number;          // 차감된 수수료/세금 합
  winCount: number;
  lossCount: number;
}
function computeMonthSummary(list: Trade[], ctxMap: Map<string, TradeContext>): MonthSummary {
  const s: MonthSummary = {
    buyCount: 0,
    sellCount: 0,
    watchCount: 0,
    buyAmount: 0,
    sellAmount: 0,
    realizedPnL: 0,
    estimatedPnL: 0,
    estimatedSellCount: 0,
    uncalculatedCount: 0,
    totalFees: 0,
    winCount: 0,
    lossCount: 0,
  };
  for (const t of list) {
    const amt = t.price * t.quantity;
    if (t.type === 'buy') {
      s.buyCount += 1;
      s.buyAmount += amt;
    } else if (t.type === 'sell') {
      s.sellCount += 1;
      s.sellAmount += amt;
      const ctx = ctxMap.get(t.id);
      if (ctx?.realizedPnL !== undefined) {
        s.realizedPnL += ctx.realizedPnL;
        if (ctx.realizedPnL >= 0) s.winCount += 1;
        else s.lossCount += 1;
        if (ctx.isEstimated) {
          s.estimatedPnL += ctx.realizedPnL;
          s.estimatedSellCount += 1;
        }
        if (ctx.fees) s.totalFees += ctx.fees;
      } else {
        s.uncalculatedCount += 1;
      }
    } else {
      s.watchCount += 1;
    }
  }
  return s;
}

// ── 태산 체크리스트 템플릿 ───────────────────────────────────
const CHECKLIST_TEMPLATE = [
  '☐ N차 매수가 -10% 터치',
  '☐ 당일 양봉 확인',
  '☐ 거래량 증가',
  '☐ 20/60/120일선 참고',
  '☐ 시장 상황 양호',
].join('\n');

// ── 메인 컴포넌트 ─────────────────────────────────────────────
export default function TradeJournal({
  trades,
  stocks,
  onAdd,
  onUpdate,
  onDelete,
}: Props) {
  const [form, setForm] = useState({
    date: today,
    stockName: '',
    type: 'buy' as 'buy' | 'sell' | 'watch',
    price: 0,
    quantity: 0,
    memo: '',
    tagInput: '',
    isCreditTrade: false,
  });
  const [filterStock, setFilterStock] = useState('');
  const [filterTag, setFilterTag] = useState('');
  const [filterMemo, setFilterMemo] = useState('');
  const [typeFilter, setTypeFilter] = useState<TypeFilter>('all');
  const [periodFilter, setPeriodFilter] = useState<PeriodFilter>('all');
  const [pnlFilter, setPnLFilter] = useState<PnLFilter>('all');
  const [editId, setEditId] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [applyFees, setApplyFees] = useState(true);
  const [showMismatchDetail, setShowMismatchDetail] = useState(false);

  // 계산: 문맥 (평단/보유/손익) — 매수 이력 부족 시 stock.avgPrice fallback
  const { contexts: contextMap, verifications: stockVerifications } = useMemo(
    () => computeContexts(trades, stocks, applyFees),
    [trades, stocks, applyFees],
  );

  // 기존 태그 목록 추출 (자동완성용)
  const allTags = useMemo(() => {
    const counter: Record<string, number> = {};
    trades.forEach((t) => (t.tags || []).forEach((tag) => (counter[tag] = (counter[tag] || 0) + 1)));
    return Object.entries(counter)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10);
  }, [trades]);

  const handleSubmit = () => {
    if (!form.stockName.trim()) return;
    const tags = form.tagInput
      .split(/[\s,]+/)
      .filter((t) => t.startsWith('#'))
      .map((t) => t.replace('#', ''));

    if (editId) {
      const original = trades.find((t) => t.id === editId);
      if (original) {
        onUpdate({
          ...original,
          date: form.date,
          stockName: form.stockName,
          type: form.type,
          price: form.price,
          quantity: form.quantity,
          memo: form.memo,
          tags,
          isCreditTrade: form.isCreditTrade,
        });
      }
      setEditId(null);
    } else {
      onAdd({
        date: form.date,
        stockName: form.stockName,
        type: form.type,
        price: form.price,
        quantity: form.quantity,
        memo: form.memo,
        tags,
        isCreditTrade: form.isCreditTrade,
      });
    }
    setForm({
      date: today,
      stockName: '',
      type: 'buy',
      price: 0,
      quantity: 0,
      memo: '',
      tagInput: '',
      isCreditTrade: false,
    });
    setFormOpen(false);
  };

  const startEdit = (trade: Trade) => {
    setEditId(trade.id);
    setForm({
      date: trade.date,
      stockName: trade.stockName,
      type: trade.type,
      price: trade.price,
      quantity: trade.quantity,
      memo: trade.memo,
      tagInput: (trade.tags || []).map((t) => `#${t}`).join(' '),
      isCreditTrade: trade.isCreditTrade === true,
    });
    setFormOpen(true);
  };

  const cancelEdit = () => {
    setEditId(null);
    setForm({
      date: today,
      stockName: '',
      type: 'buy',
      price: 0,
      quantity: 0,
      memo: '',
      tagInput: '',
      isCreditTrade: false,
    });
    setFormOpen(false);
  };

  const appendTemplate = () => {
    setForm((f) => ({ ...f, memo: f.memo ? f.memo + '\n' + CHECKLIST_TEMPLATE : CHECKLIST_TEMPLATE }));
  };

  const addTagChip = (tag: string) => {
    const current = form.tagInput;
    const has = current.includes(`#${tag}`);
    if (has) return;
    setForm((f) => ({ ...f, tagInput: (f.tagInput ? f.tagInput + ' ' : '') + `#${tag}` }));
  };

  // ── 필터링 ────────────────────────────────────────────────
  let filtered = trades;
  if (typeFilter !== 'all') {
    filtered = filtered.filter((t) => t.type === typeFilter);
  }
  if (periodFilter !== 'all') {
    filtered = filtered.filter((t) => isWithinPeriod(t.date, periodFilter));
  }
  if (filterStock) {
    filtered = filtered.filter((t) => t.stockName.includes(filterStock));
  }
  if (filterTag) {
    const k = filterTag.replace('#', '').toLowerCase();
    filtered = filtered.filter((t) => (t.tags || []).some((tag) => tag.toLowerCase().includes(k)));
  }
  if (filterMemo) {
    const k = filterMemo.toLowerCase();
    filtered = filtered.filter((t) => (t.memo || '').toLowerCase().includes(k));
  }
  if (pnlFilter !== 'all') {
    filtered = filtered.filter((t) => {
      const ctx = contextMap.get(t.id);
      if (!ctx || ctx.realizedPnL === undefined) return false;
      return pnlFilter === 'profit' ? ctx.realizedPnL >= 0 : ctx.realizedPnL < 0;
    });
  }

  // 월별 그룹
  const grouped: Record<string, Trade[]> = {};
  filtered.forEach((t) => {
    const month = t.date.slice(0, 7);
    if (!grouped[month]) grouped[month] = [];
    grouped[month].push(t);
  });

  const typeLabel = { buy: '매수', sell: '매도', watch: '관찰' };

  // 전체 기간 요약 (필터 반영) + 전체 누적 (필터 무관)
  const totalSummary = useMemo(() => {
    return computeMonthSummary(filtered, contextMap);
  }, [filtered, contextMap]);

  const grandTotal = useMemo(() => {
    return computeMonthSummary(trades, contextMap);
  }, [trades, contextMap]);

  // 검증 집계: 종목별 상태 카운트
  const verifySummary = useMemo(() => {
    let match = 0,
      mismatch = 0,
      estimated = 0,
      noStock = 0;
    const mismatchList: StockVerification[] = [];
    stockVerifications.forEach((v) => {
      if (v.status === 'match') match += 1;
      else if (v.status === 'mismatch') {
        mismatch += 1;
        mismatchList.push(v);
      } else if (v.status === 'estimated') estimated += 1;
      else noStock += 1;
    });
    return { match, mismatch, estimated, noStock, mismatchList };
  }, [stockVerifications]);

  const hasActiveFilter =
    typeFilter !== 'all' ||
    periodFilter !== 'all' ||
    pnlFilter !== 'all' ||
    filterStock !== '' ||
    filterTag !== '' ||
    filterMemo !== '';

  const clearFilters = () => {
    setTypeFilter('all');
    setPeriodFilter('all');
    setPnLFilter('all');
    setFilterStock('');
    setFilterTag('');
    setFilterMemo('');
  };

  const winRateOf = (s: MonthSummary) =>
    s.winCount + s.lossCount > 0 ? Math.round((s.winCount / (s.winCount + s.lossCount)) * 100) : null;
  const winRate = winRateOf(totalSummary);
  const tone = (n: number) => (n > 0 ? styles.gain : n < 0 ? styles.loss : '');
  const monthTitle = (m: string) => `${m.slice(0, 4)}년 ${Number(m.slice(5, 7))}월`;
  const dayLabel = (d: string) => `${d.slice(5, 7)}.${d.slice(8, 10)}`;
  const verifyLabel: Record<StockVerification['status'], string> = {
    match: '일치',
    mismatch: '불일치',
    estimated: '추정',
    'no-stock': '미등록',
  };

  return (
    <div className={styles.root}>
      <div className={styles.wrap}>
        {/* 머리말 */}
        <header className={styles.head}>
          <div>
            <h2 className={styles.title}>매매 일지</h2>
            <p className={styles.sub}>키움 체결은 자동으로 기록됩니다 · 메모와 태그로 매매 근거를 남겨 보세요</p>
          </div>
          <button
            type="button"
            className={formOpen ? styles.ghostBtn : styles.primaryBtn}
            onClick={() => (editId ? cancelEdit() : setFormOpen((v) => !v))}
          >
            {formOpen ? (editId ? '편집 취소' : '닫기') : '＋ 새 일지'}
          </button>
        </header>

        {/* 요약 */}
        <section className={styles.kpis}>
          <div className={`${styles.kpi} ${styles.kpiMain}`}>
            <span className={styles.kpiLabel}>
              실현손익
              {hasActiveFilter && <span className={styles.badge}>필터 적용</span>}
              <span className={styles.badge}>{applyFees ? '세금·수수료 차감' : '세전'}</span>
            </span>
            <span className={`${styles.kpiValue} ${tone(totalSummary.realizedPnL)}`}>
              {fmtSigned(totalSummary.realizedPnL)}원
            </span>
            <span className={styles.kpiSub}>
              {hasActiveFilter ? <>전체 누적 {fmtSigned(grandTotal.realizedPnL)}원</> : <>매도 {grandTotal.sellCount}건 기준</>}
              {totalSummary.totalFees > 0 && <> · 비용 {fmt(totalSummary.totalFees)}원</>}
            </span>
          </div>
          <div className={styles.kpi}>
            <span className={styles.kpiLabel}>매도 승률</span>
            <span className={styles.kpiValue}>{winRate === null ? '—' : `${winRate}%`}</span>
            <span className={styles.kpiSub}>
              수익 {totalSummary.winCount} · 손실 {totalSummary.lossCount}
            </span>
          </div>
          <div className={styles.kpi}>
            <span className={styles.kpiLabel}>매수</span>
            <span className={`${styles.kpiValue} ${styles.buy}`}>{totalSummary.buyCount}건</span>
            <span className={styles.kpiSub}>{fmt(totalSummary.buyAmount)}원</span>
          </div>
          <div className={styles.kpi}>
            <span className={styles.kpiLabel}>매도</span>
            <span className={`${styles.kpiValue} ${styles.sell}`}>{totalSummary.sellCount}건</span>
            <span className={styles.kpiSub}>{fmt(totalSummary.sellAmount)}원</span>
          </div>
        </section>

        {/* 기록 점검 */}
        {stockVerifications.size > 0 && (
          <section className={`${styles.check} ${verifySummary.mismatch > 0 ? styles.checkWarn : ''}`}>
            <button
              type="button"
              className={styles.checkHead}
              onClick={() => setShowMismatchDetail((v) => !v)}
              aria-expanded={showMismatchDetail}
            >
              <b>기록 점검</b>
              <span className={styles.checkHint}>일지로 계산한 보유수량·평단이 실제 잔고와 맞는지</span>
              <span className={styles.checkPills}>
                <span className={styles.pillOk}>일치 {verifySummary.match}</span>
                {verifySummary.mismatch > 0 && <span className={styles.pillBad}>불일치 {verifySummary.mismatch}</span>}
                {verifySummary.estimated > 0 && <span className={styles.pillWarn}>추정 {verifySummary.estimated}</span>}
                {verifySummary.noStock > 0 && <span className={styles.pillMuted}>미등록 {verifySummary.noStock}</span>}
              </span>
              <span className={styles.checkToggle}>{showMismatchDetail ? '접기' : '자세히'}</span>
            </button>
            {showMismatchDetail && (
              <div className={styles.checkBody}>
                <p className={styles.checkNote}>
                  불일치: 매수·매도 기록이 빠졌거나 중복됐을 수 있어요 · 추정: 매수 기록이 부족해 종목 평단으로 손익을 계산했어요 · 종목명을 누르면 그 종목 일지만 봅니다
                </p>
                <ul className={styles.checkList}>
                  {[...stockVerifications.values()]
                    .filter((v) => v.status !== 'no-stock' && v.status !== 'match')
                    .sort((a, b) => {
                      const order: Record<string, number> = { mismatch: 0, estimated: 1, match: 2 };
                      return (order[a.status] ?? 3) - (order[b.status] ?? 3);
                    })
                    .map((v) => (
                      <li key={v.stockName}>
                        <span className={v.status === 'mismatch' ? styles.dotBad : styles.dotWarn} aria-hidden />
                        <button
                          type="button"
                          className={styles.linkName}
                          onClick={() => {
                            setFilterStock(v.stockName);
                            setShowMismatchDetail(false);
                          }}
                        >
                          {v.stockName}
                        </button>
                        <span className={styles.checkStatus}>{verifyLabel[v.status]}</span>
                        <span className={styles.checkDetail}>
                          {[
                            !v.qtyMatch ? `수량 일지 ${v.computedQty}주 / 실제 ${v.expectedQty}주` : '',
                            !v.avgMatch && v.expectedQty > 0
                              ? `평단 ${fmt(v.computedAvg)} / 실제 ${fmt(v.expectedAvg)} (${v.avgDiffPct.toFixed(1)}%)`
                              : '',
                            v.missingBuyQty && v.missingBuyQty > 0 ? `매수 기록 ${v.missingBuyQty}주 부족` : '',
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </span>
                      </li>
                    ))}
                </ul>
                {totalSummary.estimatedSellCount > 0 && (
                  <p className={styles.checkNote}>
                    추정으로 계산된 매도 {totalSummary.estimatedSellCount}건 합계 {fmtSigned(totalSummary.estimatedPnL)}원이 실현손익에 포함돼 있어요.
                  </p>
                )}
              </div>
            )}
          </section>
        )}

        {/* 작성/편집 폼 */}
        {formOpen && (
          <section className={styles.formCard}>
            <div className={styles.formHead}>
              <h3>{editId ? '일지 수정' : '새 일지'}</h3>
              <div className={styles.typeSeg} role="group" aria-label="구분">
                {(['buy', 'sell', 'watch'] as const).map((v) => (
                  <button
                    key={v}
                    type="button"
                    aria-pressed={form.type === v}
                    className={form.type === v ? styles[`typeOn_${v}`] : ''}
                    onClick={() => setForm({ ...form, type: v })}
                  >
                    {typeLabel[v]}
                  </button>
                ))}
              </div>
            </div>
            <div className={styles.formGrid}>
              <label>
                <span>날짜</span>
                <input type="date" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} />
              </label>
              <label className={styles.formWide}>
                <span>종목</span>
                <input
                  list="stock-names"
                  value={form.stockName}
                  onChange={(e) => setForm({ ...form, stockName: e.target.value })}
                  placeholder="종목명"
                />
                <datalist id="stock-names">
                  {stocks.map((s) => (
                    <option key={s.id} value={s.name} />
                  ))}
                </datalist>
              </label>
              <label>
                <span>가격</span>
                <input
                  type="number"
                  inputMode="numeric"
                  value={form.price || ''}
                  onChange={(e) => setForm({ ...form, price: Number(e.target.value) })}
                />
              </label>
              <label>
                <span>수량</span>
                <input
                  type="number"
                  inputMode="numeric"
                  value={form.quantity || ''}
                  onChange={(e) => setForm({ ...form, quantity: Number(e.target.value) })}
                />
              </label>
              <div className={styles.formAmount}>
                <span>금액</span>
                <b>{form.price > 0 && form.quantity > 0 ? `${fmt(form.price * form.quantity)}원` : '—'}</b>
              </div>
            </div>

            <label className={styles.formField}>
              <span>태그</span>
              <input
                value={form.tagInput}
                onChange={(e) => setForm({ ...form, tagInput: e.target.value })}
                placeholder="#태산 #대선주"
              />
            </label>
            {allTags.length > 0 && (
              <div className={styles.tagChips}>
                {allTags.map(([tag, count]) => (
                  <button key={tag} type="button" className={styles.tagChip} onClick={() => addTagChip(tag.replace(/^#/, ''))}>
                    #{tag.replace(/^#/, '')} <span>{count}</span>
                  </button>
                ))}
              </div>
            )}

            <label className={styles.formField}>
              <span className={styles.memoHead}>
                메모
                <button type="button" className={styles.textBtn} onClick={appendTemplate}>
                  태산 체크리스트 넣기
                </button>
              </span>
              <textarea
                value={form.memo}
                onChange={(e) => setForm({ ...form, memo: e.target.value })}
                placeholder="매매 근거, 시장 상황 등"
                rows={4}
              />
            </label>

            <div className={styles.formFoot}>
              {(form.type === 'buy' || form.type === 'sell') ? (
                <label className={styles.check2}>
                  <input
                    type="checkbox"
                    checked={form.isCreditTrade}
                    onChange={(e) => setForm({ ...form, isCreditTrade: e.target.checked })}
                  />
                  신용/융자 거래 <span className={styles.muted}>(잔고 합산 때 신용 포지션으로 분리)</span>
                </label>
              ) : <span />}
              <div className={styles.formBtns}>
                <button type="button" className={styles.ghostBtn} onClick={cancelEdit}>취소</button>
                <button type="button" className={styles.primaryBtn} onClick={handleSubmit} disabled={!form.stockName.trim()}>
                  {editId ? '수정 저장' : '일지 저장'}
                </button>
              </div>
            </div>
          </section>
        )}

        {/* 필터 */}
        <section className={styles.toolbar}>
          <div className={styles.searchRow}>
            <input
              className={styles.search}
              placeholder="종목명"
              value={filterStock}
              onChange={(e) => setFilterStock(e.target.value)}
              aria-label="종목명 검색"
            />
            <input
              className={styles.search}
              placeholder="#태그"
              value={filterTag}
              onChange={(e) => setFilterTag(e.target.value)}
              aria-label="태그 검색"
            />
            <input
              className={`${styles.search} ${styles.searchWide}`}
              placeholder="메모 내용 검색"
              value={filterMemo}
              onChange={(e) => setFilterMemo(e.target.value)}
              aria-label="메모 검색"
            />
            {hasActiveFilter && (
              <button type="button" className={styles.textBtn} onClick={clearFilters}>
                필터 초기화
              </button>
            )}
          </div>
          <div className={styles.segRow}>
            <div className={styles.seg} role="group" aria-label="구분">
              {(['all', 'buy', 'sell', 'watch'] as TypeFilter[]).map((v) => (
                <button key={v} type="button" aria-pressed={typeFilter === v} className={typeFilter === v ? styles.segOn : ''} onClick={() => setTypeFilter(v)}>
                  {v === 'all' ? '전체' : typeLabel[v]}
                </button>
              ))}
            </div>
            <div className={styles.seg} role="group" aria-label="기간">
              {([
                ['all', '전체 기간'],
                ['1m', '1개월'],
                ['3m', '3개월'],
                ['6m', '6개월'],
                ['1y', '1년'],
              ] as [PeriodFilter, string][]).map(([v, l]) => (
                <button key={v} type="button" aria-pressed={periodFilter === v} className={periodFilter === v ? styles.segOn : ''} onClick={() => setPeriodFilter(v)}>
                  {l}
                </button>
              ))}
            </div>
            <div className={styles.seg} role="group" aria-label="손익">
              {([
                ['all', '손익 전체'],
                ['profit', '수익'],
                ['loss', '손실'],
              ] as [PnLFilter, string][]).map(([v, l]) => (
                <button key={v} type="button" aria-pressed={pnlFilter === v} className={pnlFilter === v ? styles.segOn : ''} onClick={() => setPnLFilter(v)}>
                  {l}
                </button>
              ))}
            </div>
            <label className={styles.switch} title="거래세 0.18% + 수수료 0.015%">
              <input type="checkbox" checked={applyFees} onChange={(e) => setApplyFees(e.target.checked)} />
              <span className={styles.switchTrack} aria-hidden />
              세금·수수료 차감
            </label>
          </div>
        </section>

        {/* 목록 */}
        {Object.entries(grouped)
          .sort(([a], [b]) => b.localeCompare(a))
          .map(([month, list]) => {
            const ms = computeMonthSummary(list, contextMap);
            const mWin = winRateOf(ms);
            return (
              <section key={month} className={styles.month}>
                <div className={styles.monthHead}>
                  <h3>{monthTitle(month)}</h3>
                  <span className={styles.monthStats}>
                    <span>매수 <b className={styles.buy}>{ms.buyCount}</b></span>
                    <span>매도 <b className={styles.sell}>{ms.sellCount}</b></span>
                    {ms.watchCount > 0 && <span>관찰 <b>{ms.watchCount}</b></span>}
                    {mWin !== null && <span>승률 <b>{mWin}%</b></span>}
                  </span>
                  {ms.sellCount > 0 && (
                    <span className={`${styles.monthPnl} ${tone(ms.realizedPnL)}`}>실현 {fmtSigned(ms.realizedPnL)}원</span>
                  )}
                </div>

                <div className={styles.list}>
                  <div className={styles.listHead} aria-hidden>
                    <span>날짜</span>
                    <span>구분</span>
                    <span>종목</span>
                    <span className={styles.right}>체결</span>
                    <span>계획 대비</span>
                    <span>보유 · 평단</span>
                    <span className={styles.right}>실현손익</span>
                    <span />
                  </div>
                  {list.map((trade) => {
                    const ctx = contextMap.get(trade.id);
                    const stock = stocks.find((st) => st.name === trade.stockName);
                    const verify = stockVerifications.get(trade.stockName);
                    const amount = trade.price * trade.quantity;
                    const relLabel = relativeDateLabel(trade.date);
                    const planGapFavorable =
                      ctx?.planGap !== undefined ? (trade.type === 'buy' ? ctx.planGap <= 0 : ctx.planGap >= 0) : false;
                    const isTrade = trade.type === 'buy' || trade.type === 'sell';
                    const tags = trade.tags || [];
                    return (
                      <article key={trade.id} className={`${styles.row} ${styles[`row_${trade.type}`]}`}>
                        <span className={styles.cDate}>
                          <b>{dayLabel(trade.date)}</b>
                          {relLabel && <span className={styles.rel}>{relLabel}</span>}
                        </span>

                        <span className={styles.cType}>
                          <span className={`${styles.typeBadge} ${styles[`type_${trade.type}`]}`}>{typeLabel[trade.type]}</span>
                          {ctx && ctx.planLevel > 0 && (
                            <span
                              className={`${styles.level} ${ctx.exceedsPlan ? styles.levelOver : ''}`}
                              title={
                                ctx.exceedsPlan
                                  ? `계획 차수 초과 — 거래 ${ctx.tradeOrder}번째, 계획은 ${
                                      trade.type === 'buy' ? stock?.buyPlans?.length : stock?.sellPlans?.length
                                    }차까지`
                                  : `계획 ${ctx.planLevel}차 (거래 ${ctx.tradeOrder}번째)`
                              }
                            >
                              {ctx.exceedsPlan ? `초과` : `${ctx.planLevel}차`}
                            </span>
                          )}
                        </span>

                        <span className={styles.cName}>
                          <button
                            type="button"
                            className={styles.linkName}
                            onClick={() => setFilterStock(trade.stockName)}
                            title="이 종목 일지만 보기"
                          >
                            {trade.stockName}
                          </button>
                          <span className={styles.nameMeta}>
                            {stock?.code && <span>{stock.code.replace(/^A/, '')}</span>}
                            {ctx?.isKiwoom && <span className={styles.autoTag}>자동</span>}
                            {trade.isCreditTrade && <span className={styles.autoTag}>신용</span>}
                            {verify && verify.status === 'mismatch' && (
                              <span
                                className={styles.badTag}
                                title={`일지 계산 보유 ${verify.computedQty}주 / 실제 ${verify.expectedQty}주, 평단 ${fmt(verify.computedAvg)} / ${fmt(verify.expectedAvg)}`}
                              >
                                불일치
                              </span>
                            )}
                          </span>
                        </span>

                        <span className={`${styles.cFill} ${styles.right}`}>
                          {isTrade || trade.price > 0 ? (
                            <>
                              <b>{fmt(trade.price)}원 × {trade.quantity.toLocaleString()}</b>
                              <span className={styles.muted}>{fmt(amount)}원</span>
                            </>
                          ) : (
                            <span className={styles.muted}>—</span>
                          )}
                        </span>

                        <span className={styles.cPlan}>
                          {ctx?.planPrice && ctx.planGap !== undefined ? (
                            <span
                              className={planGapFavorable ? styles.planGood : styles.planBad}
                              title={`계획가 ${fmt(ctx.planPrice)}원 대비 ${ctx.planGap >= 0 ? '+' : ''}${ctx.planGap.toFixed(2)}%`}
                            >
                              {fmt(ctx.planPrice)} · {ctx.planGap >= 0 ? '+' : ''}
                              {ctx.planGap.toFixed(1)}% {planGapFavorable ? '유리' : '불리'}
                            </span>
                          ) : (
                            <span className={styles.muted}>—</span>
                          )}
                        </span>

                        <span className={styles.cHold}>
                          {ctx && isTrade ? (
                            <>
                              <span>
                                {ctx.qtyBefore.toLocaleString()} → <b>{ctx.qtyAfter.toLocaleString()}주</b>
                              </span>
                              {trade.type === 'buy' && (
                                <span className={styles.muted}>
                                  {ctx.avgBefore > 0 ? (
                                    <>
                                      평단 {fmt(ctx.avgAfter)} ({(((ctx.avgAfter - ctx.avgBefore) / ctx.avgBefore) * 100).toFixed(1)}%)
                                    </>
                                  ) : (
                                    <>평단 신규 {fmt(ctx.avgAfter)}</>
                                  )}
                                </span>
                              )}
                              {trade.type === 'sell' && ctx.fees !== undefined && ctx.fees > 0 && (
                                <span className={styles.muted} title="거래세 0.18% + 수수료 0.015%">
                                  비용 {fmt(ctx.fees)}원
                                </span>
                              )}
                            </>
                          ) : (
                            <span className={styles.muted}>—</span>
                          )}
                        </span>

                        <span className={`${styles.cPnl} ${styles.right}`}>
                          {trade.type === 'sell' && ctx?.realizedPnL !== undefined ? (
                            <>
                              <b className={tone(ctx.realizedPnL)}>{fmtSigned(ctx.realizedPnL)}원</b>
                              <span className={tone(ctx.pnlPercent || 0)}>
                                {(ctx.pnlPercent || 0) >= 0 ? '+' : ''}
                                {(ctx.pnlPercent || 0).toFixed(1)}%
                                {ctx.isEstimated && (
                                  <span className={styles.estTag} title={ctx.estimatedReason}>
                                    추정
                                  </span>
                                )}
                              </span>
                            </>
                          ) : trade.type === 'sell' ? (
                            <span className={styles.estTag} title={ctx?.estimatedReason}>
                              계산 불가
                            </span>
                          ) : (
                            <span className={styles.muted}>—</span>
                          )}
                        </span>

                        <span className={styles.cAct}>
                          <button type="button" className={styles.iconBtn} onClick={() => startEdit(trade)} aria-label={`${trade.stockName} 일지 수정`} title="수정">
                            <svg viewBox="0 0 20 20" width="15" height="15" aria-hidden>
                              <path d="M13.6 3.4a2 2 0 0 1 2.9 2.9L7.4 15.4l-3.6.8.8-3.6 9-9.2Z" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
                            </svg>
                          </button>
                          <button
                            type="button"
                            className={`${styles.iconBtn} ${styles.iconDanger}`}
                            onClick={() => {
                              if (confirm(`${trade.date} ${trade.stockName} ${typeLabel[trade.type]} 일지를 삭제할까요?`)) onDelete(trade.id);
                            }}
                            aria-label={`${trade.stockName} 일지 삭제`}
                            title="삭제"
                          >
                            <svg viewBox="0 0 20 20" width="15" height="15" aria-hidden>
                              <path d="M4 6h12M8 6V4h4v2m-6 0 .7 10h6.6L14 6" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                            </svg>
                          </button>
                        </span>

                        {(trade.memo || tags.length > 0) && (
                          <div className={styles.cNote}>
                            {trade.memo && <p className={styles.memo}>{trade.memo}</p>}
                            {tags.length > 0 && (
                              <span className={styles.tags}>
                                {tags.map((tag, i) => (
                                  <button key={i} type="button" className={styles.tag} onClick={() => setFilterTag(tag)} title="이 태그로 거르기">
                                    #{tag.replace(/^#/, '')}
                                  </button>
                                ))}
                              </span>
                            )}
                          </div>
                        )}
                      </article>
                    );
                  })}
                </div>
              </section>
            );
          })}

        {filtered.length === 0 && (
          <div className={styles.empty}>
            <p>{hasActiveFilter ? '조건에 맞는 일지가 없습니다.' : '아직 매매 일지가 없습니다.'}</p>
            {hasActiveFilter && (
              <button type="button" className={styles.ghostBtn} onClick={clearFilters}>
                필터 초기화
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
