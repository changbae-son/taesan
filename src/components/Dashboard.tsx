import { useMemo, useState } from 'react';
import {
  BarChart,
  Bar,
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  Cell,
  ReferenceLine,
} from 'recharts';
import type { Stock, Trade, Snapshot } from '../types';
import styles from './Dashboard.module.css';

interface Props {
  stocks: Stock[];
  trades: Trade[];
  snapshots: Snapshot[];
  onSelectStock?: (id: string) => void;
}

// 한국식: 상승·매수 빨강 / 하락·매도 파랑
const GAIN = '#d92d20';
const LOSS = '#175cd3';
const BUY = '#d92d20';
const SELL = '#175cd3';
const GRID = '#eef0f4';
const TICK = { fontSize: 11, fill: '#5b6474' };
const TIP_STYLE = {
  contentStyle: { borderRadius: 10, border: '1px solid #e3e7ee', boxShadow: '0 6px 20px rgba(16,24,40,.08)', fontSize: 12, padding: '8px 10px' },
  labelStyle: { color: '#101828', fontWeight: 700, marginBottom: 4 },
  itemStyle: { color: '#101828', padding: 0 },
};
const SYSTEM_TAGS = new Set(['#키움동기화', '#단위의심', '키움동기화', '단위의심']);

// 키움 표준 수수료/세금 (StockDetail과 동일 기준)
const BUY_FEE_RATE = 0.00015;  // 매수 수수료 0.015%
const SELL_FEE_RATE = 0.00015; // 매도 수수료 0.015%
const SELL_TAX_RATE = 0.0020;  // 매도 거래세 0.18~0.20% (평균 0.20%)

type Period = 'all' | 'year' | 'month' | 'week';

const fmt = (n: number) => Math.round(n).toLocaleString();
const fmtSign = (n: number) => (n >= 0 ? `+${fmt(n)}` : fmt(n));
const fmtPct = (n: number, d = 1) => `${n > 0 ? '+' : ''}${n.toFixed(d)}%`;
const tone = (n: number) => (n > 0 ? styles.gain : n < 0 ? styles.loss : '');
const fmtMan = (v: number) => {
  const a = Math.abs(v);
  if (a >= 1e8) return `${(v / 1e8).toFixed(1)}억`;
  if (a >= 1e4) return `${Math.round(v / 1e4).toLocaleString()}만`;
  return `${Math.round(v)}`;
};
const monthLabel = (m: string) => `${m.slice(2, 4)}.${m.slice(5, 7)}`;
const PERIOD_LABEL: Record<Period, string> = { all: '누적', year: '올해', month: '이번 달', week: '최근 7일' };

function getPeriodStart(period: Period): Date {
  const now = new Date();
  if (period === 'year') return new Date(now.getFullYear(), 0, 1);
  if (period === 'month') return new Date(now.getFullYear(), now.getMonth(), 1);
  if (period === 'week') {
    const d = new Date(now);
    d.setDate(d.getDate() - 7);
    return d;
  }
  return new Date(0);
}

export default function Dashboard({ stocks, trades, snapshots, onSelectStock }: Props) {
  // ─── A. 수수료/세금 표시 토글 + B. 기간 필터 ───
  const [showNet, setShowNet] = useState(false);
  const [period, setPeriod] = useState<Period>('all');
  const [warnOpen, setWarnOpen] = useState(false);
  const [showAllHold, setShowAllHold] = useState(false);

  // 기간 필터 적용된 trades
  const filteredTrades = useMemo(() => {
    if (period === 'all') return trades;
    const start = getPeriodStart(period);
    return trades.filter((t) => {
      if (!t.date) return false;
      const d = new Date(t.date);
      return d >= start;
    });
  }, [trades, period]);

  // ─── 종목별 전체 기간 평균 매수단가 (기간 필터와 무관 — 기간 내 매도의 원가 기준) ───
  const allAvgBuy = useMemo(() => {
    const amt: Record<string, number> = {};
    const qty: Record<string, number> = {};
    for (const t of trades) {
      if (t.type !== 'buy' || !t.stockName) continue;
      const p = Number(t.price) || 0;
      const q = Number(t.quantity) || 0;
      if (p <= 0 || q <= 0) continue;
      amt[t.stockName] = (amt[t.stockName] || 0) + p * q;
      qty[t.stockName] = (qty[t.stockName] || 0) + q;
    }
    const out: Record<string, number> = {};
    for (const k of Object.keys(amt)) out[k] = qty[k] > 0 ? amt[k] / qty[k] : 0;
    return out;
  }, [trades]);

  // ─── 종목별 매수/매도 집계 (trades 기반 정확 계산) ───
  const perStock = useMemo(() => {
    const map: Record<
      string,
      {
        name: string;
        boughtAmt: number;
        boughtQty: number;
        soldAmt: number;
        soldQty: number;
        avgBuyPrice: number;
        realized: number;     // gross
        realizedNet: number;  // net (수수료/세금 차감)
        fees: number;
      }
    > = {};
    for (const t of filteredTrades) {
      if (!t.stockName) continue;
      const k = t.stockName;
      if (!map[k]) {
        map[k] = { name: k, boughtAmt: 0, boughtQty: 0, soldAmt: 0, soldQty: 0, avgBuyPrice: 0, realized: 0, realizedNet: 0, fees: 0 };
      }
      const price = Number(t.price) || 0;
      const qty = Number(t.quantity) || 0;
      if (qty <= 0 || price <= 0) continue;
      if (t.type === 'buy') {
        map[k].boughtAmt += price * qty;
        map[k].boughtQty += qty;
      } else if (t.type === 'sell') {
        map[k].soldAmt += price * qty;
        map[k].soldQty += qty;
      }
    }
    Object.values(map).forEach((s) => {
      // 원가 = 전체 기간 평균 매수단가 (월별 실현손익과 같은 기준)
      //  매수 기록이 하나도 없으면 원가를 알 수 없음 → 매도금액 전체가 이익으로 잡히지 않게 제외
      s.avgBuyPrice = allAvgBuy[s.name] || 0;
      if (s.avgBuyPrice <= 0) {
        s.realized = 0;
        s.realizedNet = 0;
        s.fees = 0;
        return;
      }
      s.realized = s.soldAmt - s.soldQty * s.avgBuyPrice;
      // 수수료/세금: 매수 0.015% + 매도 0.015% + 매도 거래세 0.20%
      const buyFee = s.soldQty * s.avgBuyPrice * BUY_FEE_RATE;
      const sellFee = s.soldAmt * SELL_FEE_RATE;
      const sellTax = s.soldAmt * SELL_TAX_RATE;
      s.fees = buyFee + sellFee + sellTax;
      s.realizedNet = s.realized - s.fees;
    });
    return map;
  }, [filteredTrades, allAvgBuy]);

  // ─── 전체 KPI ───
  const kpi = useMemo(() => {
    const holdings = stocks.filter((s) => (s.totalQuantity || 0) > 0);
    const completed = stocks.filter(
      (s) => (s.totalQuantity || 0) === 0 && ((s.cycles && s.cycles.length > 0) || (s.sellPlans || []).some((p) => p.filled))
    );

    let totalBoughtAmt = 0;
    let totalRealizedGross = 0;
    let totalRealizedNet = 0;
    let totalFees = 0;
    for (const ps of Object.values(perStock)) {
      totalBoughtAmt += ps.boughtAmt;
      totalRealizedGross += ps.realized;
      totalRealizedNet += ps.realizedNet;
      totalFees += ps.fees;
    }
    const totalRealized = showNet ? totalRealizedNet : totalRealizedGross;

    let unrealized = 0;
    let holdingMarketValue = 0;
    let holdingCostBasis = 0;
    for (const s of holdings) {
      const avg = Number(s.avgPrice) || 0;
      const cur = Number(s.currentPrice) || 0;
      const qty = Number(s.totalQuantity) || 0;
      if (avg > 0 && qty > 0) {
        unrealized += (cur - avg) * qty;
        holdingMarketValue += cur * qty;
        holdingCostBasis += avg * qty;
      }
    }

    const realizedPct = totalBoughtAmt > 0 ? (totalRealized / totalBoughtAmt) * 100 : 0;
    const unrealizedPct = holdingCostBasis > 0 ? (unrealized / holdingCostBasis) * 100 : 0;

    return {
      holdingCount: holdings.length,
      completedCount: completed.length,
      totalCount: stocks.length,
      totalBoughtAmt,
      totalRealized,
      totalRealizedGross,
      totalRealizedNet,
      totalFees,
      realizedPct,
      unrealized,
      unrealizedPct,
      holdingMarketValue,
      holdingCostBasis,
    };
  }, [stocks, perStock, showNet]);

  // ─── D. 매수 trade 누락 경고 (감자/합병 보정 이력 있는 종목은 정상으로 간주, 제외) ───
  const stocksWithCorporateActions = useMemo(() => {
    const set = new Set<string>();
    for (const s of stocks) {
      if (Array.isArray(s.corporateActions) && s.corporateActions.length > 0) {
        set.add(s.name);
      }
    }
    return set;
  }, [stocks]);

  const missingBuyStocks = useMemo(() => {
    // 전체 기간 기준 (기간 필터를 걸면 이전 매수가 빠져 정상 종목도 경고에 걸리므로)
    const all: Record<string, { name: string; boughtQty: number; soldQty: number; soldAmt: number }> = {};
    for (const t of trades) {
      if (!t.stockName) continue;
      const p = Number(t.price) || 0;
      const q = Number(t.quantity) || 0;
      if (p <= 0 || q <= 0) continue;
      const r = (all[t.stockName] ||= { name: t.stockName, boughtQty: 0, soldQty: 0, soldAmt: 0 });
      if (t.type === 'buy') r.boughtQty += q;
      else if (t.type === 'sell') {
        r.soldQty += q;
        r.soldAmt += p * q;
      }
    }
    const issues: { name: string; boughtQty: number; soldQty: number; gap: number; soldAmt: number }[] = [];
    for (const ps of Object.values(all)) {
      if (ps.soldQty > 0 && ps.boughtQty < ps.soldQty) {
        // 감자/합병 보정 이력이 있는 종목은 정상 가능성 → 경고에서 제외
        if (stocksWithCorporateActions.has(ps.name)) continue;
        issues.push({
          name: ps.name,
          boughtQty: ps.boughtQty,
          soldQty: ps.soldQty,
          gap: ps.soldQty - ps.boughtQty,
          soldAmt: ps.soldAmt,
        });
      }
    }
    return issues.sort((a, b) => b.gap - a.gap);
  }, [trades, stocksWithCorporateActions]);

  // ─── 월별 실현손익 (전체 trades 기준, 기간 필터 무시) ───
  const monthlyRealized = useMemo(() => {
    // 1) 전체 기간 stock별 평균 매수단가 계산
    const stockBoughtAmt: Record<string, number> = {};
    const stockBoughtQty: Record<string, number> = {};
    for (const t of trades) {
      if (t.type !== 'buy' || !t.stockName) continue;
      const price = Number(t.price) || 0;
      const qty = Number(t.quantity) || 0;
      if (price <= 0 || qty <= 0) continue;
      stockBoughtAmt[t.stockName] = (stockBoughtAmt[t.stockName] || 0) + price * qty;
      stockBoughtQty[t.stockName] = (stockBoughtQty[t.stockName] || 0) + qty;
    }
    const stockAvgBuy: Record<string, number> = {};
    for (const name of Object.keys(stockBoughtAmt)) {
      const q = stockBoughtQty[name];
      stockAvgBuy[name] = q > 0 ? stockBoughtAmt[name] / q : 0;
    }
    // 2) 월별 sell trade 집계
    const monthMap: Record<string, { month: string; gross: number; net: number }> = {};
    for (const t of trades) {
      if (t.type !== 'sell' || !t.stockName || !t.date) continue;
      const m = t.date.slice(0, 7);
      const price = Number(t.price) || 0;
      const qty = Number(t.quantity) || 0;
      const avgBuy = stockAvgBuy[t.stockName] || 0;
      if (avgBuy <= 0 || qty <= 0 || price <= 0) continue;
      const gross = (price - avgBuy) * qty;
      const sellAmt = price * qty;
      const fees = avgBuy * qty * BUY_FEE_RATE + sellAmt * (SELL_FEE_RATE + SELL_TAX_RATE);
      const net = gross - fees;
      if (!monthMap[m]) monthMap[m] = { month: m, gross: 0, net: 0 };
      monthMap[m].gross += gross;
      monthMap[m].net += net;
    }
    return Object.values(monthMap).sort((a, b) => a.month.localeCompare(b.month));
  }, [trades]);

  // ─── 종목별 손익% (보유 종목만) ───
  const profitData = useMemo(
    () =>
      stocks
        .filter((s) => (s.totalQuantity || 0) > 0 && (s.avgPrice || 0) > 0 && (s.currentPrice || 0) > 0)
        .map((s) => ({
          id: s.id,
          name: s.name,
          profit: Number((((s.currentPrice - s.avgPrice) / s.avgPrice) * 100).toFixed(2)),
          pnl: (s.currentPrice - s.avgPrice) * (s.totalQuantity || 0),
          stage: (s.buyPlans || []).filter((b) => b.filled).length,
        }))
        .sort((a, b) => b.profit - a.profit),
    [stocks]
  );

  // ─── 누적 실현손익 (월별 합계 누적) ───
  const cumulative = useMemo(() => {
    let acc = 0;
    return monthlyRealized.map((m) => {
      acc += showNet ? m.net : m.gross;
      return { month: m.month, value: Math.round(acc) };
    });
  }, [monthlyRealized, showNet]);
  const monthlyValue = useMemo(
    () => monthlyRealized.map((m) => ({ month: m.month, value: Math.round(showNet ? m.net : m.gross) })),
    [monthlyRealized, showNet]
  );
  const bestMonth = useMemo(
    () => monthlyValue.reduce<{ month: string; value: number } | null>((b, m) => (!b || m.value > b.value ? m : b), null),
    [monthlyValue]
  );
  const profitMonths = monthlyValue.filter((m) => m.value > 0).length;

  // ─── 월별 매수/매도 횟수 (전체 기간 — 추세 시각화용) ───
  const monthlyTrades = useMemo(() => {
    const monthMap: Record<string, { month: string; buy: number; sell: number; buyAmt: number; sellAmt: number }> = {};
    for (const t of trades) {
      if (!t.date) continue;
      const m = t.date.slice(0, 7); // YYYY-MM
      if (!monthMap[m]) monthMap[m] = { month: m, buy: 0, sell: 0, buyAmt: 0, sellAmt: 0 };
      const price = Number(t.price) || 0;
      const qty = Number(t.quantity) || 0;
      if (t.type === 'buy') {
        monthMap[m].buy += 1;
        monthMap[m].buyAmt += price * qty;
      } else if (t.type === 'sell') {
        monthMap[m].sell += 1;
        monthMap[m].sellAmt += price * qty;
      }
    }
    return Object.values(monthMap).sort((a, b) => a.month.localeCompare(b.month));
  }, [trades]);

  // ─── 차수별 진입 분포 (보유 종목만) ───
  const buyStageData = useMemo(() => {
    const counts = [0, 0, 0, 0, 0];
    stocks
      .filter((s) => (s.totalQuantity || 0) > 0)
      .forEach((s) => {
        const filled = (s.buyPlans || []).filter((b) => b.filled).length;
        if (filled > 0 && filled <= 5) counts[filled - 1]++;
      });
    return counts.map((value, i) => ({ name: `${i + 1}차`, value }));
  }, [stocks]);

  // ─── 매수 차수별 매도 성공률 (보유 + 매매완료 사이클 통합) ───
  // 정의: N차까지 매수 도달한 종목/사이클 중에서 매도 1회 이상 발생한 비율
  const buyLevelSuccess = useMemo(() => {
    const reached = [0, 0, 0, 0, 0]; // N차 이상 매수
    const sold = [0, 0, 0, 0, 0]; // 그 중 매도 1회+
    const consider = (buyPlans?: { filled?: boolean }[], sellPlans?: { filled?: boolean }[], maSells?: { filled?: boolean }[]) => {
      const filled = (buyPlans || []).filter((b) => b.filled).length;
      const hasSell = (sellPlans || []).some((p) => p.filled) || (maSells || []).some((m) => m.filled);
      for (let i = 0; i < filled && i < 5; i++) {
        reached[i]++;
        if (hasSell) sold[i]++;
      }
    };
    for (const s of stocks) {
      consider(s.buyPlans, s.sellPlans, s.maSells);
      for (const c of s.cycles || []) consider(c.buyPlans, c.sellPlans, c.maSells);
    }
    return reached.map((r, i) => ({
      name: `${i + 1}차+`,
      rate: r > 0 ? Number(((sold[i] / r) * 100).toFixed(1)) : 0,
      sample: r,
    }));
  }, [stocks]);

  // ─── 매도 분류: 수익% 매도 vs MA 매도 (보유+사이클 통합) ───
  const sellTypeData = useMemo(() => {
    let profitSell = 0;
    let maSell = 0;
    for (const s of stocks) {
      profitSell += (s.sellPlans || []).filter((p) => p.filled).length;
      maSell += (s.maSells || []).filter((m) => m.filled).length;
      for (const c of s.cycles || []) {
        profitSell += (c.sellPlans || []).filter((p) => p.filled).length;
        maSell += (c.maSells || []).filter((m) => m.filled).length;
      }
    }
    const total = profitSell + maSell;
    return [
      { name: '수익% 매도', value: profitSell, pct: total > 0 ? ((profitSell / total) * 100).toFixed(1) : '0' },
      { name: 'MA 매도', value: maSell, pct: total > 0 ? ((maSell / total) * 100).toFixed(1) : '0' },
    ];
  }, [stocks]);

  // ─── 종목별 매도 성과 (매매 기록 기준, 전체 기간) ───
  //  사이클 profitPercent는 계획표 체결 기준이라 기록 누락 시 −100%로 잡혀 승률 계산에 쓰지 않는다.
  //  매수 기록이 매도보다 적은 종목(데이터 점검 대상)은 제외.
  const cycleStats = useMemo(() => {
    const m: Record<string, { boughtAmt: number; boughtQty: number; soldAmt: number; soldQty: number; firstBuy: string; lastSell: string }> = {};
    for (const t of trades) {
      if (!t.stockName) continue;
      const price = Number(t.price) || 0;
      const qty = Number(t.quantity) || 0;
      if (price <= 0 || qty <= 0) continue;
      const r = (m[t.stockName] ||= { boughtAmt: 0, boughtQty: 0, soldAmt: 0, soldQty: 0, firstBuy: '', lastSell: '' });
      if (t.type === 'buy') {
        r.boughtAmt += price * qty;
        r.boughtQty += qty;
        if (t.date && (!r.firstBuy || t.date < r.firstBuy)) r.firstBuy = t.date;
      } else if (t.type === 'sell') {
        r.soldAmt += price * qty;
        r.soldQty += qty;
        if (t.date && t.date > r.lastSell) r.lastSell = t.date;
      }
    }
    const all: { profitPercent: number; days: number | null; stockName: string }[] = [];
    for (const [name, r] of Object.entries(m)) {
      if (r.soldQty <= 0 || r.boughtQty <= 0 || r.boughtQty < r.soldQty) continue;
      const avg = r.boughtAmt / r.boughtQty;
      const cost = avg * r.soldQty;
      const pct = cost > 0 ? ((r.soldAmt - cost) / cost) * 100 : 0;
      const days =
        r.firstBuy && r.lastSell
          ? Math.max(0, Math.round((new Date(r.lastSell).getTime() - new Date(r.firstBuy).getTime()) / 86400000))
          : null;
      all.push({ profitPercent: pct, days, stockName: name });
    }
    const BUCKETS = [
      { label: '−20% 이하', min: -Infinity, max: -20 },
      { label: '−20~−10', min: -20, max: -10 },
      { label: '−10~0', min: -10, max: 0 },
      { label: '0~+10', min: 0, max: 10 },
      { label: '+10~+20', min: 10, max: 20 },
      { label: '+20% 이상', min: 20, max: Infinity },
    ];
    const dist = BUCKETS.map((b, i) => ({
      label: b.label,
      positive: i >= 3,
      count: all.filter((c) => c.profitPercent >= b.min && c.profitPercent < b.max).length,
    }));
    if (all.length === 0) {
      return { count: 0, avgProfit: 0, avgDays: 0, bestProfit: 0, worstProfit: 0, wins: 0, winRate: 0, dist, best: null, worst: null };
    }
    const sum = all.reduce((a, b) => a + b.profitPercent, 0);
    const withDays = all.filter((c) => c.days !== null);
    const avgDays = withDays.length ? withDays.reduce((a, b) => a + (b.days || 0), 0) / withDays.length : 0;
    const wins = all.filter((c) => c.profitPercent > 0).length;
    const best = all.reduce((a, b) => (b.profitPercent > a.profitPercent ? b : a));
    const worst = all.reduce((a, b) => (b.profitPercent < a.profitPercent ? b : a));
    return {
      count: all.length,
      avgProfit: sum / all.length,
      avgDays,
      bestProfit: best.profitPercent,
      worstProfit: worst.profitPercent,
      wins,
      winRate: (wins / all.length) * 100,
      dist,
      best,
      worst,
    };
  }, [trades]);

  // ─── 매매 패턴 분석 ───
  const ruleACount = stocks.filter((s) => s.rule === 'A').length;
  const ruleBCount = stocks.filter((s) => s.rule === 'B').length;

  // ─── 태그 통계 (시스템 태그 제외) ───
  const topTags = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const t of trades) {
      for (const tag of t.tags || []) {
        const norm = tag.startsWith('#') ? tag.slice(1) : tag;
        if (SYSTEM_TAGS.has(tag) || SYSTEM_TAGS.has(norm)) continue;
        counts[norm] = (counts[norm] || 0) + 1;
      }
    }
    return Object.entries(counts)
      .sort(([, a], [, b]) => b - a)
      .slice(0, 8);
  }, [trades]);

  // snapshots는 deprecated이지만 backward-compat용으로 유지 (사용 안 함)
  void snapshots;

  const nameToId = useMemo(() => {
    const m: Record<string, string> = {};
    for (const s of stocks) if (s.name) m[s.name] = s.id;
    return m;
  }, [stocks]);
  const goStock = (name: string) => {
    const id = nameToId[name];
    if (id && onSelectStock) onSelectStock(id);
  };

  const holdShown = showAllHold ? profitData : profitData.slice(0, 10);
  const maxAbsProfit = Math.max(1, ...profitData.map((p) => Math.abs(p.profit)));
  const stageMax = Math.max(1, ...buyStageData.map((d) => d.value));
  const sellTotal = sellTypeData[0].value + sellTypeData[1].value;
  const buyCount = trades.filter((t) => t.type === 'buy').length;
  const sellCount = trades.filter((t) => t.type === 'sell').length;
  const watchCount = trades.filter((t) => t.type === 'watch').length;
  const distMax = Math.max(1, ...cycleStats.dist.map((d) => d.count));
  const lastCum = cumulative.length ? cumulative[cumulative.length - 1].value : 0;

  return (
    <div className={styles.root}>
      <div className={styles.wrap}>
        {/* 머리말 + 기간/Net */}
        <header className={styles.head}>
          <div>
            <h2 className={styles.title}>통계</h2>
            <p className={styles.sub}>
              실현손익은 매도 기록 기준 · 종목별 평균매수가로 계산 · {showNet ? '수수료·세금 차감(Net)' : '수수료·세금 미반영(Gross)'}
            </p>
          </div>
          <div className={styles.controls}>
            <div className={styles.seg} role="group" aria-label="기간">
              {(['all', 'year', 'month', 'week'] as Period[]).map((p) => (
                <button
                  key={p}
                  type="button"
                  className={period === p ? styles.segOn : ''}
                  aria-pressed={period === p}
                  onClick={() => setPeriod(p)}
                >
                  {p === 'all' ? '전체' : PERIOD_LABEL[p]}
                </button>
              ))}
            </div>
            <label className={styles.switch} title="키움 표준 수수료 0.015% + 매도 거래세 0.20% 차감">
              <input type="checkbox" checked={showNet} onChange={(e) => setShowNet(e.target.checked)} />
              <span className={styles.switchTrack} aria-hidden />
              수수료·세금 반영
            </label>
          </div>
        </header>

        {/* 데이터 점검 */}
        {missingBuyStocks.length > 0 && (
          <section className={styles.warn}>
            <button type="button" className={styles.warnHead} onClick={() => setWarnOpen((v) => !v)} aria-expanded={warnOpen}>
              <span className={styles.warnIcon} aria-hidden>!</span>
              <span>
                <b>데이터 점검 {missingBuyStocks.length}종목</b>
                <span className={styles.warnText}> · 매도 수량이 매수보다 많아 실현손익이 크게 잡힐 수 있어요</span>
              </span>
              <span className={styles.warnToggle}>{warnOpen ? '접기' : '자세히'}</span>
            </button>
            {warnOpen && (
              <div className={styles.warnBody}>
                <p className={styles.muted}>종목 상세에서 빠진 매수 기록을 보강하면 경고가 사라집니다.</p>
                <ul className={styles.warnList}>
                  {missingBuyStocks.map((s) => (
                    <li key={s.name}>
                      <button type="button" className={styles.linkName} onClick={() => goStock(s.name)} disabled={!nameToId[s.name]}>
                        {s.name}
                      </button>
                      <span className={styles.muted}>
                        매수 {s.boughtQty.toLocaleString()}주 · 매도 {s.soldQty.toLocaleString()}주
                      </span>
                      <span className={styles.warnGap}>{s.gap.toLocaleString()}주 부족</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </section>
        )}

        {/* KPI */}
        <section className={styles.kpis}>
          <div className={`${styles.kpi} ${styles.kpiMain}`}>
            <span className={styles.kpiLabel}>
              실현손익 · {PERIOD_LABEL[period]}
              <span className={styles.badge}>{showNet ? 'Net' : 'Gross'}</span>
            </span>
            <span className={`${styles.kpiValue} ${tone(kpi.totalRealized)}`}>{fmtSign(kpi.totalRealized)}원</span>
            <span className={styles.kpiSub}>
              매수금액 대비 <b className={tone(kpi.realizedPct)}>{fmtPct(kpi.realizedPct, 2)}</b>
              {showNet && kpi.totalFees > 0 && <> · 비용 −{fmt(kpi.totalFees)}원</>}
            </span>
          </div>
          <div className={styles.kpi}>
            <span className={styles.kpiLabel}>평가손익 · 보유 {kpi.holdingCount}종목</span>
            <span className={`${styles.kpiValue} ${tone(kpi.unrealized)}`}>{fmtSign(kpi.unrealized)}원</span>
            <span className={styles.kpiSub}>
              <b className={tone(kpi.unrealizedPct)}>{fmtPct(kpi.unrealizedPct, 2)}</b> · 평가금액 {fmtMan(kpi.holdingMarketValue)}원
            </span>
          </div>
          <div className={styles.kpi}>
            <span className={styles.kpiLabel}>승률 · 매도한 종목</span>
            <span className={styles.kpiValue}>
              {cycleStats.count > 0 ? `${cycleStats.winRate.toFixed(0)}%` : '—'}
            </span>
            <span className={styles.kpiSub}>
              {cycleStats.count > 0 ? `${cycleStats.count}종목 중 ${cycleStats.wins}종목 수익` : '매도 기록 없음'}
            </span>
          </div>
          <div className={styles.kpi}>
            <span className={styles.kpiLabel}>종목당 평균 수익률</span>
            <span className={`${styles.kpiValue} ${tone(cycleStats.avgProfit)}`}>
              {cycleStats.count > 0 ? fmtPct(cycleStats.avgProfit) : '—'}
            </span>
            <span className={styles.kpiSub}>
              {cycleStats.count > 0 ? `첫 매수~마지막 매도 평균 ${cycleStats.avgDays.toFixed(0)}일` : ' '}
            </span>
          </div>
          <div className={styles.kpi}>
            <span className={styles.kpiLabel}>총 매수금액 · {PERIOD_LABEL[period]}</span>
            <span className={styles.kpiValue}>{fmtMan(kpi.totalBoughtAmt)}원</span>
            <span className={styles.kpiSub}>
              보유 {kpi.holdingCount} · 매매완료 {kpi.completedCount}종목
            </span>
          </div>
        </section>

        {/* 실현손익 흐름 */}
        {monthlyValue.length > 0 && (
          <section className={styles.grid2}>
            <div className={styles.card}>
              <div className={styles.cardHead}>
                <div>
                  <h3 className={styles.cardTitle}>누적 실현손익</h3>
                  <p className={styles.cardSub}>전체 기간 · 월말 기준</p>
                </div>
                <span className={`${styles.headNum} ${tone(lastCum)}`}>{fmtSign(lastCum)}원</span>
              </div>
              <ResponsiveContainer width="100%" height={240}>
                <AreaChart data={cumulative} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                  <defs>
                    <linearGradient id="cumFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor={lastCum >= 0 ? GAIN : LOSS} stopOpacity={0.18} />
                      <stop offset="100%" stopColor={lastCum >= 0 ? GAIN : LOSS} stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid stroke={GRID} vertical={false} />
                  <XAxis dataKey="month" tickFormatter={monthLabel} tick={TICK} axisLine={false} tickLine={false} />
                  <YAxis tickFormatter={fmtMan} tick={TICK} axisLine={false} tickLine={false} width={52} />
                  <ReferenceLine y={0} stroke="#c9cfd9" />
                  <Tooltip
                    {...TIP_STYLE}
                    cursor={{ stroke: '#98a2b3', strokeDasharray: '3 3' }}
                    labelFormatter={(m) => `${String(m).slice(0, 4)}년 ${Number(String(m).slice(5, 7))}월`}
                    formatter={(v) => [`${fmtSign(Number(v))}원`, '누적 실현손익']}
                  />
                  <Area
                    type="monotone"
                    dataKey="value"
                    stroke={lastCum >= 0 ? GAIN : LOSS}
                    strokeWidth={2}
                    fill="url(#cumFill)"
                    dot={false}
                    activeDot={{ r: 5, strokeWidth: 2, stroke: '#fff' }}
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>

            <div className={styles.card}>
              <div className={styles.cardHead}>
                <div>
                  <h3 className={styles.cardTitle}>월별 실현손익</h3>
                  <p className={styles.cardSub}>
                    수익 {profitMonths}개월 · 손실 {monthlyValue.length - profitMonths}개월
                    {bestMonth && bestMonth.value > 0 && <> · 최고 {monthLabel(bestMonth.month)} {fmtMan(bestMonth.value)}원</>}
                  </p>
                </div>
              </div>
              <ResponsiveContainer width="100%" height={240}>
                <BarChart data={monthlyValue} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                  <CartesianGrid stroke={GRID} vertical={false} />
                  <XAxis dataKey="month" tickFormatter={monthLabel} tick={TICK} axisLine={false} tickLine={false} />
                  <YAxis tickFormatter={fmtMan} tick={TICK} axisLine={false} tickLine={false} width={52} />
                  <ReferenceLine y={0} stroke="#c9cfd9" />
                  <Tooltip
                    {...TIP_STYLE}
                    cursor={{ fill: 'rgba(16,24,40,.04)' }}
                    labelFormatter={(m) => `${String(m).slice(0, 4)}년 ${Number(String(m).slice(5, 7))}월`}
                    formatter={(v) => [`${fmtSign(Number(v))}원`, '실현손익']}
                  />
                  <Bar dataKey="value" maxBarSize={28} radius={[4, 4, 4, 4]}>
                    {monthlyValue.map((m) => (
                      <Cell key={m.month} fill={m.value >= 0 ? GAIN : LOSS} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          </section>
        )}

        {/* 보유 손익 + 사이클 */}
        <section className={styles.grid2}>
          <div className={styles.card}>
            <div className={styles.cardHead}>
              <div>
                <h3 className={styles.cardTitle}>보유 종목 손익</h3>
                <p className={styles.cardSub}>평균단가 대비 · 수익률 높은 순 · 종목명을 누르면 상세로 이동</p>
              </div>
            </div>
            {profitData.length === 0 ? (
              <p className={styles.empty}>보유 종목이 없습니다.</p>
            ) : (
              <>
                <ul className={styles.holdList}>
                  {holdShown.map((p) => {
                    const w = (Math.abs(p.profit) / maxAbsProfit) * 50;
                    return (
                      <li key={p.id} className={styles.holdRow}>
                        <button type="button" className={styles.linkName} onClick={() => onSelectStock?.(p.id)}>
                          {p.name}
                        </button>
                        <span className={styles.stageTag}>{p.stage > 0 ? `${p.stage}차` : '—'}</span>
                        <span className={styles.divBar} aria-hidden>
                          <span className={styles.divMid} />
                          <span
                            className={styles.divFill}
                            style={
                              p.profit >= 0
                                ? { left: '50%', width: `${w}%`, background: GAIN }
                                : { right: '50%', width: `${w}%`, background: LOSS }
                            }
                          />
                        </span>
                        <span className={`${styles.holdPct} ${tone(p.profit)}`}>{fmtPct(p.profit, 2)}</span>
                        <span className={`${styles.holdAmt} ${tone(p.pnl)}`}>{fmtSign(p.pnl)}원</span>
                      </li>
                    );
                  })}
                </ul>
                {profitData.length > 10 && (
                  <button type="button" className={styles.more} onClick={() => setShowAllHold((v) => !v)}>
                    {showAllHold ? '접기' : `나머지 ${profitData.length - 10}종목 더 보기`}
                  </button>
                )}
              </>
            )}
          </div>

          <div className={styles.card}>
            <div className={styles.cardHead}>
              <div>
                <h3 className={styles.cardTitle}>종목별 매도 성과</h3>
                <p className={styles.cardSub}>매도한 {cycleStats.count}종목 · 전체 기간 · 매수 기록이 부족한 종목 제외</p>
              </div>
            </div>
            {cycleStats.count === 0 ? (
              <p className={styles.empty}>아직 매도 기록이 없습니다.</p>
            ) : (
              <>
                <div className={styles.statGrid}>
                  <div>
                    <span className={styles.statLabel}>승률</span>
                    <b>{cycleStats.winRate.toFixed(0)}%</b>
                  </div>
                  <div>
                    <span className={styles.statLabel}>평균 수익률</span>
                    <b className={tone(cycleStats.avgProfit)}>{fmtPct(cycleStats.avgProfit, 2)}</b>
                  </div>
                  <div>
                    <span className={styles.statLabel}>평균 보유</span>
                    <b>{cycleStats.avgDays.toFixed(0)}일</b>
                  </div>
                  <div>
                    <span className={styles.statLabel}>최고</span>
                    <b className={tone(cycleStats.bestProfit)}>{fmtPct(cycleStats.bestProfit, 1)}</b>
                    {cycleStats.best && <span className={styles.statNote}>{cycleStats.best.stockName}</span>}
                  </div>
                  <div>
                    <span className={styles.statLabel}>최저</span>
                    <b className={tone(cycleStats.worstProfit)}>{fmtPct(cycleStats.worstProfit, 1)}</b>
                    {cycleStats.worst && <span className={styles.statNote}>{cycleStats.worst.stockName}</span>}
                  </div>
                </div>
                <h4 className={styles.miniTitle}>수익률 분포</h4>
                <ul className={styles.distList}>
                  {cycleStats.dist.map((d) => (
                    <li key={d.label}>
                      <span className={styles.distLabel}>{d.label}</span>
                      <span className={styles.distTrack}>
                        <span
                          className={styles.distFill}
                          style={{ width: `${(d.count / distMax) * 100}%`, background: d.positive ? GAIN : LOSS }}
                        />
                      </span>
                      <span className={styles.distCount}>{d.count}</span>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
        </section>

        {/* 매매 활동 + 차수 */}
        <section className={styles.grid2}>
          <div className={styles.card}>
            <div className={styles.cardHead}>
              <div>
                <h3 className={styles.cardTitle}>월별 매매 횟수</h3>
                <p className={styles.cardSub}>전체 기간 · 체결 기록 기준</p>
              </div>
              <div className={styles.legend}>
                <span><i style={{ background: BUY }} />매수</span>
                <span><i style={{ background: SELL }} />매도</span>
              </div>
            </div>
            {monthlyTrades.length === 0 ? (
              <p className={styles.empty}>매매 기록이 없습니다.</p>
            ) : (
              <ResponsiveContainer width="100%" height={230}>
                <BarChart data={monthlyTrades} margin={{ top: 8, right: 8, left: 0, bottom: 0 }} barGap={2}>
                  <CartesianGrid stroke={GRID} vertical={false} />
                  <XAxis dataKey="month" tickFormatter={monthLabel} tick={TICK} axisLine={false} tickLine={false} />
                  <YAxis tick={TICK} axisLine={false} tickLine={false} width={36} allowDecimals={false} />
                  <Tooltip
                    {...TIP_STYLE}
                    cursor={{ fill: 'rgba(16,24,40,.04)' }}
                    labelFormatter={(m) => `${String(m).slice(0, 4)}년 ${Number(String(m).slice(5, 7))}월`}
                    formatter={(v, name) => [`${v}건`, name === 'buy' ? '매수' : '매도']}
                  />
                  <Bar dataKey="buy" fill={BUY} maxBarSize={14} radius={[4, 4, 0, 0]} />
                  <Bar dataKey="sell" fill={SELL} maxBarSize={14} radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            )}
          </div>

          <div className={styles.card}>
            <div className={styles.cardHead}>
              <div>
                <h3 className={styles.cardTitle}>차수별 현황</h3>
                <p className={styles.cardSub}>보유 종목의 현재 차수 · N차까지 산 종목 중 매도까지 간 비율</p>
              </div>
            </div>
            <table className={styles.stageTable}>
              <thead>
                <tr>
                  <th>차수</th>
                  <th>지금 보유</th>
                  <th>매도 진입률</th>
                </tr>
              </thead>
              <tbody>
                {buyStageData.map((d, i) => {
                  const s = buyLevelSuccess[i];
                  return (
                    <tr key={d.name}>
                      <td className={styles.stageName}>{d.name}</td>
                      <td>
                        <span className={styles.cellBar}>
                          <span className={styles.cellTrack}>
                            <span className={styles.cellFill} style={{ width: `${(d.value / stageMax) * 100}%` }} />
                          </span>
                          <b>{d.value}</b>
                        </span>
                      </td>
                      <td>
                        <span className={styles.cellBar}>
                          <span className={styles.cellTrack}>
                            <span className={styles.cellFillSell} style={{ width: `${s.rate}%` }} />
                          </span>
                          <b>{s.sample > 0 ? `${s.rate.toFixed(0)}%` : '—'}</b>
                          <span className={styles.statNote}>{s.sample}건</span>
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>

        {/* 매도 방식 + 기록 습관 */}
        <section className={styles.grid2}>
          <div className={styles.card}>
            <div className={styles.cardHead}>
              <div>
                <h3 className={styles.cardTitle}>매도 방식</h3>
                <p className={styles.cardSub}>체결된 매도 {sellTotal}건 · 보유 + 완료 사이클</p>
              </div>
            </div>
            {sellTotal === 0 ? (
              <p className={styles.empty}>체결된 매도가 없습니다.</p>
            ) : (
              <>
                <div className={styles.stack} role="img" aria-label={`수익% 매도 ${sellTypeData[0].value}건, 이동평균선 매도 ${sellTypeData[1].value}건`}>
                  <span style={{ flex: sellTypeData[0].value, background: GAIN }} />
                  <span style={{ flex: sellTypeData[1].value, background: '#7a5af8' }} />
                </div>
                <div className={styles.stackLegend}>
                  <div>
                    <span><i style={{ background: GAIN }} />수익% 매도 (+5~25%)</span>
                    <b>{sellTypeData[0].value}건 · {sellTypeData[0].pct}%</b>
                  </div>
                  <div>
                    <span><i style={{ background: '#7a5af8' }} />이동평균선 매도</span>
                    <b>{sellTypeData[1].value}건 · {sellTypeData[1].pct}%</b>
                  </div>
                </div>
              </>
            )}
          </div>

          <div className={styles.card}>
            <div className={styles.cardHead}>
              <div>
                <h3 className={styles.cardTitle}>기록 현황</h3>
                <p className={styles.cardSub}>매매 일지 전체 · 룰 설정</p>
              </div>
            </div>
            <div className={styles.statGrid}>
              <div>
                <span className={styles.statLabel}>일지</span>
                <b>{trades.length.toLocaleString()}건</b>
              </div>
              <div>
                <span className={styles.statLabel}>매수</span>
                <b className={styles.gain}>{buyCount}</b>
              </div>
              <div>
                <span className={styles.statLabel}>매도</span>
                <b className={styles.loss}>{sellCount}</b>
              </div>
              <div>
                <span className={styles.statLabel}>관찰</span>
                <b>{watchCount}</b>
              </div>
              <div title="룰A: 매수가 대비 / 룰B: 저점(최고점) 대비">
                <span className={styles.statLabel}>룰 A · B</span>
                <b>{ruleACount} · {ruleBCount}</b>
              </div>
            </div>
            {topTags.length > 0 && (
              <>
                <h4 className={styles.miniTitle}>자주 쓴 태그</h4>
                <div className={styles.tags}>
                  {topTags.map(([tag, count]) => (
                    <span key={tag} className={styles.tag}>
                      #{tag} <b>{count}</b>
                    </span>
                  ))}
                </div>
              </>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
