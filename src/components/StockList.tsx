import { useMemo, useState, type KeyboardEvent } from 'react';
import type { Stock, Trade, WatchItem } from '../types';
import { watchCounts } from '../utils/watchStatus';
import { useFeatureFlags } from '../hooks/useFeatureFlags';
import styles from './StockList.module.css';

// ─────────────────────────────────────────────────────────────
// 전체 리스트 (리디자인 v1)
//  - 상단: 요약 KPI + "지금 할 일" 카드(매수 실행 / 양봉 대기 / 다음 체결 후보 / 관심종목)
//  - 하단: 필터·검색·정렬 + 카드/표 보기
//  색 규칙: 상승·매수 = 빨강, 하락·매도 = 파랑 (StockList.module.css .root 변수)
// ─────────────────────────────────────────────────────────────

interface Props {
  stocks: Stock[];
  trades: Trade[];
  watchItems?: WatchItem[];
  onSelect: (id: string) => void;
  onOpenWatchlist?: () => void;
}

type GroupKey = 'signal' | 'passed' | 'waiting' | 'holding';
type FilterKey = 'all' | GroupKey | 'ruleB';
type SortKey = 'priority' | 'profit' | 'buyNear' | 'sellNear' | 'name';
type ViewKey = 'card' | 'table';

// 매수 기록 불완전 여부: 보유 중인데 매매일지 buy 기록도, buyPlans 체결 fallback도 없는 경우
function checkIncomplete(stock: Stock, trades: Trade[]): boolean {
  if ((stock.totalQuantity || 0) <= 0) return false;
  if (trades.some((t) => t.stockName === stock.name && t.type === 'buy')) return false;
  const hasFallback = (stock.buyPlans || []).some((bp) => bp.filled && bp.filledPrice && bp.filledQuantity);
  return !hasFallback;
}

function getFirstBuyAmt(stock: Stock): number {
  const first = (stock.buyPlans || []).find((b) => b.level === 1);
  if (first) {
    const price = first.filled && first.filledPrice ? first.filledPrice : first.price;
    const qty = first.filled && first.filledQuantity ? first.filledQuantity : first.quantity;
    if (price > 0 && qty > 0) return price * qty;
  }
  if (stock.firstBuyPrice > 0 && stock.firstBuyQuantity > 0) return stock.firstBuyPrice * stock.firstBuyQuantity;
  return 0;
}

function getFirstBuyQty(stock: Stock): number {
  const first = (stock.buyPlans || []).find((b) => b.level === 1);
  if (first && first.filled && first.filledQuantity) return first.filledQuantity;
  if (first && first.quantity) return first.quantity;
  return 0;
}

// 1차(최초) 매수일. 종목 상세의 1차 매수일과 같은 기준: 매매일지 첫 매수일 → 없으면 1차 체결일
//   보유 중이 아니면 null, 보유 중인데 날짜 기록이 없으면 '' (다른 날짜로 추정하지 않음)
function getFirstBuyDate(stock: Stock, trades: Trade[]): string | null {
  if ((stock.totalQuantity || 0) <= 0) return null;
  const norm = (d?: string) => (d && /^\d{8}$/.test(d) ? `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}` : d || '');
  const dates = trades
    .filter((t) => t.stockName === stock.name && t.type === 'buy' && t.date)
    .map((t) => norm(t.date))
    .sort();
  if (dates.length > 0) return dates[0];
  const first = (stock.buyPlans || []).find((b) => b.level === 1);
  return first?.filled ? norm(first.filledDate) : '';
}

function getGroup(stock: Stock): GroupKey {
  if (stock.buySignal === 'signal') return 'signal';
  if (stock.buySignal === 'passed') return 'passed';
  if (stock.buySignal === 'waiting') return 'waiting';
  return 'holding';
}

const fmt = (n: number) => Math.round(n).toLocaleString('ko-KR');
const sg = (x: number) => `${x >= 0 ? '+' : '−'}${Math.abs(x).toFixed(1)}%`;
const shortDate = (d: string) => d.slice(2, 10).replace(/-/g, '.'); // 2025-11-03 → 25.11.03
const man = (n: number) => {
  if (n <= 0) return '-';
  if (n >= 1e8) return `${(n / 1e8).toFixed(1)}억`;
  if (n >= 1e4) return `${Math.round(n / 1e4).toLocaleString('ko-KR')}만`;
  return n.toLocaleString('ko-KR');
};

interface Row {
  stock: Stock;
  id: string;
  name: string;
  code: string;
  group: GroupKey;
  cur: number;
  avg: number;
  qty: number;
  value: number;
  invested: number;
  pl: number | null;
  firstAmt: number;
  firstQty: number;
  firstDate: string | null; // 1차 매수일 (YYYY-MM-DD, ''=날짜 미상, null=미보유)
  isRuleB: boolean;
  creditLabel: string | null;
  incomplete: boolean;
  mappingDiff: number;
  candle: number | null; // 시가 대비 % (signal/passed/waiting만)
  buyLv: number | null;
  buyP: number;
  buyDone: number;
  buyTotal: number;
  sellPct: number | null;
  sellP: number;
  sellDone: number;
  manualSell: boolean;
  inBuy: boolean;
  inSell: boolean;
  gapB: number | null; // 기준가 대비 현재가 %
  dropNeed: number | null; // 현재가에서 몇 % 내려야 매수 기준가
  riseNeed: number | null; // 현재가에서 몇 % 올라야 매도 목표가
  orderQty: number; // 현재가로 1차와 같은 금액을 살 때 수량
  orderAmt: number;
  posB: number | null;
  posS: number | null;
  posC: number;
  holdingTier: number;
}

function buildRow(stock: Stock, trades: Trade[], creditPositionsEnabled: boolean): Row {
  const cur = stock.currentPrice || 0;
  const avg = stock.avgPrice || 0;
  const qty = stock.totalQuantity || 0;
  const buyPlans = stock.buyPlans || [];
  const sellPlans = stock.sellPlans || [];
  const nextBuy = buyPlans.find((b) => !b.filled);
  const nextSell = sellPlans.find((s) => !s.filled);
  const group = getGroup(stock);

  const buyP = nextBuy?.price || 0;
  const sellP = nextSell?.price || 0;
  const hasCur = cur > 0;
  const inBuy = hasCur && buyP > 0 && cur <= buyP;
  const inSell = hasCur && sellP > 0 && cur >= sellP;
  const gapB = hasCur && buyP > 0 ? ((cur - buyP) / buyP) * 100 : null;
  const dropNeed = hasCur && buyP > 0 ? ((cur - buyP) / cur) * 100 : null;
  const riseNeed = hasCur && sellP > 0 ? ((sellP - cur) / cur) * 100 : null;

  const lo = Math.min(buyP || cur, cur) * 0.97;
  const hi = Math.max(sellP || cur, cur) * 1.03;
  const pos = (v: number) => (hi > lo ? Math.max(0, Math.min(100, ((v - lo) / (hi - lo)) * 100)) : 50);

  const open = stock.buySignalOpen || 0;
  const candle = group !== 'holding' && open > 0 && hasCur ? ((cur - open) / open) * 100 : null;

  // 주문 수량: 다음 차수 계획 금액(=1차 금액)을 현재가로 환산 (종목 상세와 같은 계산)
  const planAmt = nextBuy ? nextBuy.price * nextBuy.quantity : 0;
  const orderQty = planAmt > 0 && hasCur ? Math.round(planAmt / cur) : 0;

  let creditLabel: string | null = null;
  if (stock.isCreditTrade) {
    if (creditPositionsEnabled && Array.isArray(stock.positions)) {
      const hasCash = stock.positions.some((p) => p.type === 'cash');
      const hasCredit = stock.positions.some((p) => p.type === 'credit');
      creditLabel = hasCash && hasCredit ? '신혼합' : hasCredit ? '신' : null;
    } else {
      creditLabel = '신';
    }
  }

  const pl = avg > 0 && hasCur ? ((cur - avg) / avg) * 100 : null;
  const sellGapForTier = hasCur && sellP > 0 ? ((cur - sellP) / sellP) * 100 : null;
  const holdingTier = sellGapForTier !== null && sellGapForTier >= -2 ? 0 : (pl ?? 0) >= 3 ? 1 : 2;

  const nextBuyRule = nextBuy?.rule || stock.rule;

  return {
    stock,
    id: stock.id,
    name: stock.name,
    code: (stock.code || '').replace(/^A/, ''),
    group,
    cur,
    avg,
    qty,
    value: cur * qty,
    invested: avg * qty,
    pl,
    firstAmt: getFirstBuyAmt(stock),
    firstQty: getFirstBuyQty(stock),
    firstDate: getFirstBuyDate(stock, trades),
    isRuleB: nextBuyRule === 'B' || !!stock.ruleBActive,
    creditLabel,
    incomplete: checkIncomplete(stock, trades),
    mappingDiff: stock.mappingAuditDiff || 0,
    candle,
    buyLv: nextBuy ? nextBuy.level : null,
    buyP,
    buyDone: buyPlans.filter((b) => b.filled).length,
    buyTotal: buyPlans.length || 5,
    sellPct: nextSell ? nextSell.percent : null,
    sellP,
    sellDone: sellPlans.filter((s) => s.filled).length,
    manualSell: !!nextSell && nextSell.percent >= 25,
    inBuy,
    inSell,
    gapB,
    dropNeed,
    riseNeed,
    orderQty,
    orderAmt: orderQty * cur,
    posB: buyP > 0 ? pos(buyP) : null,
    posS: sellP > 0 ? pos(sellP) : null,
    posC: pos(cur),
    holdingTier,
  };
}

// ── 그룹 내 기본 정렬 (기존 우선순위 유지) ──
function candlePriority(r: Row) {
  if (r.candle === null || r.candle === 0) return 1;
  return r.candle > 0 ? 0 : 2;
}
function prioritySort(group: GroupKey) {
  return (a: Row, b: Row) => {
    if (group === 'signal' || group === 'waiting') {
      const pA = candlePriority(a);
      const pB = candlePriority(b);
      if (pA !== pB) return pA - pB;
      if (pA === 0) return (b.candle ?? 0) - (a.candle ?? 0);
      return (a.gapB ?? 999) - (b.gapB ?? 999);
    }
    if (group === 'passed') return (a.gapB ?? 999) - (b.gapB ?? 999);
    // 보유: 매도 임박 → 수익권 → 추가매수 근접
    if (a.holdingTier !== b.holdingTier) return a.holdingTier - b.holdingTier;
    if (a.holdingTier === 0) return (a.riseNeed ?? 999) - (b.riseNeed ?? 999);
    if (a.holdingTier === 1) return (b.pl ?? 0) - (a.pl ?? 0);
    if (a.gapB !== null && b.gapB !== null) return a.gapB - b.gapB;
    if (a.gapB !== null) return -1;
    if (b.gapB !== null) return 1;
    return (a.pl ?? 0) - (b.pl ?? 0);
  };
}
function customSort(key: SortKey) {
  return (a: Row, b: Row) => {
    switch (key) {
      case 'profit': return (b.pl ?? -999) - (a.pl ?? -999);
      case 'buyNear': return (a.dropNeed ?? 999) - (b.dropNeed ?? 999);
      case 'sellNear': return (a.riseNeed ?? 999) - (b.riseNeed ?? 999);
      case 'name': return a.name.localeCompare(b.name, 'ko');
      default: return 0;
    }
  };
}

const GROUP_DEFS: { key: GroupKey; title: string; desc: string; dot: string }[] = [
  { key: 'signal', title: '매수 실행', desc: '기준가 이하 + 오늘 양봉 → 종가 매수', dot: 'var(--buy)' },
  { key: 'passed', title: '신호 지남', desc: '신호 후 반등 중 · 기준가 근접 순', dot: 'var(--muted)' },
  { key: 'waiting', title: '양봉 대기', desc: '기준가 이하 · 음봉 → 첫 양봉에서 매수', dot: 'var(--warn)' },
  { key: 'holding', title: '보유', desc: '매도 임박 → 수익권 → 추가 매수 근접 순', dot: 'var(--text)' },
];

function readView(): ViewKey {
  try {
    return localStorage.getItem('taesan.list.view') === 'table' ? 'table' : 'card';
  } catch {
    return 'card';
  }
}

export default function StockList({ stocks, trades, watchItems = [], onSelect, onOpenWatchlist }: Props) {
  const featureFlags = useFeatureFlags();
  const [filter, setFilter] = useState<FilterKey>('all');
  const [sortKey, setSortKey] = useState<SortKey>('priority');
  const [query, setQuery] = useState('');
  const [view, setViewState] = useState<ViewKey>(readView);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});

  const setView = (v: ViewKey) => {
    setViewState(v);
    try { localStorage.setItem('taesan.list.view', v); } catch { /* 저장 불가 환경 무시 */ }
  };

  const rows = useMemo(() => {
    return stocks
      .filter((stock) => {
        if (!stock.name || !stock.name.trim()) return false;
        const hasFilled = (stock.buyPlans || []).some((b) => b.filled);
        if ((stock.totalQuantity || 0) === 0 && hasFilled) return false;
        return true;
      })
      .map((s) => buildRow(s, trades, !!featureFlags.creditPositionsEnabled));
  }, [stocks, trades, featureFlags.creditPositionsEnabled]);

  const by = useMemo(() => {
    const g: Record<GroupKey, Row[]> = { signal: [], passed: [], waiting: [], holding: [] };
    rows.forEach((r) => g[r.group].push(r));
    (Object.keys(g) as GroupKey[]).forEach((k) => g[k].sort(prioritySort(k)));
    return g;
  }, [rows]);

  // ── KPI ──
  const held = rows.filter((r) => r.qty > 0 && r.avg > 0 && r.cur > 0);
  const totalValue = held.reduce((t, r) => t + r.value, 0);
  const totalInvested = held.reduce((t, r) => t + r.invested, 0);
  const totalPl = totalValue - totalInvested;
  const totalPlPct = totalInvested > 0 ? (totalPl / totalInvested) * 100 : 0;
  const winCount = held.filter((r) => r.value > r.invested).length;
  const loseCount = held.filter((r) => r.value < r.invested).length;
  const lastQuoteAt = stocks.reduce((m, s) => Math.max(m, s.buySignalAt || 0), 0);

  // ── 지금 할 일 ──
  const signals = by.signal;
  const featured = signals[0];
  const holdingWithPlans = by.holding.filter((r) => r.qty > 0);
  const nearSell = holdingWithPlans.filter((r) => r.riseNeed !== null).sort((a, b) => (a.riseNeed ?? 0) - (b.riseNeed ?? 0)).slice(0, 3);
  const nearBuy = holdingWithPlans.filter((r) => r.dropNeed !== null && !r.inBuy).sort((a, b) => (a.dropNeed ?? 0) - (b.dropNeed ?? 0)).slice(0, 3);
  const imminent = [...nearSell, ...nearBuy].some((r) => (r.riseNeed !== null && r.riseNeed <= 3 && nearSell.includes(r)) || (r.dropNeed !== null && r.dropNeed <= 3 && nearBuy.includes(r)));

  // 관심종목 화면과 같은 4단계 기준 (진입가 이하 음봉 = 양봉 대기)
  const wc = watchCounts(watchItems);
  const watchRows = watchItems
    .filter((w) => w.status !== 'bought' && w.peakPrice > 0 && w.currentPrice > 0)
    .map((w) => {
      const target = Math.round(w.peakPrice * (1 + (w.targetPercent || -50) / 100));
      return { w, target, dist: ((w.currentPrice - target) / w.currentPrice) * 100 };
    })
    .sort((a, b) => a.dist - b.dist)
    .slice(0, 3);

  // ── 필터·검색·정렬 ──
  const q = query.trim().toLowerCase();
  const matches = (r: Row) => !q || r.name.toLowerCase().includes(q) || r.code.includes(q);
  const groups = GROUP_DEFS
    .filter((d) => filter === 'all' || filter === 'ruleB' || filter === d.key)
    .map((d) => {
      let list = by[d.key].filter(matches);
      if (filter === 'ruleB') list = list.filter((r) => r.isRuleB);
      if (sortKey !== 'priority') list = [...list].sort(customSort(sortKey));
      return { ...d, rows: list };
    })
    .filter((g) => g.rows.length > 0);

  const tabDefs: { key: FilterKey; label: string; count: number }[] = [
    { key: 'all', label: '전체', count: rows.length },
    { key: 'signal', label: '매수 실행', count: by.signal.length },
    { key: 'passed', label: '신호 지남', count: by.passed.length },
    { key: 'waiting', label: '양봉 대기', count: by.waiting.length },
    { key: 'holding', label: '보유', count: by.holding.length },
    { key: 'ruleB', label: '룰B', count: rows.filter((r) => r.isRuleB).length },
  ];

  const plClass = (v: number | null) => (v === null ? styles.muted : v >= 0 ? styles.gain : styles.loss);

  const badges = (r: Row) => (
    <>
      {r.creditLabel && <span className={styles.tagNeutral} title="신용/융자 보유">{r.creditLabel}</span>}
      {r.isRuleB && <span className={styles.tagWarn} title="룰B: 저점 기준 매수가 (×0.9)">룰B</span>}
      {r.incomplete && <span className={styles.tagWarn} title="매수 기록 불완전 — 클릭하여 체결 정보 입력">기록 확인</span>}
      {r.mappingDiff !== 0 && (
        <span className={styles.tagWarn} title="매매일지와 매도 슬롯 수량이 다릅니다">매핑 {r.mappingDiff > 0 ? '+' : ''}{r.mappingDiff}</span>
      )}
    </>
  );

  const statusChip = (r: Row) => {
    if (r.group === 'signal') return <span className={styles.statusBuy}>매수 실행</span>;
    if (r.group === 'waiting') return <span className={styles.statusWarn}>양봉 대기</span>;
    if (r.group === 'passed') return <span className={styles.statusNeutral}>신호 지남</span>;
    if (r.inSell) return <span className={styles.statusSell}>매도 도달</span>;
    return <span className={styles.statusNeutral}>{r.qty > 0 ? '보유' : '관찰'}</span>;
  };

  const firstBuyDate = (r: Row) => {
    if (r.firstDate === null) return null;
    if (!r.firstDate) return <span className={styles.firstDateNone} title="1차 매수일 기록이 없습니다">날짜 미상</span>;
    return <span className={styles.firstDate} title={`1차 매수일 ${r.firstDate}`}>{shortDate(r.firstDate)}</span>;
  };

  const candleText = (c: number | null) =>
    c === null ? null : <span className={c >= 0 ? styles.gain : styles.loss}>{c > 0 ? '양봉' : c < 0 ? '음봉' : '보합'} {sg(c)}</span>;

  const bar = (r: Row, thin = false) => (
    <span className={thin ? styles.barThin : styles.bar} aria-hidden="true">
      {r.posB !== null && <span className={styles.barBuyZone} style={{ width: `${r.posB}%` }} />}
      {r.posS !== null && <span className={styles.barSellZone} style={{ left: `${r.posS}%` }} />}
      {r.posB !== null && <span className={styles.barBuyTick} style={{ left: `${r.posB}%` }} />}
      {r.posS !== null && <span className={styles.barSellTick} style={{ left: `${r.posS}%` }} />}
      <span className={styles.barCur} style={{ left: `${r.posC}%` }} />
    </span>
  );

  const buyHead = (r: Row) => {
    if (r.buyLv === null) return <b className={styles.buy}>매수 5차 완료</b>;
    if (r.inBuy) return <b className={styles.buy}>{r.buyLv}차 매수 조건 충족</b>;
    return (
      <>
        <b className={styles.buy}>{r.buyLv}차 {fmt(r.buyP)}</b>{' '}
        <span className={r.dropNeed !== null && r.dropNeed <= 3 ? styles.buyStrong : styles.muted}>▼{(r.dropNeed ?? 0).toFixed(1)}%</span>
      </>
    );
  };
  const sellHead = (r: Row) => {
    if (r.sellPct === null) return <span className={styles.muted}>매도 계획 없음</span>;
    return (
      <>
        <span className={r.inSell || (r.riseNeed !== null && r.riseNeed <= 3) ? styles.sellStrong : styles.muted}>
          {r.inSell ? '도달' : `▲${(r.riseNeed ?? 0).toFixed(1)}%`}
        </span>{' '}
        <b className={styles.sell}>+{r.sellPct}% {fmt(r.sellP)}{r.manualSell ? ' · 수동' : ''}</b>
      </>
    );
  };

  const dots = (done: number, total: number, cls: string) => (
    <span className={styles.dots}>
      {Array.from({ length: total }).map((_, i) => (
        <span key={i} className={`${styles.dot} ${i < done ? cls : ''}`} />
      ))}
    </span>
  );

  const open = (id: string) => onSelect(id);
  const onKey = (id: string) => (e: KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(id); }
  };

  return (
    <div className={styles.root}>
      <div className={styles.wrap}>
        {/* ── 요약 ── */}
        <section className={styles.summary} aria-label="요약">
          <div>
            <div className={styles.titleRow}>
              <h1 className={styles.h1}>전체 리스트</h1>
            </div>
            <p className={styles.subtitle}>
              {lastQuoteAt > 0
                ? `시세 ${new Date(lastQuoteAt).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })} 기준 · 키움`
                : '키움 시세 기준'}
            </p>
          </div>
          <dl className={styles.kpis}>
            <div className={`${styles.kpi} ${styles.kpiWide}`}>
              <dt>평가손익</dt>
              <dd className={plClass(totalPl)}>
                <span className={styles.kpiNum}>{totalPl >= 0 ? '+' : '−'}{fmt(Math.abs(totalPl))}원</span>
                <span className={styles.kpiPct}>{sg(totalPlPct)}</span>
              </dd>
            </div>
            <div className={styles.kpi}>
              <dt>평가금액</dt>
              <dd><span className={styles.kpiNum}>{Math.round(totalValue / 1e4).toLocaleString('ko-KR')}만원</span></dd>
            </div>
            <div className={styles.kpi}>
              <dt>보유 종목</dt>
              <dd><span className={styles.kpiNum}>{held.length}종목</span></dd>
            </div>
            <div className={styles.kpi}>
              <dt>수익 / 손실</dt>
              <dd>
                <span className={`${styles.kpiNum} ${styles.gain}`}>{winCount}</span>
                <span className={styles.kpiSlash}> / </span>
                <span className={`${styles.kpiNum} ${styles.loss}`}>{loseCount}</span>
              </dd>
            </div>
          </dl>
        </section>

        {rows.length === 0 && <div className={styles.empty}>종목을 추가해주세요</div>}

        {/* ── 지금 할 일 ── */}
        {rows.length > 0 && (
          <section className={styles.todo} aria-label="지금 할 일">
            {/* 매수 실행 */}
            <article className={`${styles.panel} ${featured ? styles.panelBuy : ''}`}>
              <div className={styles.panelHead}>
                <span className={featured ? styles.statusBuy : styles.statusNeutral}>매수 실행</span>
                <h2 className={styles.h2}>{featured ? `오늘 종가 매수 ${signals.length}건` : '오늘 매수 실행 종목 없음'}</h2>
              </div>
              {!featured && (
                <p className={styles.panelNote}>기준가 이하에서 양봉이 나오면 여기에 표시되고 텔레그램으로 알려드립니다.</p>
              )}
              {featured && (
                <>
                  <button type="button" className={styles.featName} onClick={() => open(featured.id)}>
                    <span className={styles.featTitle}>{featured.name}</span>
                    <span className={styles.code}>{featured.code}</span>
                    {badges(featured)}
                  </button>
                  <div className={styles.featPrice}>
                    <span className={styles.buyStrong}>{featured.buyLv}차 매수 조건 충족</span>
                    <span className={`${styles.featBig} ${styles.buy}`}>{fmt(featured.cur)}</span>
                    <span className={styles.muted}>원 부근, 오늘 종가에 매수</span>
                  </div>
                  <dl className={styles.featStats}>
                    <div>
                      <dt>주문 수량</dt>
                      <dd className={styles.buy}>{featured.orderQty > 0 ? `${fmt(featured.orderQty)}주` : '-'}</dd>
                    </div>
                    <div>
                      <dt>{featured.buyLv}차 기준가</dt>
                      <dd>{fmt(featured.buyP)} <small className={styles.buy}>{featured.gapB !== null ? sg(featured.gapB) : ''}</small></dd>
                    </div>
                    <div>
                      <dt>예상 금액</dt>
                      <dd>≈{man(featured.orderAmt)}</dd>
                    </div>
                  </dl>
                  <div className={styles.featMeta}>
                    {candleText(featured.candle)}
                    <span className={styles.muted}>1차와 같은 금액 · 현재가로 수량 환산</span>
                  </div>
                  {signals.length > 1 && (
                    <div className={styles.miniList}>
                      {signals.slice(1).map((r) => (
                        <button key={r.id} type="button" className={styles.miniRow} onClick={() => open(r.id)}>
                          <span className={styles.miniName}>{r.name}</span>
                          <span className={styles.muted}>{r.buyLv}차 · {r.orderQty > 0 ? `${fmt(r.orderQty)}주` : '-'}</span>
                          <b className={styles.buy}>≈{fmt(r.cur)}</b>
                        </button>
                      ))}
                    </div>
                  )}
                  <button type="button" className={styles.btnPrimary} onClick={() => open(featured.id)}>
                    {featured.name} 상세 보기
                  </button>
                </>
              )}
            </article>

            {/* 양봉 대기 */}
            <article className={styles.panel}>
              <div className={styles.panelHead}>
                <span className={styles.statusWarn}>양봉 대기</span>
                <h2 className={styles.h2}>첫 양봉 나오면 매수 {by.waiting.length}건</h2>
              </div>
              <p className={styles.panelNote}>기준가 아래로 내려왔지만 오늘은 음봉입니다. 양봉으로 바뀌면 매수 실행으로 올라갑니다.</p>
              {by.waiting.length === 0 ? (
                <p className={styles.muted}>대기 중인 종목이 없습니다.</p>
              ) : (
                <div className={styles.miniList}>
                  {by.waiting.slice(0, 6).map((r) => (
                    <button key={r.id} type="button" className={styles.miniRow} onClick={() => open(r.id)}>
                      <span className={styles.miniNameBlock}>
                        <span className={styles.miniName}>{r.name}</span>
                        <span className={styles.miniSub}>
                          {r.buyLv}차 기준가 {fmt(r.buyP)} · <b className={styles.buy}>{r.gapB !== null ? sg(r.gapB) : ''}</b>
                        </span>
                      </span>
                      <span className={styles.miniCandle}>{candleText(r.candle)}</span>
                      <span className={styles.miniRight}>
                        <span className={styles.miniSub}>양봉 시 매수</span>
                        <b>≈{fmt(r.cur)}</b>
                      </span>
                    </button>
                  ))}
                  {by.waiting.length > 6 && (
                    <button type="button" className={styles.moreLink} onClick={() => setFilter('waiting')}>
                      양봉 대기 {by.waiting.length - 6}개 더 보기
                    </button>
                  )}
                </div>
              )}
            </article>

            {/* 다음 체결 후보 */}
            <article className={styles.panel}>
              <div className={styles.panelHeadBetween}>
                <h2 className={styles.h2}>다음 체결 후보</h2>
                <span className={styles.panelNoteInline}>{imminent ? '3% 이내 임박 종목 있음' : '3% 이내 임박 종목 없음'}</span>
              </div>
              <div>
                <h3 className={`${styles.h3} ${styles.sell}`}>매도 목표 가까운 순</h3>
                {nearSell.length === 0 && <p className={styles.muted}>-</p>}
                {nearSell.map((r) => (
                  <button key={r.id} type="button" className={styles.miniRow} onClick={() => open(r.id)}>
                    <span className={styles.miniName}>{r.name}</span>
                    <span className={styles.muted}>+{r.sellPct}% {fmt(r.sellP)}</span>
                    <b className={styles.sell}>{r.inSell ? '도달' : `▲${(r.riseNeed ?? 0).toFixed(1)}%`}</b>
                  </button>
                ))}
              </div>
              <div className={styles.divider}>
                <h3 className={`${styles.h3} ${styles.buy}`}>추가 매수 가까운 순</h3>
                {nearBuy.length === 0 && <p className={styles.muted}>-</p>}
                {nearBuy.map((r) => (
                  <button key={r.id} type="button" className={styles.miniRow} onClick={() => open(r.id)}>
                    <span className={styles.miniName}>{r.name}</span>
                    <span className={styles.muted}>{r.buyLv}차 {fmt(r.buyP)}</span>
                    <b className={styles.buy}>▼{(r.dropNeed ?? 0).toFixed(1)}%</b>
                  </button>
                ))}
              </div>
            </article>

            {/* 관심종목 */}
            <article className={styles.panel}>
              <div className={styles.panelHeadBetween}>
                <div className={styles.panelHead}>
                  <span className={styles.statusNeutral}>관심종목</span>
                  <h2 className={styles.h2}>1차 매수 접근</h2>
                </div>
                {onOpenWatchlist && (
                  <button type="button" className={styles.textBtn} onClick={onOpenWatchlist}>전체 보기</button>
                )}
              </div>
              <dl className={styles.watchStats}>
                {wc.ready > 0 && (
                  <div className={styles.watchReady}>
                    <dt>매수 실행</dt>
                    <dd>{wc.ready}</dd>
                  </div>
                )}
                <div className={styles.watchApproach}>
                  <dt>양봉 대기</dt>
                  <dd>{wc.waiting}</dd>
                </div>
                <div className={styles.watchWatch}>
                  <dt>접근중</dt>
                  <dd>{wc.approaching}</dd>
                </div>
                <div className={styles.watchWatch}>
                  <dt>감시중</dt>
                  <dd>{wc.watching}</dd>
                </div>
              </dl>
              <div>
                <h3 className={`${styles.h3} ${styles.muted}`}>1차 진입 지점에 가까운 순</h3>
                {watchRows.length === 0 && <p className={styles.muted}>-</p>}
                {watchRows.map(({ w, target, dist }) => (
                  <button key={w.id} type="button" className={styles.miniRow} onClick={onOpenWatchlist}>
                    <span className={styles.miniName}>{w.name}</span>
                    <span className={styles.muted}>1차 기준 {fmt(target)}</span>
                    <b className={styles.buy}>{dist <= 0 ? '도달' : `▼${dist.toFixed(1)}%`}</b>
                  </button>
                ))}
              </div>
            </article>
          </section>
        )}

        {/* ── 포지션 목록 ── */}
        {rows.length > 0 && (
          <section className={styles.listSection} aria-label="포지션 목록">
            <div className={styles.toolbar}>
              <div className={styles.chips} role="group" aria-label="상태 필터">
                {tabDefs.map((t) => (
                  <button
                    key={t.key}
                    type="button"
                    aria-pressed={filter === t.key}
                    className={filter === t.key ? styles.chipOn : styles.chip}
                    onClick={() => setFilter(t.key)}
                  >
                    {t.label} <span className={styles.chipCount}>{t.count}</span>
                  </button>
                ))}
              </div>
              <div className={styles.tools}>
                <div className={styles.segment} role="group" aria-label="보기 방식">
                  <button type="button" aria-pressed={view === 'card'} className={view === 'card' ? styles.segOn : styles.seg} onClick={() => setView('card')}>카드</button>
                  <button type="button" aria-pressed={view === 'table'} className={view === 'table' ? styles.segOn : styles.seg} onClick={() => setView('table')}>표</button>
                </div>
                <label className={styles.search}>
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
                  <span className={styles.srOnly}>종목 검색</span>
                  <input type="search" placeholder="종목명·코드 검색" value={query} onChange={(e) => setQuery(e.target.value)} />
                </label>
                <label className={styles.sortLabel}>
                  정렬
                  <select value={sortKey} onChange={(e) => setSortKey(e.target.value as SortKey)}>
                    <option value="priority">우선순위 (기본)</option>
                    <option value="profit">손익률</option>
                    <option value="buyNear">매수가 근접</option>
                    <option value="sellNear">매도가 근접</option>
                    <option value="name">종목명</option>
                  </select>
                </label>
              </div>
            </div>

            {groups.length === 0 && <div className={styles.empty}>조건에 맞는 종목이 없습니다</div>}

            {view === 'card' && (
              <div className={styles.groups}>
                {groups.map((g) => {
                  const isCollapsed = !!collapsed[g.key];
                  return (
                    <div key={g.key} className={styles.group}>
                      <button
                        type="button"
                        className={styles.groupHead}
                        aria-expanded={!isCollapsed}
                        onClick={() => setCollapsed((p) => ({ ...p, [g.key]: !p[g.key] }))}
                      >
                        <span className={styles.groupDot} style={{ background: g.dot }} />
                        <span className={styles.groupTitle}>{g.title}</span>
                        <span className={styles.groupCount}>{g.rows.length}</span>
                        <span className={styles.groupDesc}>— {g.desc}</span>
                        <span className={styles.groupArrow} aria-hidden="true">{isCollapsed ? '▸' : '▾'}</span>
                      </button>
                      {!isCollapsed && (
                        <div className={styles.cardGrid}>
                          {g.rows.map((r) => (
                            <div
                              key={r.id}
                              role="button"
                              tabIndex={0}
                              className={r.group === 'signal' ? styles.cardSignal : styles.card}
                              onClick={() => open(r.id)}
                              onKeyDown={onKey(r.id)}
                            >
                              <div className={styles.cardTop}>
                                <span className={styles.cardName}>
                                  <span className={styles.nameText}>{r.name}</span>
                                  <span className={styles.code}>{r.code}</span>
                                  {badges(r)}
                                </span>
                                <span className={styles.cardStatus}>
                                  {firstBuyDate(r)}
                                  {statusChip(r)}
                                </span>
                              </div>
                              <div className={styles.cardPriceRow}>
                                <span className={styles.cardPrice}>
                                  <span className={styles.cur}>{r.cur > 0 ? fmt(r.cur) : '-'}</span>
                                  <span className={`${styles.pl} ${plClass(r.pl)}`}>{r.pl !== null ? sg(r.pl) : '-'}</span>
                                </span>
                                {candleText(r.candle)}
                              </div>
                              <div className={styles.cardMeta}>
                                평단 {r.avg > 0 ? fmt(r.avg) : '-'} · 평가 {man(r.value)} · 1차 {man(r.firstAmt)}
                              </div>
                              <div className={styles.cardPlan}>
                                <div className={styles.planLabels}>
                                  <span>{buyHead(r)}</span>
                                  <span>{sellHead(r)}</span>
                                </div>
                                {bar(r, true)}
                                {r.inBuy && (
                                  <span className={styles.note}>
                                    {r.group === 'signal' ? '오늘 종가' : '양봉 나오면 종가'} ≈{fmt(r.cur)} 매수
                                    {r.orderQty > 0 ? ` · ${fmt(r.orderQty)}주` : ''} · 기준가 {fmt(r.buyP)}보다 {r.gapB !== null ? sg(r.gapB) : ''}
                                  </span>
                                )}
                              </div>
                              <div className={styles.cardFoot}>
                                <span className={styles.prog}>
                                  매수 {dots(r.buyDone, r.buyTotal, styles.dotBuy)}
                                  <b>{r.buyDone}/{r.buyTotal}</b>
                                  <span className={styles.progGap}>매도</span> {dots(r.sellDone, 5, styles.dotSell)}
                                  <b>{r.sellDone}/5</b>
                                </span>
                                <span>{fmt(r.qty)}주</span>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {view === 'table' && groups.length > 0 && (
              <div className={styles.tableWrap}>
                <div className={styles.table}>
                  <div className={`${styles.tr} ${styles.th}`}>
                    <span>종목</span>
                    <span>상태</span>
                    <span>현재가 · 평단</span>
                    <span>손익 · 평가/1차</span>
                    <span className={styles.thPlan}><span className={styles.buy}>다음 매수</span><span>● 현재가</span><span className={styles.sell}>다음 매도</span></span>
                    <span>차수 진행</span>
                    <span>잔고</span>
                  </div>
                  {groups.map((g) => (
                    <div key={g.key}>
                      <div className={styles.tgroup}>
                        <span className={styles.groupDot} style={{ background: g.dot }} />
                        <b>{g.title}</b>
                        <span className={styles.groupCount}>{g.rows.length}</span>
                        <span className={styles.groupDesc}>— {g.desc}</span>
                      </div>
                      {g.rows.map((r) => (
                        <div key={r.id} role="button" tabIndex={0} className={styles.tr} onClick={() => open(r.id)} onKeyDown={onKey(r.id)}>
                          <span className={styles.tdName}>
                            <span className={styles.cardName}><span className={styles.nameText}>{r.name}</span>{badges(r)}</span>
                            <span className={styles.code}>{r.code}</span>
                          </span>
                          <span className={styles.tdStack}>
                            {statusChip(r)}
                            <small>{candleText(r.candle)}</small>
                          </span>
                          <span className={styles.tdStack}>
                            <b className={styles.tdBig}>{r.cur > 0 ? fmt(r.cur) : '-'}</b>
                            <small className={styles.muted}>평단 {r.avg > 0 ? fmt(r.avg) : '-'}</small>
                          </span>
                          <span className={styles.tdStack}>
                            <b className={`${styles.tdBig} ${plClass(r.pl)}`}>{r.pl !== null ? sg(r.pl) : '-'}</b>
                            <small className={styles.muted}>{man(r.value)} / {man(r.firstAmt)}</small>
                          </span>
                          <span className={styles.tdPlan}>
                            <span className={styles.planLabels}>
                              <span>{buyHead(r)}</span>
                              <span>{sellHead(r)}</span>
                            </span>
                            {bar(r)}
                          </span>
                          <span className={styles.tdStack}>
                            <span className={styles.prog}>매수 {dots(r.buyDone, r.buyTotal, styles.dotBuy)}<b>{r.buyDone}/{r.buyTotal}</b></span>
                            <span className={styles.prog}>매도 {dots(r.sellDone, 5, styles.dotSell)}<b>{r.sellDone}/5</b></span>
                          </span>
                          <span className={styles.tdStack}>
                            <b>{fmt(r.qty)}주</b>
                            <small className={styles.muted}>1차 {fmt(r.firstQty)}주</small>
                          </span>
                        </div>
                      ))}
                    </div>
                  ))}
                </div>
              </div>
            )}

            <p className={styles.legend}>
              막대 읽는 법: 왼쪽 빨간 구간은 매수 구간, 오른쪽 파란 구간은 매도 구간, 검은 점은 현재가입니다. ▼·▲ 숫자는 현재가에서 몇 % 움직이면 체결되는지 보여줍니다.
              "조건 충족"은 이미 기준가 아래로 내려온 종목으로, 실제 매수는 양봉이 나온 날의 종가(≈ 현재가)로 이뤄집니다.
            </p>
          </section>
        )}
      </div>
    </div>
  );
}
