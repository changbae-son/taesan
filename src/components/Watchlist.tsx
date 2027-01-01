import { useState, useEffect, useRef, type CSSProperties, type MouseEvent as ReactMouseEvent } from 'react';
import type { Stock, WatchItem } from '../types';
import { serverFetch } from '../firebase';
import { watchState, type WatchGroup } from '../utils/watchStatus';
import styles from './Watchlist.module.css';

// ─────────────────────────────────────────────────────────────
// 관심종목 (리디자인)
//  - 1차 진입 = 최고점 × (1 + targetPercent)  (기본 −50%) 이후 첫 양봉 종가
//  - 상단: 상태 요약(필터 겸용) + "지금 볼 종목"(매수 준비·진입 임박)
//  - 하단: 검색·조건 필터·정렬 + 리스트(기본)/카드 보기
//    리스트: 한 종목 = 한 줄, 종목명·▾를 누르면 그 자리에서 펼쳐 최고점 수정·삭제
//  색 규칙: 상승·매수 빨강 / 하락·매도 파랑
// ─────────────────────────────────────────────────────────────

interface StockSearchResult {
  name: string;
  code: string;
  market: string;
}

interface Props {
  items: WatchItem[];
  stocks?: Stock[];
  onAdd: (name: string, code: string, peakPrice: number, peakPriceDate?: string) => Promise<string>;
  onRemove: (id: string) => void;
  onUpdatePeakPrice: (id: string, peakPrice: number, peakPriceDate?: string) => Promise<void>;
  onRegisterStock?: (name: string) => void; // 1차 매수 후 보유 종목으로 등록
  onOpenStock?: (id: string) => void;
}

type GroupKey = WatchGroup;
type FilterKey = 'all' | GroupKey | 'yang' | 'held';
type SortKey = 'near' | 'drop' | 'mcap' | 'candle' | 'name';
type ViewKey = 'list' | 'card';

// 시가총액 표기: 1조 미만 "743억", 이상 "5.8조" (10조↑는 정수)
function formatMarketCap(eok?: number): string | null {
  const v = Number(eok) || 0;
  if (v <= 0) return null;
  if (v >= 10000) {
    const jo = v / 10000;
    return `${jo >= 10 ? Math.round(jo).toLocaleString() : jo.toFixed(1).replace(/\.0$/, '')}조`;
  }
  return `${Math.round(v).toLocaleString()}억`;
}

const fmt = (n: number) => Math.round(n).toLocaleString('ko-KR');
const sg = (x: number) => `${x >= 0 ? '+' : '−'}${Math.abs(x).toFixed(1)}%`;

interface Row {
  item: WatchItem;
  group: GroupKey;
  cur: number;
  hasPrice: boolean;
  drop: number; // 최고점 대비 % (음수)
  target: number; // 1차 진입가
  toTarget: number | null; // 현재가에서 진입가까지 % (양수 = 더 내려야 함)
  progress: number; // 목표 하락폭 대비 진행률 0~100
  candle: number | null; // 시가 대비 %
  day: number | null; // 전일 대비 %
  pos: number; // 막대 위치 (진입가=0, 최고점=100)
  holdingId: string | null; // 이미 보유 종목으로 등록된 경우 stock id
}

function buildRow(item: WatchItem, stocks: Stock[]): Row {
  const cur = Number(item.currentPrice) || 0;
  const peak = Number(item.peakPrice) || 0;
  const tp = Number(item.targetPercent) || -50;
  // 상태 4단계·진입가·하락률·캔들은 공통 계산 (리스트 화면·상단 메뉴 배지와 같은 기준)
  const { group, hasPrice, target, drop, candle } = watchState(item);
  const toTarget = hasPrice ? ((cur - target) / cur) * 100 : null;
  const progress = hasPrice ? Math.max(0, Math.min(100, (Math.abs(Math.min(drop, 0)) / Math.abs(tp)) * 100)) : 0;
  const day = item.prevClose > 0 && cur > 0 ? ((cur - item.prevClose) / item.prevClose) * 100 : null;
  const span = peak - target;
  const pos = hasPrice && span > 0 ? Math.max(0, Math.min(100, ((cur - target) / span) * 100)) : 100;
  const held = stocks.find((s) => (item.code && (s.code || '').replace(/^A/, '') === item.code) || s.name === item.name);
  const holdingId = held && ((held.totalQuantity || 0) > 0 || (held.buyPlans || []).some((b) => b.filled)) ? held.id : null;
  return { item, group, cur, hasPrice, drop, target, toTarget, progress, candle, day, pos, holdingId };
}

const GROUP_DEFS: { key: GroupKey; title: string; desc: string; dot: string }[] = [
  { key: 'ready', title: '매수 실행', desc: '진입가 이하 + 오늘 양봉 → 종가에 1차 매수', dot: 'var(--buy)' },
  { key: 'waiting', title: '양봉 대기', desc: '진입가 도달 · 음봉 → 첫 양봉에서 1차 매수', dot: 'var(--warn)' },
  { key: 'approaching', title: '접근중', desc: '최고점 대비 −40% ~ 진입가', dot: 'var(--text)' },
  { key: 'watching', title: '감시중', desc: '최고점 대비 하락 추적', dot: 'var(--muted)' },
];

const GROUP_ORDER: Record<GroupKey, number> = { ready: 0, waiting: 1, approaching: 2, watching: 3 };
// 진입가와의 거리(위·아래 모두 절대값) — 가까울수록 먼저
const nearKey = (r: Row) => (r.toTarget === null ? 999 : Math.abs(r.toTarget));

function readView(): ViewKey {
  try {
    return localStorage.getItem('taesan.watch.view') === 'card' ? 'card' : 'list';
  } catch {
    return 'list';
  }
}

export default function Watchlist({ items, stocks = [], onAdd, onRemove, onUpdatePeakPrice, onRegisterStock, onOpenStock }: Props) {
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [peakPrice, setPeakPrice] = useState('');
  const [peakDate, setPeakDate] = useState('');
  const [searchResults, setSearchResults] = useState<StockSearchResult[]>([]);
  const [showDropdown, setShowDropdown] = useState(false);
  const [highlightIdx, setHighlightIdx] = useState(-1);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const peakPriceRef = useRef<HTMLInputElement>(null);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [openRows, setOpenRows] = useState<Record<string, boolean>>({});
  const [showAllWatching, setShowAllWatching] = useState(false);
  const toggleRow = (id: string) => setOpenRows((p) => ({ ...p, [id]: !p[id] }));
  const [showAddForm, setShowAddForm] = useState(false);
  const [filter, setFilter] = useState<FilterKey>('all');
  const [sortKey, setSortKey] = useState<SortKey>('near');
  const [view, setViewState] = useState<ViewKey>(readView);

  const setView = (v: ViewKey) => {
    setViewState(v);
    try { localStorage.setItem('taesan.watch.view', v); } catch { /* 저장 불가 환경 무시 */ }
  };

  // 관심종목 리스트 내 검색 (실시간 필터)
  const [filterQuery, setFilterQuery] = useState('');

  // 조건 필터 (시총/하락률/현재가/진행률)
  const [fMcapMin, setFMcapMin] = useState('');
  const [fMcapMax, setFMcapMax] = useState('');
  const [fDropMin, setFDropMin] = useState('');
  const [fPriceMin, setFPriceMin] = useState('');
  const [fProgMin, setFProgMin] = useState('');
  const [showFilter, setShowFilter] = useState(false);

  const resetFilters = () => {
    setFMcapMin(''); setFMcapMax(''); setFDropMin('');
    setFPriceMin(''); setFProgMin('');
  };
  const filterActive = !!(fMcapMin || fMcapMax || fDropMin || fPriceMin || fProgMin);

  // 정적 종목 리스트 로드 (한 번만)
  const stockListRef = useRef<[string, string, string][]>([]);
  const [stockListLoaded, setStockListLoaded] = useState(false);

  useEffect(() => {
    // 라이브 마스터(stockCodesList) 우선 — 사명변경·신규상장 즉시 반영. 실패 시 정적 파일로 폴백.
    const load = async () => {
      try {
        const res = await serverFetch(`https://asia-northeast3-teasan-f4c17.cloudfunctions.net/stockCodesList?t=${Date.now()}`, { cache: 'no-store' });
        const data = (await res.json()) as [string, string, string][];
        if (Array.isArray(data) && data.length > 0) {
          stockListRef.current = data;
          setStockListLoaded(true);
          return;
        }
        throw new Error('empty');
      } catch {
        try {
          const r2 = await fetch('/stock_codes.json');
          stockListRef.current = (await r2.json()) as [string, string, string][];
          setStockListLoaded(true);
        } catch { /* 최종 실패: 검색 비활성 */ }
      }
    };
    load();
  }, []);

  // 종목명 입력 시 로컬 검색
  useEffect(() => {
    if (!name.trim() || !stockListLoaded) {
      setSearchResults([]);
      setShowDropdown(false);
      return;
    }
    const q = name.trim().toLowerCase();
    const exact: StockSearchResult[] = [];
    const startsWith: StockSearchResult[] = [];
    const includes: StockSearchResult[] = [];
    for (const [n, c, m] of stockListRef.current) {
      const nl = n.toLowerCase();
      if (nl === q) exact.push({ name: n, code: c, market: m });
      else if (nl.startsWith(q)) startsWith.push({ name: n, code: c, market: m });
      else if (nl.includes(q) || c.includes(name.trim())) includes.push({ name: n, code: c, market: m });
    }
    const results = [...exact, ...startsWith, ...includes].slice(0, 15);
    setSearchResults(results);
    setShowDropdown(results.length > 0);
    setHighlightIdx(-1);
  }, [name, stockListLoaded]);

  // 외부 클릭 시 드롭다운 닫기
  useEffect(() => {
    const handleClick = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setShowDropdown(false);
      }
    };
    document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, []);

  const [dupWarning, setDupWarning] = useState('');

  const handleSelectStock = (result: StockSearchResult) => {
    setName(result.name);
    setCode(result.code);
    setShowDropdown(false);
    setHighlightIdx(-1);
    const existing = items.find((item) => item.code === result.code);
    if (existing) {
      setDupWarning(`"${result.name}" 은(는) 이미 등록된 종목입니다.`);
    } else {
      setDupWarning('');
      setTimeout(() => peakPriceRef.current?.focus(), 50);
    }
  };

  const handleAdd = async () => {
    if (!name.trim() || !peakPrice) return;
    if (code && items.some((item) => item.code === code)) {
      setDupWarning('이미 등록된 종목입니다.');
      return;
    }
    await onAdd(name.trim(), code.trim(), parseInt(peakPrice), peakDate || undefined);
    setName('');
    setCode('');
    setPeakPrice('');
    setPeakDate('');
    setDupWarning('');
    setSearchResults([]);
    setShowAddForm(false);
  };

  const [editingPeakId, setEditingPeakId] = useState<string | null>(null);
  const [editingPeakValue, setEditingPeakValue] = useState('');
  const [editingPeakDate, setEditingPeakDate] = useState('');

  const handlePeakClick = (item: WatchItem) => {
    setEditingPeakId(item.id);
    setEditingPeakValue(String(item.peakPrice));
    setEditingPeakDate(item.peakPriceDate || '');
  };

  const handlePeakSave = async (id: string) => {
    const val = parseInt(editingPeakValue);
    if (!isNaN(val) && val > 0) {
      await onUpdatePeakPrice(id, val, editingPeakDate || undefined);
    }
    setEditingPeakId(null);
  };

  const handleRemove = (item: WatchItem) => {
    if (confirm(`"${item.name}"을(를) 관심종목에서 삭제할까요?`)) onRemove(item.id);
  };

  const handleRegister = (r: Row) => {
    if (!onRegisterStock) return;
    if (confirm(
      `"${r.item.name}"을(를) 보유 종목으로 등록할까요?\n\n` +
      `1차 매수를 체결한 뒤에 등록하세요. 최고점 ${fmt(r.item.peakPrice)}원` +
      `${r.item.peakPriceDate ? ` (${r.item.peakPriceDate})` : ''}이 룰B 기준점으로 함께 저장됩니다.`
    )) {
      onRegisterStock(r.item.name);
    }
  };

  // 종목명/종목코드 클릭 복사
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const handleCopy = async (text: string, key: string, e: ReactMouseEvent) => {
    e.stopPropagation();
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); } catch { /* 복사 실패 무시 */ }
      document.body.removeChild(ta);
    }
    if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
    setCopiedKey(key);
    copiedTimerRef.current = setTimeout(() => setCopiedKey(null), 1200);
  };

  const [refreshing, setRefreshing] = useState(false);
  const [refreshMsg, setRefreshMsg] = useState('');

  const handleRefresh = async () => {
    setRefreshing(true);
    setRefreshMsg('가격 업데이트 중...');
    try {
      const res = await serverFetch(
        'https://asia-northeast3-teasan-f4c17.cloudfunctions.net/watchlistRefresh',
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }
      );
      const data = await res.json();
      setRefreshMsg(data.success ? `${data.updated}종목 가격 업데이트 완료` : (data.error || '업데이트 실패'));
    } catch {
      setRefreshMsg('업데이트 실패');
    }
    setRefreshing(false);
    setTimeout(() => setRefreshMsg(''), 4000);
  };

  // ── 행 계산 ──
  const allRows = items.map((it) => buildRow(it, stocks));
  const counts = {
    ready: allRows.filter((r) => r.group === 'ready').length,
    waiting: allRows.filter((r) => r.group === 'waiting').length,
    approaching: allRows.filter((r) => r.group === 'approaching').length,
    watching: allRows.filter((r) => r.group === 'watching').length,
    yang: allRows.filter((r) => r.candle !== null && r.candle > 0).length,
    held: allRows.filter((r) => r.holdingId).length,
  };
  const lastUpdated = items.reduce((m, it) => Math.max(m, it.updatedAt || 0), 0);

  // 지금 볼 종목: 매수 준비 전부 + 진입가 5% 이내 접근 종목
  const focusRows = allRows
    .filter((r) => r.hasPrice && (r.group === 'ready' || r.group === 'waiting' || (r.toTarget !== null && r.toTarget <= 5)))
    .sort((a, b) => GROUP_ORDER[a.group] - GROUP_ORDER[b.group] || nearKey(a) - nearKey(b))
    .slice(0, 8);

  // 검색·조건 필터
  const filterQ = filterQuery.trim().toLowerCase();
  const mcapMin = parseFloat(fMcapMin) || 0;
  const mcapMax = parseFloat(fMcapMax) || 0;
  const dropMin = parseFloat(fDropMin) || 0;
  const priceMin = parseFloat(fPriceMin) || 0;
  const progMin = parseFloat(fProgMin) || 0;
  const rows = allRows.filter((r) => {
    const it = r.item;
    if (filterQ && !it.name.toLowerCase().includes(filterQ) && !(it.code || '').toLowerCase().includes(filterQ)) return false;
    const mcap = Number(it.marketCapEok) || 0;
    if (mcapMin > 0 && mcap < mcapMin) return false;
    if (mcapMax > 0 && (mcap === 0 || mcap > mcapMax)) return false;
    if (dropMin > 0 && r.drop > -dropMin) return false;
    if (priceMin > 0 && r.cur < priceMin) return false;
    if (progMin > 0 && r.progress < progMin) return false;
    if (filter === 'yang' && !(r.candle !== null && r.candle > 0)) return false;
    if (filter === 'held' && !r.holdingId) return false;
    return true;
  });

  const sorter = (a: Row, b: Row) => {
    switch (sortKey) {
      case 'drop': return a.drop - b.drop;
      case 'mcap': return (Number(b.item.marketCapEok) || 0) - (Number(a.item.marketCapEok) || 0);
      case 'candle': return (b.candle ?? -999) - (a.candle ?? -999);
      case 'name': return a.item.name.localeCompare(b.item.name, 'ko');
      default: return nearKey(a) - nearKey(b);
    }
  };

  const searching = !!filterQ || filterActive || filter !== 'all';
  const groups = GROUP_DEFS
    .filter((d) => filter === 'all' || filter === 'yang' || filter === 'held' || filter === d.key)
    .map((d) => ({ ...d, rows: rows.filter((r) => r.group === d.key).sort(sorter) }))
    .filter((g) => g.rows.length > 0);

  const tabDefs: { key: FilterKey; label: string; count: number }[] = [
    { key: 'all', label: '전체', count: items.length },
    { key: 'ready', label: '매수 실행', count: counts.ready },
    { key: 'waiting', label: '양봉 대기', count: counts.waiting },
    { key: 'approaching', label: '접근중', count: counts.approaching },
    { key: 'watching', label: '감시중', count: counts.watching },
    { key: 'yang', label: '오늘 양봉', count: counts.yang },
    { key: 'held', label: '보유 중', count: counts.held },
  ];
  // 감시중은 길어서 처음엔 10개만 (검색·필터 중엔 전부)
  const WATCH_LIMIT = 10;
  const limitRows = (g: { key: GroupKey; rows: Row[] }) =>
    g.key === 'watching' && !showAllWatching && !searching ? g.rows.slice(0, WATCH_LIMIT) : g.rows;
  const moreButton = (g: { key: GroupKey; rows: Row[] }) =>
    g.key === 'watching' && !searching && g.rows.length > WATCH_LIMIT ? (
      <div className={styles.moreRow}>
        <button type="button" className={styles.btnSmall} onClick={() => setShowAllWatching((v) => !v)}>
          {showAllWatching ? '접기' : `감시중 ${g.rows.length - WATCH_LIMIT}종목 더 보기`}
        </button>
      </div>
    ) : null;
  const noReadyNote = view === 'list' && filter === 'all' && !searching && counts.ready === 0;

  // ── 렌더 조각 ──
  const statusChip = (g: GroupKey) =>
    g === 'ready' ? <span className={styles.stBuy}>매수 실행</span>
      : g === 'waiting' ? <span className={styles.stWarn}>양봉 대기</span>
      : g === 'approaching' ? <span className={styles.stApproach}>접근중</span>
      : <span className={styles.stNeutral}>감시중</span>;

  const candleText = (c: number | null) =>
    c === null ? <span className={styles.muted}>시가 정보 없음</span>
      : <span className={c > 0 ? styles.gain : c < 0 ? styles.loss : styles.muted}>{c > 0 ? '양봉' : c < 0 ? '음봉' : '보합'} {sg(c)}</span>;

  const distText = (r: Row) => {
    if (r.toTarget === null) return <span className={styles.muted}>시세 없음</span>;
    if (r.toTarget <= 0) return <b className={styles.buy}>도달 · 진입가보다 {sg(((r.cur - r.target) / r.target) * 100)}</b>;
    return <span className={r.toTarget <= 5 ? styles.buyStrong : styles.muted}>▼{r.toTarget.toFixed(1)}% 남음</span>;
  };

  const nameBlock = (r: Row) => {
    const it = r.item;
    const mc = formatMarketCap(it.marketCapEok);
    return (
      <span className={styles.nameBlock}>
        <button
          type="button"
          className={styles.nameBtn}
          onClick={(e) => handleCopy(it.name, `${it.id}-name`, e)}
          title="클릭하여 종목명 복사"
        >
          {it.name}
          {copiedKey === `${it.id}-name` && <span className={styles.copied}>복사됨</span>}
        </button>
        {it.code && (
          <button
            type="button"
            className={styles.codeBtn}
            onClick={(e) => handleCopy(it.code, `${it.id}-code`, e)}
            title="클릭하여 종목코드 복사"
          >
            {it.code}
            {copiedKey === `${it.id}-code` && <span className={styles.copied}>복사됨</span>}
          </button>
        )}
        {mc && (
          <span
            className={styles.mcap}
            title={it.marketCapAt
              ? `시총 기준: ${new Date(it.marketCapAt).toLocaleString('ko-KR', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}`
              : '시가총액'}
          >
            {mc}
          </span>
        )}
        {r.holdingId && <span className={styles.held}>보유 중</span>}
      </span>
    );
  };

  const bar = (r: Row) => (
    <span className={styles.bar} aria-hidden="true">
      <span className={styles.barFill} style={{ width: `${100 - r.pos}%` }} />
      <span className={styles.barTarget} />
      <span className={styles.barCur} style={{ left: `${r.pos}%` }} />
    </span>
  );

  const peakEditor = (r: Row) => (
    <div className={styles.peakEdit} onClick={(e) => e.stopPropagation()}>
      <input
        type="number"
        aria-label="최고점 가격"
        value={editingPeakValue}
        onChange={(e) => setEditingPeakValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') handlePeakSave(r.item.id);
          if (e.key === 'Escape') setEditingPeakId(null);
        }}
        autoFocus
      />
      <input
        type="date"
        aria-label="최고점 날짜"
        value={editingPeakDate}
        onChange={(e) => setEditingPeakDate(e.target.value)}
      />
      <button type="button" className={styles.btnSmallPrimary} onClick={() => handlePeakSave(r.item.id)}>저장</button>
      <button type="button" className={styles.btnSmall} onClick={() => setEditingPeakId(null)}>취소</button>
    </div>
  );

  const rowActions = (r: Row) => (
    <span className={styles.actions}>
      {r.holdingId && onOpenStock ? (
        <button type="button" className={styles.btnSmall} onClick={() => onOpenStock(r.holdingId as string)}>보유 상세</button>
      ) : (r.group === 'ready' || r.group === 'waiting') && onRegisterStock ? (
        <button type="button" className={r.group === 'ready' ? styles.btnSmallPrimary : styles.btnSmall} onClick={() => handleRegister(r)}>보유 등록</button>
      ) : null}
      <button type="button" className={styles.btnSmall} onClick={() => handlePeakClick(r.item)}>최고점 수정</button>
      <button type="button" className={styles.btnIcon} onClick={() => handleRemove(r.item)} aria-label={`${r.item.name} 삭제`} title="관심종목에서 삭제">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12" /></svg>
      </button>
    </span>
  );

  return (
    <div className={styles.root}>
      <div className={styles.wrap}>
        {/* ── 헤더 ── */}
        <section className={styles.head}>
          <div>
            <h1 className={styles.h1}>관심종목</h1>
            <p className={styles.subtitle}>
              최고점 대비 −50%(1차 진입가) 이후 첫 양봉 종가에 1차 매수 · 매일 15:10 자동 체크
              {lastUpdated > 0 && ` · 가격 ${new Date(lastUpdated).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })} 기준`}
            </p>
          </div>
          <div className={styles.headActions}>
            <button type="button" className={styles.btn} onClick={handleRefresh} disabled={refreshing || items.length === 0}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36" /><path d="M21 4v5h-5" /></svg>
              {refreshing ? '업데이트 중…' : '현재가 업데이트'}
            </button>
            <button type="button" className={styles.btnPrimary} onClick={() => setShowAddForm((v) => !v)} aria-expanded={showAddForm}>
              {showAddForm ? '닫기' : '+ 종목 추가'}
            </button>
          </div>
        </section>

        {refreshMsg && <div className={styles.toastLine} role="status">{refreshMsg}</div>}

        {/* ── 추가 폼 ── */}
        {showAddForm && (
          <section className={styles.addCard} aria-label="관심종목 추가">
            <div className={styles.addGrid}>
              <div className={styles.nameWrap} ref={dropdownRef}>
                <label className={styles.fieldLabel} htmlFor="watch-add-name">종목명</label>
                <input
                  id="watch-add-name"
                  className={styles.input}
                  placeholder="종목명 검색 (한글)"
                  value={name}
                  onChange={(e) => { setName(e.target.value); setCode(''); setDupWarning(''); }}
                  onFocus={() => searchResults.length > 0 && setShowDropdown(true)}
                  onKeyDown={(e) => {
                    if (showDropdown && searchResults.length > 0) {
                      if (e.key === 'ArrowDown') {
                        e.preventDefault();
                        setHighlightIdx((prev) => Math.min(prev + 1, searchResults.length - 1));
                      } else if (e.key === 'ArrowUp') {
                        e.preventDefault();
                        setHighlightIdx((prev) => Math.max(prev - 1, 0));
                      } else if (e.key === 'Enter' && highlightIdx >= 0) {
                        e.preventDefault();
                        handleSelectStock(searchResults[highlightIdx]);
                      } else if (e.key === 'Escape') {
                        setShowDropdown(false);
                        setHighlightIdx(-1);
                      }
                    } else if (e.key === 'Enter' && code) {
                      e.preventDefault();
                      peakPriceRef.current?.focus();
                    }
                  }}
                  lang="ko"
                  style={{ imeMode: 'active' } as CSSProperties}
                  autoFocus
                />
                {showDropdown && searchResults.length > 0 && (
                  <div className={styles.dropdown} role="listbox">
                    {searchResults.map((r, idx) => {
                      const isDup = items.some((item) => item.code === r.code);
                      return (
                        <div
                          key={r.code}
                          role="option"
                          aria-selected={idx === highlightIdx}
                          className={`${styles.dropdownItem} ${idx === highlightIdx ? styles.dropdownHighlight : ''} ${isDup ? styles.dropdownDup : ''}`}
                          onClick={() => handleSelectStock(r)}
                          onMouseEnter={() => setHighlightIdx(idx)}
                        >
                          <span className={styles.dropdownName}>{r.name}</span>
                          <span className={styles.dropdownCode}>{r.code}</span>
                          <span className={styles.dropdownMarket}>{r.market}</span>
                          {isDup && <span className={styles.dupBadge}>등록됨</span>}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
              <div>
                <label className={styles.fieldLabel} htmlFor="watch-add-code">종목코드</label>
                <input
                  id="watch-add-code"
                  className={styles.input}
                  placeholder="자동 입력"
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  readOnly={!!code && searchResults.some((r) => r.code === code)}
                />
              </div>
              <div>
                <label className={styles.fieldLabel} htmlFor="watch-add-peak">최고점 가격</label>
                <input
                  id="watch-add-peak"
                  ref={peakPriceRef}
                  className={styles.input}
                  placeholder="원"
                  type="number"
                  value={peakPrice}
                  onChange={(e) => setPeakPrice(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && handleAdd()}
                />
              </div>
              <div>
                <label className={styles.fieldLabel} htmlFor="watch-add-date">최고점 날짜</label>
                <input
                  id="watch-add-date"
                  className={styles.input}
                  type="date"
                  title="기준 최고가 날짜 (룰B 저점추적 시작일)"
                  value={peakDate}
                  onChange={(e) => setPeakDate(e.target.value)}
                />
              </div>
              <button type="button" className={styles.btnPrimary} onClick={handleAdd} disabled={!!dupWarning || !name.trim() || !peakPrice}>추가</button>
            </div>
            {peakPrice && parseInt(peakPrice) > 0 && (
              <p className={styles.addHint}>1차 진입가 ≈ <b className={styles.buy}>{fmt(parseInt(peakPrice) * 0.5)}원</b> (최고점 −50%) · 최고점 날짜는 룰B 저점 추적 시작일로 쓰입니다.</p>
            )}
            {dupWarning && <p className={styles.dupWarning}>{dupWarning}</p>}
          </section>
        )}

        {items.length === 0 ? (
          <div className={styles.empty}>
            관심종목을 추가해주세요.<br />매일 15:10에 자동으로 매수 조건을 체크합니다.
          </div>
        ) : (
          <>
            {/* ── 지금 볼 종목 (카드 보기 전용 — 리스트는 맨 위부터 우선순위 순) ── */}
            {view === 'card' && (
            <section className={styles.focus} aria-label="지금 볼 종목">
              <div className={styles.sectionHead}>
                <h2 className={styles.h2}>지금 볼 종목</h2>
                <span className={styles.muted}>매수 실행 · 양봉 대기 + 진입가까지 5% 이내 · 진입가에 가까운 순</span>
              </div>
              {focusRows.length === 0 ? (
                <p className={styles.focusEmpty}>진입가 5% 이내로 다가온 종목이 없습니다. 가장 가까운 종목은 아래 목록 맨 위에 있습니다.</p>
              ) : (
                <div className={styles.focusGrid}>
                  {focusRows.map((r) => {
                    const yang = r.candle !== null && r.candle > 0;
                    const reached = r.toTarget !== null && r.toTarget <= 0;
                    const verdict = reached && yang ? '오늘 양봉 · 종가 1차 매수 조건'
                      : reached ? '진입가 도달 · 첫 양봉 대기'
                      : `진입가까지 ▼${(r.toTarget ?? 0).toFixed(1)}%`;
                    return (
                      <article key={r.item.id} className={reached && yang ? styles.focusCardHot : styles.focusCard}>
                        <div className={styles.cardTop}>
                          {nameBlock(r)}
                          {statusChip(r.group)}
                        </div>
                        <div className={styles.focusPrice}>
                          <span className={styles.cur}>{fmt(r.cur)}</span>
                          {candleText(r.candle)}
                        </div>
                        <p className={reached ? styles.verdictHot : styles.verdict}>{verdict}</p>
                        <dl className={styles.focusStats}>
                          <div><dt>1차 진입가</dt><dd className={styles.buy}>{fmt(r.target)}</dd></div>
                          <div><dt>최고점</dt><dd>{fmt(r.item.peakPrice)}</dd></div>
                          <div><dt>하락률</dt><dd>{sg(r.drop)}</dd></div>
                        </dl>
                        {r.holdingId && onOpenStock ? (
                          <button type="button" className={styles.btnSmall} onClick={() => onOpenStock(r.holdingId as string)}>보유 상세 보기</button>
                        ) : r.group === 'ready' && onRegisterStock ? (
                          <button type="button" className={styles.btnSmallPrimary} onClick={() => handleRegister(r)}>1차 매수 후 보유 등록</button>
                        ) : null}
                      </article>
                    );
                  })}
                </div>
              )}
            </section>
            )}

            {/* ── 목록 ── */}
            <section className={styles.listSection} aria-label="관심종목 목록">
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
                    <button type="button" aria-pressed={view === 'list'} className={view === 'list' ? styles.segOn : styles.seg} onClick={() => setView('list')}>리스트</button>
                    <button type="button" aria-pressed={view === 'card'} className={view === 'card' ? styles.segOn : styles.seg} onClick={() => setView('card')}>카드</button>
                  </div>
                  <label className={styles.search}>
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
                    <span className={styles.srOnly}>관심종목 검색</span>
                    <input type="search" placeholder="종목명·코드 검색" value={filterQuery} onChange={(e) => setFilterQuery(e.target.value)} />
                  </label>
                  <button
                    type="button"
                    className={filterActive ? styles.btnOn : styles.btn}
                    aria-expanded={showFilter}
                    onClick={() => setShowFilter((v) => !v)}
                  >
                    조건 필터{filterActive ? ' ●' : ''}
                  </button>
                  <label className={styles.sortLabel}>
                    정렬
                    <select value={sortKey} onChange={(e) => setSortKey(e.target.value as SortKey)}>
                      <option value="near">진입가 가까운 순</option>
                      <option value="drop">하락률 큰 순</option>
                      <option value="candle">오늘 상승률 순</option>
                      <option value="mcap">시총 큰 순</option>
                      <option value="name">종목명</option>
                    </select>
                  </label>
                </div>
              </div>

              {showFilter && (
                <div className={styles.filterBar}>
                  <label className={styles.filterField}>
                    시총
                    <input type="number" inputMode="numeric" placeholder="이상" value={fMcapMin} onChange={(e) => setFMcapMin(e.target.value)} />
                    ~
                    <input type="number" inputMode="numeric" placeholder="이하" value={fMcapMax} onChange={(e) => setFMcapMax(e.target.value)} />
                    억
                  </label>
                  <label className={styles.filterField}>
                    하락률 ≥
                    <input type="number" inputMode="numeric" placeholder="예: 40" value={fDropMin} onChange={(e) => setFDropMin(e.target.value)} />
                    %
                  </label>
                  <label className={styles.filterField}>
                    현재가 ≥
                    <input type="number" inputMode="numeric" placeholder="원" value={fPriceMin} onChange={(e) => setFPriceMin(e.target.value)} />
                    원
                  </label>
                  <label className={styles.filterField}>
                    진행률 ≥
                    <input type="number" inputMode="numeric" placeholder="예: 80" value={fProgMin} onChange={(e) => setFProgMin(e.target.value)} />
                    %
                  </label>
                  <span className={styles.muted}>{rows.length} / {items.length}종목</span>
                  {filterActive && <button type="button" className={styles.btnSmall} onClick={resetFilters}>필터 초기화</button>}
                </div>
              )}

              {groups.length === 0 && (
                <div className={styles.empty}>
                  {filterQuery && <>"<strong>{filterQuery}</strong>" </>}조건에 맞는 종목이 없습니다.
                  {filterActive && (
                    <div style={{ marginTop: 10 }}>
                      <button type="button" className={styles.btnSmall} onClick={resetFilters}>필터 초기화</button>
                    </div>
                  )}
                </div>
              )}

              {view === 'card' && (
                <div className={styles.groups}>
                  {groups.map((g) => {
                    const isCollapsed = !searching && !!collapsed[g.key];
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
                          <span className={styles.groupArrow} aria-hidden="true">{isCollapsed ? '▸ 펼치기' : '▾'}</span>
                        </button>
                        {!isCollapsed && (
                          <div className={styles.cardGrid}>
                            {limitRows(g).map((r) => (
                              <article key={r.item.id} className={r.group === 'ready' ? styles.cardReady : styles.card}>
                                <div className={styles.cardTop}>
                                  {nameBlock(r)}
                                  {statusChip(r.group)}
                                </div>
                                <div className={styles.cardPriceRow}>
                                  <span className={styles.cardPrice}>
                                    <span className={styles.cur}>{r.cur > 0 ? fmt(r.cur) : '-'}</span>
                                    {r.day !== null && <span className={r.day >= 0 ? styles.gain : styles.loss}>전일 {sg(r.day)}</span>}
                                  </span>
                                  <span className={styles.small}>{candleText(r.candle)}</span>
                                </div>
                                <div className={styles.plan}>
                                  <div className={styles.planLabels}>
                                    <span><b className={styles.buy}>1차 {fmt(r.target)}</b> {distText(r)}</span>
                                    <span className={styles.muted}>최고 {fmt(r.item.peakPrice)}</span>
                                  </div>
                                  {bar(r)}
                                  <div className={styles.planFoot}>
                                    <span>최고점 대비 <b className={r.drop <= -45 ? styles.buy : ''}>{r.hasPrice ? sg(r.drop) : '-'}</b> · 진행 {r.progress.toFixed(0)}%</span>
                                    <span>{r.item.peakPriceDate || ''}</span>
                                  </div>
                                </div>
                                {editingPeakId === r.item.id ? peakEditor(r) : rowActions(r)}
                              </article>
                            ))}
                          </div>
                        )}
                        {!isCollapsed && moreButton(g)}
                      </div>
                    );
                  })}
                </div>
              )}

              {view === 'list' && (groups.length > 0 || noReadyNote) && (
                <div className={styles.listWrap}>
                  <div className={styles.list}>
                    <div className={`${styles.lgrid} ${styles.lhead}`}>
                      <span>종목</span>
                      <span className={styles.right}>오늘 캔들</span>
                      <span className={styles.right}>현재가 · 전일</span>
                      <span className={`${styles.right} ${styles.colDrop}`}>최고점 대비</span>
                      <span>1차 진입가까지 <span className={styles.lheadNote}>(왼쪽 끝 = 진입가)</span></span>
                      <span className={`${styles.right} ${styles.colEntry}`}>1차 진입가</span>
                      <span className={styles.right}>작업</span>
                    </div>

                    {noReadyNote && (
                      <div className={styles.lgroup}>
                        <div className={styles.lgroupHead}>
                          <span className={styles.groupDot} style={{ background: 'var(--buy)' }} />
                          <b>매수 실행</b>
                          <span className={styles.groupCount}>0</span>
                          <span className={styles.groupDesc}>진입가 이하 + 오늘 양봉 → 오늘 종가에 1차 매수</span>
                        </div>
                        <p className={styles.lempty}>지금 매수 실행 종목 없음 — 양봉 대기 {counts.waiting}종목 중 양봉이 나오면 여기로 올라옵니다.</p>
                      </div>
                    )}

                    {groups.map((g) => {
                      const isCollapsed = !searching && !!collapsed[g.key];
                      return (
                        <div key={g.key} className={styles.lgroup}>
                          <div className={styles.lgroupHead}>
                            <button
                              type="button"
                              className={styles.lgroupBtn}
                              aria-expanded={!isCollapsed}
                              onClick={() => setCollapsed((p) => ({ ...p, [g.key]: !p[g.key] }))}
                            >
                              <svg className={isCollapsed ? styles.chevClosed : styles.chev} width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
                              <span className={styles.groupDot} style={{ background: g.dot }} />
                              <b>{g.title}</b>
                              <span className={g.key === 'ready' ? styles.groupCountBuy : g.key === 'waiting' ? styles.groupCountWarn : styles.groupCount}>{g.rows.length}</span>
                            </button>
                            <span className={styles.groupDesc}>{g.desc}</span>
                          </div>
                          {!isCollapsed && limitRows(g).map((r) => {
                            const it = r.item;
                            const open = !!openRows[it.id];
                            const mc = formatMarketCap(it.marketCapEok);
                            const reached = r.toTarget !== null && r.toTarget <= 0;
                            const vsEntry = r.hasPrice ? ((r.cur - r.target) / r.target) * 100 : null;
                            const dotCls = reached ? styles.ldotBuy : r.group === 'approaching' ? styles.ldotWarn : styles.ldot;
                            const headline = !r.hasPrice ? '시세 없음 — 현재가 업데이트가 필요합니다'
                              : r.group === 'ready' ? '진입가 도달 + 오늘 양봉 — 오늘 종가에 1차 매수'
                              : r.group === 'waiting' ? '진입가 도달 · 오늘 음봉 — 첫 양봉이 나오는 날 종가에 1차 매수'
                              : r.group === 'approaching' ? `접근 구간 — 진입가까지 ▼${(r.toTarget ?? 0).toFixed(1)}% 남음`
                              : `하락 추적 중 — 최고점 대비 ${sg(r.drop)}`;
                            return (
                              <div key={it.id} className={r.group === 'ready' ? styles.lrowReady : open ? styles.lrowOpen : styles.lrow}>
                                <div className={styles.lgrid}>
                                  <div className={styles.lname}>
                                    <span className={styles.lnameTop}>
                                      <button
                                        type="button"
                                        className={styles.lnameBtn}
                                        aria-expanded={open}
                                        onClick={() => toggleRow(it.id)}
                                      >
                                        {it.name}
                                      </button>
                                      {r.holdingId && <span className={styles.heldTag}>보유</span>}
                                      {mc && <span className={styles.lmcapMobile}>{mc}</span>}
                                    </span>
                                    <span className={styles.lsub}>{it.code || '코드 없음'}{mc ? ` · 시총 ${mc}` : ''}</span>
                                  </div>
                                  <span className={styles.lcandle}>{r.candle === null ? <span className={styles.muted}>—</span> : candleText(r.candle)}</span>
                                  <span className={styles.lprice}>
                                    <b>{r.cur > 0 ? fmt(r.cur) : '시세 없음'}</b>
                                    {r.day !== null && <small className={r.day >= 0 ? styles.gain : styles.loss}>전일 {sg(r.day)}</small>}
                                  </span>
                                  <span className={styles.ldrop}>
                                    <b className={reached ? styles.buy : ''}>{r.hasPrice ? sg(r.drop) : '—'}</b>
                                    <small className={styles.muted}>고 {fmt(it.peakPrice)}{it.peakPriceDate ? ` · ${it.peakPriceDate.slice(5)}` : ''}</small>
                                  </span>
                                  <span className={styles.ldist}>
                                    <span className={styles.lbar} aria-hidden="true">
                                      <span className={styles.lbarZone} />
                                      <span className={styles.lbarTarget} />
                                      <span className={dotCls} style={{ left: `${r.pos}%` }} />
                                    </span>
                                    <span className={styles.ldistText}>{distText(r)}</span>
                                  </span>
                                  <span className={styles.lentry}>{fmt(r.target)}</span>
                                  <span className={styles.lact}>
                                    {r.holdingId && onOpenStock ? (
                                      <button type="button" className={styles.btnSmall} onClick={() => onOpenStock(r.holdingId as string)}>보유 상세 →</button>
                                    ) : (r.group === 'ready' || r.group === 'waiting') && onRegisterStock ? (
                                      <button type="button" className={r.group === 'ready' ? styles.btnSmallPrimary : styles.btnSmall} onClick={() => handleRegister(r)}>보유 등록</button>
                                    ) : null}
                                    <button
                                      type="button"
                                      className={open ? styles.chevBtnOn : styles.chevBtn}
                                      aria-expanded={open}
                                      aria-label={`${it.name} ${open ? '접기' : '펼치기'}`}
                                      onClick={() => toggleRow(it.id)}
                                    >
                                      <svg className={open ? styles.chevUp : styles.chev} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
                                    </button>
                                  </span>
                                </div>

                                {open && (
                                  <div className={styles.lmore}>
                                    <div className={styles.lmoreBox}>
                                      <p className={reached ? styles.verdictHot : styles.verdict}>{headline}</p>
                                      <span className={styles.bigBar} aria-hidden="true">
                                        <span className={styles.bigZone} />
                                        <span className={styles.bigTick} style={{ left: '10%' }} />
                                        <span className={styles.bigTick} style={{ left: '20%' }} />
                                        <span className={styles.bigTarget} />
                                        <span className={reached ? styles.bigDotBuy : r.group === 'approaching' ? styles.bigDotWarn : styles.bigDot} style={{ left: `${r.pos}%` }} />
                                      </span>
                                      <span className={styles.bigLabels}>
                                        <span><b className={styles.buy}>1차 {fmt(r.target)}</b> (−50%)</span>
                                        <span className={styles.muted}>−45% {fmt(it.peakPrice * 0.55)} · −40% {fmt(it.peakPrice * 0.6)}</span>
                                        <span>최고점 <b>{fmt(it.peakPrice)}</b></span>
                                      </span>
                                    </div>
                                    <dl className={styles.lstats}>
                                      <div><dt>현재가</dt><dd>{r.cur > 0 ? fmt(r.cur) : '—'}</dd></div>
                                      <div><dt>진입가 대비</dt><dd className={reached ? styles.buy : ''}>{vsEntry === null ? '—' : sg(vsEntry)}</dd></div>
                                      <div><dt>최고점 날짜</dt><dd>{it.peakPriceDate || '날짜 없음'}</dd></div>
                                      <div><dt>오늘 캔들</dt><dd>{r.candle === null ? '—' : candleText(r.candle)}</dd></div>
                                      <div><dt>전일 대비</dt><dd className={r.day === null ? '' : r.day >= 0 ? styles.gain : styles.loss}>{r.day === null ? '—' : sg(r.day)}</dd></div>
                                      <div><dt>진행률</dt><dd>{r.progress.toFixed(0)}%</dd></div>
                                    </dl>
                                    <div className={styles.lmoreActs}>
                                      {r.holdingId && onOpenStock ? (
                                        <button type="button" className={styles.btnSmall} onClick={() => onOpenStock(r.holdingId as string)}>보유 상세 보기</button>
                                      ) : (r.group === 'ready' || r.group === 'waiting') && onRegisterStock ? (
                                        <button type="button" className={r.group === 'ready' ? styles.btnSmallPrimary : styles.btnSmall} onClick={() => handleRegister(r)}>1차 매수 후 보유 등록</button>
                                      ) : null}
                                      {editingPeakId === it.id ? peakEditor(r) : (
                                        <button type="button" className={styles.btnSmall} onClick={() => handlePeakClick(it)}>최고점 수정</button>
                                      )}
                                      <button type="button" className={styles.btnSmall} onClick={(e) => handleCopy(it.name, `${it.id}-name`, e)}>
                                        {copiedKey === `${it.id}-name` ? '복사됨 ✓' : '종목명 복사'}
                                      </button>
                                      {it.code && (
                                        <button type="button" className={styles.btnSmall} onClick={(e) => handleCopy(it.code, `${it.id}-code`, e)}>
                                          {copiedKey === `${it.id}-code` ? '복사됨 ✓' : '코드 복사'}
                                        </button>
                                      )}
                                      <button type="button" className={styles.btnDanger} onClick={() => handleRemove(it)}>관심종목에서 삭제</button>
                                    </div>
                                  </div>
                                )}
                              </div>
                            );
                          })}
                          {!isCollapsed && moreButton(g)}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              <p className={styles.legend}>
                막대 읽는 법: 오른쪽 끝이 최고점, 왼쪽 빨간 선이 1차 진입가(최고점 −50%), 점이 현재가입니다. 주황 구간은 −40% ~ 진입가(접근중)입니다.
                {view === 'list' && ' 종목명이나 ▾를 누르면 그 자리에서 펼쳐져 최고점 수정 · 복사 · 삭제를 할 수 있습니다.'}
                "양봉 대기"는 진입가 아래로 내려왔지만 오늘 음봉인 종목이고, 양봉이 나오면 "매수 실행"으로 바뀌어 그날 종가에 1차 매수합니다.
              </p>
            </section>
          </>
        )}
      </div>
    </div>
  );
}
