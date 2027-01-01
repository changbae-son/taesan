import { useState, useEffect, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { doc, onSnapshot } from 'firebase/firestore';
import { db, serverFetch } from '../firebase';
import type { Stock, TabType, WatchItem } from '../types';
import { watchCounts, marketStatus } from '../utils/watchStatus';
import type { AlertPermission } from '../hooks/usePriceAlerts';
import styles from './AppNav.module.css';

// ─────────────────────────────────────────────────────────────
// 상단 메뉴바 (데스크톱) + 하단 탭바 (휴대폰) — 리디자인 3단계
//  예전 왼쪽 사이드바의 기능을 옮김:
//   메뉴 이동 · 종목 검색(바로 이동) · 키움 데이터 받기 · 매매갭 보정 · 종목 추가 · 동기화 시각
// ─────────────────────────────────────────────────────────────

interface Props {
  activeTab: TabType;
  onTab: (tab: TabType) => void;
  stocks: Stock[];
  watchItems: WatchItem[];
  onAddStock: (name: string) => void;
  onSelectStock: (id: string) => void;
  synced: boolean;
  creditTabEnabled: boolean;
  alertsOn: boolean;
  alertPermission: AlertPermission;
  onToggleAlerts: () => void;
}

interface SyncInfo {
  timestamp: number;
  stocks?: number;
  trades?: number;
}

const TAB_LABEL: Record<TabType, string> = {
  list: '전체 리스트',
  detail: '종목 상세',
  credit: '신용종목',
  journal: '매매 일지',
  dashboard: '통계',
  completed: '매매완료',
  watchlist: '관심종목',
  kiwoom: '키움 연동',
};

function formatSyncTime(ts?: number): string {
  if (!ts) return '-';
  const d = new Date(ts);
  const mm = (d.getMonth() + 1).toString().padStart(2, '0');
  const dd = d.getDate().toString().padStart(2, '0');
  const h = d.getHours().toString().padStart(2, '0');
  const m = d.getMinutes().toString().padStart(2, '0');
  return `${mm}.${dd} ${h}:${m}`;
}

const IconSync = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36" /><path d="M21 4v5h-5" /></svg>
);
const IconWrench = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94z" /></svg>
);
const IconPlus = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
);
const IconBell = ({ off }: { off?: boolean }) => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" /><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />{off && <path d="m3 3 18 18" />}</svg>
);
const IconSearch = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
);

export default function AppNav({ activeTab, onTab, stocks, watchItems, onAddStock, onSelectStock, synced, creditTabEnabled, alertsOn, alertPermission, onToggleAlerts }: Props) {
  // ── 장 상태 (1분마다 갱신) ──
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 60000);
    return () => clearInterval(t);
  }, []);
  const market = marketStatus(now);

  // ── 동기화 시각 ──
  const [autoSync, setAutoSync] = useState<SyncInfo | null>(null);
  const [manualSync, setManualSync] = useState<SyncInfo | null>(null);
  useEffect(() => {
    const unsub1 = onSnapshot(doc(db, 'settings', 'lastAutoSync'), (snap) => {
      if (snap.exists()) setAutoSync(snap.data() as SyncInfo);
    });
    const unsub2 = onSnapshot(doc(db, 'settings', 'lastManualSync'), (snap) => {
      if (snap.exists()) setManualSync(snap.data() as SyncInfo);
    });
    return () => { unsub1(); unsub2(); };
  }, []);
  const syncTitle = `자동 ${formatSyncTime(autoSync?.timestamp)} · ${autoSync?.stocks || 0}종목\n수동 ${formatSyncTime(manualSync?.timestamp)} · ${manualSync?.stocks || 0}종목 ${manualSync?.trades || 0}건`;

  // ── 키움 데이터 받기 / 매매갭 보정 (기존 사이드바와 같은 호출) ──
  const [kStatus, setKStatus] = useState<'idle' | 'loading' | 'success' | 'error'>('idle');
  const [kMsg, setKMsg] = useState('');
  const msgTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const finish = (ms: number) => {
    if (msgTimer.current) clearTimeout(msgTimer.current);
    msgTimer.current = setTimeout(() => { setKStatus('idle'); setKMsg(''); }, ms);
  };

  const handleKiwoomSync = async () => {
    setKStatus('loading');
    setKMsg('키움 데이터 수신 중...');
    try {
      const today = new Date().toISOString().slice(0, 10).replace(/-/g, '');
      // 최근 3개월 체결 내역 조회 (매수 내역 포함)
      const threeMonthsAgo = new Date();
      threeMonthsAgo.setMonth(threeMonthsAgo.getMonth() - 3);
      const startDate = threeMonthsAgo.toISOString().slice(0, 10).replace(/-/g, '');
      const res = await serverFetch(
        'https://asia-northeast3-teasan-f4c17.cloudfunctions.net/kiwoomSync',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ startDate, endDate: today }),
        }
      );
      const data = await res.json();
      if (data.success) {
        setKStatus('success');
        setKMsg(`동기화 완료! 종목 ${data.syncedStocks}개, 체결 ${data.syncedTrades}건`);
      } else {
        setKStatus('error');
        setKMsg(data.error || '동기화 실패');
      }
    } catch {
      setKStatus('error');
      setKMsg('키움 연동 설정이 필요합니다');
    }
    finish(5000);
  };

  // 매매갭 즉시 보정: kt00007 주문 정본 대조로 매도(부족/중복)+매수(중복/부족)를 함께
  //   교정 (16:10 자동과 동일 로직, 발견 즉시 수동 실행용)
  const handleGapFix = async () => {
    setKStatus('loading');
    setKMsg('매매갭 검사·보정 중...');
    try {
      const [sellRes, buyRes] = await Promise.all([
        serverFetch('https://asia-northeast3-teasan-f4c17.cloudfunctions.net/sellGapFix?apply=true').then((r) => r.json()),
        serverFetch('https://asia-northeast3-teasan-f4c17.cloudfunctions.net/buyGapFix?apply=true').then((r) => r.json()),
      ]);
      if (sellRes.success || buyRes.success) {
        setKStatus('success');
        const parts: string[] = [];
        const sGap = sellRes.gapFixed || 0; const sDup = sellRes.dupFixed || 0;
        const bDup = buyRes.buyDupFixed || 0; const bGap = buyRes.buyGapFixed || 0;
        if (sGap > 0) parts.push(`매도부족 ${sGap}건 (${(sellRes.fixes || []).map((f: { name: string }) => f.name).join(', ')})`);
        if (sDup > 0) parts.push(`매도중복 ${sDup}건 (${(sellRes.dupFixes || []).map((f: { name: string }) => f.name).join(', ')})`);
        if (bDup > 0) parts.push(`매수중복 ${bDup}건 (${(buyRes.buyDupFixes || []).map((f: { name: string }) => f.name).join(', ')})`);
        if (bGap > 0) parts.push(`매수부족 ${bGap}건 (${(buyRes.buyFixes || []).map((f: { name: string }) => f.name).join(', ')})`);
        setKMsg(parts.length ? parts.join(' · ') : '매매갭 없음 — 오늘 매수·매도 수량 정합 ✓');
      } else {
        setKStatus('error');
        setKMsg(sellRes.error || buyRes.error || '갭보정 실패');
      }
    } catch {
      setKStatus('error');
      setKMsg('갭보정 호출 실패');
    }
    finish(8000);
  };
  const busy = kStatus === 'loading';

  // ── 화면 알림 버튼 안내 ──
  const alertTitle = alertsOn
    ? alertPermission === 'granted'
      ? '화면 알림 켜짐 — 앱을 열어 둔 동안 목표가 도달 시 알림 (누르면 끄기)'
      : '화면 알림 켜짐 — 이 브라우저는 알림 권한이 없어 앱 안 메시지로 알림 (누르면 끄기)'
    : '화면 알림 꺼짐 — 누르면 켜기 (매수 기준가·매도 목표가·관심종목 진입가 도달 시)';

  // ── 종목 추가 ──
  const [showAdd, setShowAdd] = useState(false);
  const [newName, setNewName] = useState('');
  const addRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!showAdd) return;
    const onDown = (e: MouseEvent) => {
      if (addRef.current && !addRef.current.contains(e.target as Node)) setShowAdd(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [showAdd]);
  const submitAdd = () => {
    const n = newName.trim();
    if (!n) return;
    onAddStock(n);
    setNewName('');
    setShowAdd(false);
  };

  // ── 종목 검색 (바로 이동) ──
  const [query, setQuery] = useState('');
  const [searchOpen, setSearchOpen] = useState(false); // 휴대폰: 검색줄 펼침
  const [hi, setHi] = useState(0);
  const q = query.trim().toLowerCase();
  const tierOf = (s: Stock) => ((s.totalQuantity || 0) > 0 ? 0 : (s.buyPlans || []).some((b) => b.filled) ? 2 : 1);
  const results = q
    ? stocks
        .filter((s) => s.name && s.name.trim() && (s.name.toLowerCase().includes(q) || (s.code || '').toLowerCase().includes(q)))
        .sort((a, b) => tierOf(a) - tierOf(b) || a.name.localeCompare(b.name, 'ko'))
        .slice(0, 8)
    : [];
  const pick = (id: string) => {
    onSelectStock(id);
    setQuery('');
    setSearchOpen(false);
  };
  const onSearchKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setHi((h) => Math.min(h + 1, results.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setHi((h) => Math.max(h - 1, 0)); }
    else if (e.key === 'Enter' && results[hi]) { e.preventDefault(); pick(results[hi].id); }
    else if (e.key === 'Escape') { setQuery(''); setSearchOpen(false); }
  };

  // ── 배지 숫자 ──
  const completedCount = stocks.filter(
    (s) => s.name && s.name.trim() && (s.totalQuantity || 0) === 0 && (s.buyPlans || []).some((b) => b.filled)
  ).length;
  const wc = watchCounts(watchItems);
  const watchBadge = wc.ready > 0
    ? <span className={styles.badgeBuy}>매수 {wc.ready}</span>
    : wc.waiting > 0 ? <span className={styles.badgeWarn}>대기 {wc.waiting}</span> : null;

  const tabs: TabType[] = ['list', 'detail', ...(creditTabEnabled ? (['credit'] as TabType[]) : []), 'journal', 'dashboard', 'completed', 'watchlist', 'kiwoom'];

  // ── 휴대폰 더보기 시트 ──
  const [moreOpen, setMoreOpen] = useState(false);
  useEffect(() => {
    if (!moreOpen) return;
    const onKey = (e: globalThis.KeyboardEvent) => { if (e.key === 'Escape') setMoreOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [moreOpen]);
  const go = (tab: TabType) => { onTab(tab); setMoreOpen(false); };

  const searchBox = (id: string) => (
    <div className={styles.searchWrap}>
      <label className={styles.search} htmlFor={id}>
        <IconSearch />
        <span className={styles.srOnly}>종목 검색</span>
        <input
          id={id}
          type="search"
          placeholder="종목 검색 · 바로 이동"
          value={query}
          onChange={(e) => { setQuery(e.target.value); setHi(0); }}
          onKeyDown={onSearchKey}
          autoComplete="off"
          autoFocus={id === 'nav-search-m'}
          role="combobox"
          aria-expanded={results.length > 0}
          aria-controls={`${id}-list`}
        />
      </label>
      {results.length > 0 && (
        <ul className={styles.results} id={`${id}-list`} role="listbox">
          {results.map((s, i) => {
            const tier = tierOf(s);
            return (
              <li key={s.id} role="option" aria-selected={i === hi}>
                <button
                  type="button"
                  className={i === hi ? styles.resultOn : styles.result}
                  onMouseDown={(e) => e.preventDefault()}
                  onMouseEnter={() => setHi(i)}
                  onClick={() => pick(s.id)}
                >
                  <span className={styles.resultName}>{s.name}</span>
                  {s.code && <span className={styles.muted}>{s.code.replace(/^A/, '')}</span>}
                  <span className={tier === 0 ? styles.tagHeld : styles.tag}>{tier === 0 ? '보유' : tier === 2 ? '매매완료' : '관찰'}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {q && results.length === 0 && <div className={styles.noResult}>"{query}" 종목이 없습니다</div>}
    </div>
  );

  const addForm = (
    <div className={styles.addPop} role="dialog" aria-label="종목 추가">
      <label className={styles.fieldLabel} htmlFor="nav-add-name">종목명</label>
      <input
        id="nav-add-name"
        className={styles.input}
        placeholder="예: 삼성전자"
        value={newName}
        onChange={(e) => setNewName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') submitAdd();
          if (e.key === 'Escape') setShowAdd(false);
        }}
        autoFocus
      />
      <p className={styles.hint}>관심종목에 같은 이름이 있으면 최고점이 룰B 기준점으로 함께 저장됩니다.</p>
      <div className={styles.addBtns}>
        <button type="button" className={styles.btn} onClick={() => setShowAdd(false)}>취소</button>
        <button type="button" className={styles.btnPrimary} onClick={submitAdd} disabled={!newName.trim()}>추가</button>
      </div>
    </div>
  );

  const mobileMain: { tab: TabType; label: string; icon: ReactNode }[] = [
    { tab: 'list', label: '리스트', icon: <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01" /></svg> },
    { tab: 'watchlist', label: '관심', icon: <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true"><path d="m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z" /></svg> },
    { tab: 'journal', label: '일지', icon: <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20V3H6.5A2.5 2.5 0 0 0 4 5.5z" /><path d="M4 19.5A2.5 2.5 0 0 0 6.5 22H20v-5" /></svg> },
    { tab: 'dashboard', label: '통계', icon: <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 3v18h18" /><path d="m7 15 4-4 3 3 5-6" /></svg> },
  ];
  const mainTabOf = (t: TabType): TabType | 'more' => (t === 'detail' ? 'list' : ['list', 'watchlist', 'journal', 'dashboard'].includes(t) ? t : 'more');
  const mobileActive = mainTabOf(activeTab);

  return (
    <>
      <header className={styles.bar}>
        <div className={styles.inner}>
          <button type="button" className={styles.brand} onClick={() => onTab('list')} aria-label="태산 — 전체 리스트로">
            <span className={styles.logo}>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true"><path d="M3 19 10 7l4 6 2-3 5 9Z" /></svg>
            </span>
            <span className={styles.brandName}>태산</span>
            <span className={synced ? styles.syncOk : styles.syncBusy} title={synced ? '저장됨' : '저장 중...'} />
          </button>

          <nav className={styles.nav} aria-label="주요 메뉴">
            {tabs.map((t) => (
              <button
                key={t}
                type="button"
                className={activeTab === t ? styles.navOn : styles.navItem}
                aria-current={activeTab === t ? 'page' : undefined}
                onClick={() => onTab(t)}
              >
                {TAB_LABEL[t]}
                {t === 'completed' && completedCount > 0 && <span className={styles.badge}>{completedCount}</span>}
                {t === 'watchlist' && watchBadge}
              </button>
            ))}
          </nav>

          <div className={styles.tools}>
            <span className={styles.market} title="한국시간 기준 정규장 09:00–15:30">
              <span className={market.live ? styles.liveDot : styles.offDot} />
              <b>{market.label}</b><span className={styles.marketSub}> · {market.sub}</span>
            </span>
            <div className={styles.deskOnly}>{searchBox('nav-search')}</div>
            <button type="button" className={styles.iconBtnMobile} aria-label="종목 검색" aria-expanded={searchOpen} onClick={() => setSearchOpen((v) => !v)}>
              <IconSearch />
            </button>
            <button type="button" className={alertsOn ? `${styles.btn} ${styles.btnBellOn}` : styles.btn} onClick={onToggleAlerts} aria-pressed={alertsOn} aria-label={alertsOn ? '화면 알림 끄기' : '화면 알림 켜기'} title={alertTitle}>
              <IconBell off={!alertsOn} /><span className={styles.btnText}>{alertsOn ? '알림 켜짐' : '알림 꺼짐'}</span>
            </button>
            <button type="button" className={styles.btn} onClick={handleKiwoomSync} disabled={busy} aria-label="키움 동기화" title={`키움 체결·보유 데이터 받기\n${syncTitle}`}>
              <IconSync /><span className={styles.btnText}>{busy ? '처리 중…' : '키움 동기화'}</span>
            </button>
            <button type="button" className={`${styles.btn} ${styles.deskOnlyFlex}`} onClick={handleGapFix} disabled={busy} aria-label="매매갭 보정" title="오늘 매수·매도 수량을 키움 주문 정본(kt00007)과 대조해 부족·중복을 즉시 보정 (매일 16:10 자동 실행되는 것과 동일)">
              <IconWrench /><span className={styles.btnText}>매매갭 보정</span>
            </button>
            <div className={styles.addWrap} ref={addRef}>
              <button type="button" className={styles.btnPrimary} onClick={() => setShowAdd((v) => !v)} aria-expanded={showAdd} aria-label="종목 추가">
                <IconPlus /><span className={styles.btnText}>종목 추가</span>
              </button>
              {showAdd && addForm}
            </div>
          </div>
        </div>

        {searchOpen && <div className={styles.mobileSearch}>{searchBox('nav-search-m')}</div>}

        {kMsg && (
          <div className={kStatus === 'error' ? styles.msgError : kStatus === 'success' ? styles.msgOk : styles.msg} role="status">
            {kMsg}
          </div>
        )}
      </header>

      {/* ── 휴대폰 하단 탭바 ── */}
      <nav className={styles.bottom} aria-label="하단 메뉴">
        {mobileMain.map((m) => (
          <button
            key={m.tab}
            type="button"
            className={mobileActive === m.tab ? styles.bTabOn : styles.bTab}
            aria-current={mobileActive === m.tab ? 'page' : undefined}
            onClick={() => go(m.tab)}
          >
            <span className={styles.bIcon}>
              {m.icon}
              {m.tab === 'watchlist' && (wc.ready > 0 || wc.waiting > 0) && (
                <span className={wc.ready > 0 ? styles.bDotBuy : styles.bDotWarn}>{wc.ready > 0 ? wc.ready : wc.waiting}</span>
              )}
            </span>
            {m.label}
          </button>
        ))}
        <button
          type="button"
          className={mobileActive === 'more' ? styles.bTabOn : styles.bTab}
          aria-expanded={moreOpen}
          onClick={() => setMoreOpen(true)}
        >
          <span className={styles.bIcon}>
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true"><path d="M5 12h.01M12 12h.01M19 12h.01" /></svg>
          </span>
          더보기
        </button>
      </nav>

      {moreOpen && (
        <div className={styles.sheetBack} onClick={() => setMoreOpen(false)}>
          <div className={styles.sheet} role="dialog" aria-label="더보기" onClick={(e) => e.stopPropagation()}>
            <div className={styles.sheetHead}>
              <b>더보기</b>
              <button type="button" className={styles.iconBtn} aria-label="닫기" onClick={() => setMoreOpen(false)}>
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12" /></svg>
              </button>
            </div>
            <div className={styles.sheetGrid}>
              {(['detail', 'completed', ...(creditTabEnabled ? (['credit'] as TabType[]) : []), 'kiwoom'] as TabType[]).map((t) => (
                <button key={t} type="button" className={activeTab === t ? styles.sheetItemOn : styles.sheetItem} onClick={() => go(t)}>
                  {TAB_LABEL[t]}
                  {t === 'completed' && completedCount > 0 && <span className={styles.badge}>{completedCount}</span>}
                </button>
              ))}
            </div>
            <button type="button" className={styles.sheetAction} onClick={() => { setMoreOpen(false); void handleGapFix(); }} disabled={busy}>
              <IconWrench /> 매매갭 보정 <span className={styles.muted}>오늘 수량을 키움 주문 정본과 대조</span>
            </button>
            <dl className={styles.syncList}>
              <div><dt>자동 동기화</dt><dd>{formatSyncTime(autoSync?.timestamp)} · {autoSync?.stocks || 0}종목</dd></div>
              <div><dt>수동 동기화</dt><dd>{formatSyncTime(manualSync?.timestamp)} · {manualSync?.stocks || 0}종목 {manualSync?.trades || 0}건</dd></div>
            </dl>
          </div>
        </div>
      )}
    </>
  );
}
