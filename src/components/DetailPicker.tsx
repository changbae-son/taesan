import { useMemo, useState } from 'react';
import type { Stock } from '../types';
import styles from './DetailPicker.module.css';

interface Props {
  stocks: Stock[];
  onSelect: (id: string) => void;
}

type Group = 'hold' | 'done' | 'watch';

const GROUP_LABEL: Record<Group, string> = {
  hold: '보유 중',
  done: '매매완료',
  watch: '관찰 (매수 전)',
};

function groupOf(s: Stock): Group {
  if ((s.totalQuantity || 0) > 0) return 'hold';
  if ((s.buyPlans || []).some((b) => b.filled) || (s.cycles || []).length > 0) return 'done';
  return 'watch';
}

// 종목 상세 — 아직 종목을 고르지 않았을 때 보여주는 선택 화면
export default function DetailPicker({ stocks, onSelect }: Props) {
  const [q, setQ] = useState('');

  const groups = useMemo(() => {
    const key = q.trim().toLowerCase();
    const list = stocks
      .filter((s) => s.name && s.name.trim())
      .filter((s) => !key || s.name.toLowerCase().includes(key) || (s.code || '').toLowerCase().includes(key));
    const out: Record<Group, Stock[]> = { hold: [], done: [], watch: [] };
    list.forEach((s) => out[groupOf(s)].push(s));
    out.hold.sort((a, b) => pnlPct(b) - pnlPct(a));
    out.done.sort((a, b) => a.name.localeCompare(b.name, 'ko'));
    out.watch.sort((a, b) => a.name.localeCompare(b.name, 'ko'));
    return out;
  }, [stocks, q]);

  const total = groups.hold.length + groups.done.length + groups.watch.length;
  const first = groups.hold[0] || groups.done[0] || groups.watch[0];

  return (
    <div className={styles.root}>
      <div className={styles.wrap}>
        <header className={styles.head}>
          <div>
            <h2 className={styles.title}>종목 상세</h2>
            <p className={styles.sub}>매수·매도 계획과 체결 기록을 볼 종목을 고르세요</p>
          </div>
          <input
            className={styles.search}
            placeholder="종목명 또는 코드"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && first) onSelect(first.id);
            }}
            aria-label="종목 찾기"

          />
        </header>

        {total === 0 && <p className={styles.empty}>‘{q}’에 맞는 종목이 없습니다.</p>}

        {(['hold', 'done', 'watch'] as Group[]).map((g) =>
          groups[g].length === 0 ? null : (
            <section key={g} className={styles.group}>
              <h3 className={styles.groupTitle}>
                {GROUP_LABEL[g]} <span>{groups[g].length}</span>
              </h3>
              <div className={styles.grid}>
                {groups[g].map((s) => {
                  const pct = pnlPct(s);
                  const stage = (s.buyPlans || []).filter((b) => b.filled).length;
                  return (
                    <button key={s.id} type="button" className={styles.item} onClick={() => onSelect(s.id)}>
                      <span className={styles.itemTop}>
                        <b>{s.name}</b>
                        {g === 'hold' && (
                          <span className={pct > 0 ? styles.gain : pct < 0 ? styles.loss : styles.muted}>
                            {pct > 0 ? '+' : ''}
                            {pct.toFixed(1)}%
                          </span>
                        )}
                      </span>
                      <span className={styles.itemMeta}>
                        {s.code && <span>{s.code.replace(/^A/, '')}</span>}
                        {g === 'hold' && <span>{stage}차 · {(s.totalQuantity || 0).toLocaleString()}주</span>}
                        {g === 'done' && (s.cycles || []).length > 0 && <span>사이클 {(s.cycles || []).length}회</span>}
                        {s.currentPrice > 0 && <span>{Math.round(s.currentPrice).toLocaleString()}원</span>}
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>
          )
        )}
      </div>
    </div>
  );
}

function pnlPct(s: Stock): number {
  const avg = Number(s.avgPrice) || 0;
  const cur = Number(s.currentPrice) || 0;
  return avg > 0 && cur > 0 ? ((cur - avg) / avg) * 100 : 0;
}
