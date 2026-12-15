import type { Stock, SellPlan } from '../types';
import styles from './DetailOverview.module.css';

// ─────────────────────────────────────────────────────────────
// 종목 상세 상단 (리디자인 2단계)
//  - 오늘 할 일(판단 카드) · 내 포지션 · 가격 지도
//  - 표시 전용: 데이터를 바꾸지 않는다. 계산값은 StockDetail에서 받아 그대로 쓴다.
// ─────────────────────────────────────────────────────────────

interface Props {
  stock: Stock;
  pendingSells: SellPlan[]; // 아직 체결 안 된 수익 매도 단계 (StockDetail 배너와 같은 기준)
  profitPercent: number;
  profitAmount: number;
  isTradeCompleted: boolean;
  realizedProfit: number;
  realizedProfitPct: number;
  actualAvgPrice: number;
  avgPriceDiffers: boolean;
  filledBuys: number;
}

const fmt = (n: number) => Math.round(n).toLocaleString('ko-KR');
const sg = (x: number) => `${x >= 0 ? '+' : '−'}${Math.abs(x).toFixed(1)}%`;
const man = (n: number) => {
  if (n <= 0) return '-';
  if (n >= 1e8) return `${(n / 1e8).toFixed(2)}억`;
  if (n >= 1e4) return `${(n / 1e4).toFixed(1)}만`;
  return n.toLocaleString('ko-KR');
};

type Tone = 'buy' | 'warn' | 'sell' | 'neutral';

export default function DetailOverview({
  stock,
  pendingSells,
  profitPercent,
  profitAmount,
  isTradeCompleted,
  realizedProfit,
  realizedProfitPct,
  actualAvgPrice,
  avgPriceDiffers,
  filledBuys,
}: Props) {
  const cur = stock.currentPrice || 0;
  const hasCur = cur > 0;
  const buyPlans = stock.buyPlans || [];
  const pendingBuys = buyPlans.filter((b) => !b.filled);
  const nextBuy = pendingBuys[0];
  const afterBuy = pendingBuys[1];
  const nextSell = pendingSells[0];

  // 현재가에서 목표까지 거리 (+면 위, −면 아래)
  const distPct = (p: number) => (hasCur && p > 0 ? ((p - cur) / cur) * 100 : null);
  const distLabel = (p: number) => {
    const d = distPct(p);
    if (d === null) return '';
    return `${d >= 0 ? '▲' : '▼'}${Math.abs(d).toFixed(1)}%`;
  };

  const buyReached = !!nextBuy && hasCur && cur <= nextBuy.price;
  const sellReached = !!nextSell && hasCur && cur >= nextSell.price;
  const open = stock.buySignalOpen || 0;
  const candle = stock.buySignal && open > 0 && hasCur ? ((cur - open) / open) * 100 : null;

  // 주문 수량: 다음 차수 계획 금액(=1차 금액)을 현재가로 환산 (기존 "현재가 매수 시" 계산과 동일)
  const planAmt = nextBuy ? nextBuy.price * nextBuy.quantity : 0;
  const orderQty = nextBuy && hasCur && planAmt > 0 ? Math.round(planAmt / cur) : 0;
  const qtyAdj = nextBuy ? orderQty - nextBuy.quantity : 0;
  const isRuleB = (nextBuy?.rule || stock.rule) === 'B';
  const bottom = stock.bottomPrice || 0;

  // ── 판단 ──
  let tone: Tone = 'neutral';
  let headline = '관망 — 다음 체결 지점까지 대기';
  let showOrder = false;
  if (isTradeCompleted) {
    headline = '매매 완료 — 재진입 조건 추적 중';
  } else if (stock.buySignal === 'signal' && nextBuy) {
    tone = 'buy';
    headline = `${nextBuy.level}차 매수 조건 충족 — 오늘 종가에 매수`;
    showOrder = true;
  } else if (stock.buySignal === 'waiting' && nextBuy) {
    tone = 'warn';
    headline = `${nextBuy.level}차 기준가 도달 — 첫 양봉 나오면 종가 매수`;
    showOrder = true;
  } else if (sellReached && nextSell) {
    tone = 'sell';
    headline = nextSell.percent >= 25
      ? `+${nextSell.percent}% 매도 목표 도달 — 수동 매도 판단`
      : `+${nextSell.percent}% 매도 목표 도달`;
  } else if (buyReached && nextBuy) {
    tone = 'warn';
    headline = `${nextBuy.level}차 기준가 도달 — 양봉 확인 필요`;
    showOrder = true;
  } else if (stock.buySignal === 'passed' && nextBuy) {
    headline = `${nextBuy.level}차 신호 지남 — 기준가 근접 시 다시 감시`;
  }

  const toneClass = { buy: styles.toneBuy, warn: styles.toneWarn, sell: styles.toneSell, neutral: styles.toneNeutral }[tone];
  const chipClass = { buy: styles.chipBuy, warn: styles.chipWarn, sell: styles.chipSell, neutral: styles.chipNeutral }[tone];

  // ── 가격 지도 ──
  type Level = { p: number; label: string; kind: 'sell' | 'buy' | 'ma' | 'ref' | 'cur'; tag?: string };
  const levels: Level[] = [];
  pendingSells.forEach((s, i) => {
    if (s.price > 0) {
      levels.push({
        p: s.price,
        label: `+${s.percent}%${s.percent >= 25 ? ' · 수동' : ''}`,
        kind: 'sell',
        tag: i === 0 ? (sellReached ? '도달' : '다음 매도') : undefined,
      });
    }
  });
  if (stock.avgPrice > 0 && stock.totalQuantity > 0) levels.push({ p: stock.avgPrice, label: '평균단가', kind: 'ref' });
  if (isRuleB && bottom > 0) levels.push({ p: bottom, label: '추적 저점 (룰B)', kind: 'ref' });
  pendingBuys.forEach((b, i) => {
    if (b.price > 0) {
      levels.push({
        p: b.price,
        label: `${b.level}차${b.rule === 'B' ? ' · 룰B' : ''}`,
        kind: 'buy',
        tag: i === 0 ? (buyReached ? '조건 충족' : '다음 매수') : undefined,
      });
    }
  });
  ([['MA20', stock.ma20], ['MA60', stock.ma60], ['MA120', stock.ma120]] as [string, number | undefined][]).forEach(([l, v]) => {
    if ((v || 0) > 0) levels.push({ p: v as number, label: l, kind: 'ma' });
  });
  if (hasCur) levels.push({ p: cur, label: '현재가', kind: 'cur' });
  levels.sort((a, b) => b.p - a.p || (a.kind === 'cur' ? -1 : 1));

  // 2열 분할: 왼쪽=매도·저항, 오른쪽=매수·지지, 가운데 피벗=현재가·평단/저점(ref)
  //  MA는 현재가 기준 위=저항(왼쪽) / 아래=지지(오른쪽)로 보냄 (kind로 분류해 매수차수가 현재가 위에 있어도 매수열 유지)
  const sellCol = levels.filter((l) => l.kind === 'sell' || (l.kind === 'ma' && l.p > cur));
  const buyCol = levels.filter((l) => l.kind === 'buy' || (l.kind === 'ma' && l.p > 0 && l.p <= cur));
  const refRows = levels.filter((l) => l.kind === 'ref');
  const curLevel = levels.find((l) => l.kind === 'cur');

  const mas = ([['MA20', stock.ma20], ['MA60', stock.ma60], ['MA120', stock.ma120]] as [string, number | undefined][])
    .filter(([, v]) => (v || 0) > 0)
    .map(([label, v]) => {
      const val = v as number;
      const gap = ((cur - val) / val) * 100; // 현재가가 이평선보다 몇 % 위/아래
      return { label, val, gap, above: val > cur };
    });

  const avgShown = stock.avgPrice || actualAvgPrice;
  const evalAmt = cur * (stock.totalQuantity || 0);
  const buyTotal = buyPlans.length || 5;

  return (
    <div className={styles.root}>
      <section className={styles.topRow} aria-label="판단">
        {/* 오늘 할 일 */}
        <article className={`${styles.card} ${styles.decision} ${toneClass}`}>
          <div className={styles.decisionHead}>
            <span className={chipClass}>{tone === 'neutral' ? '현재 상태' : '오늘 할 일'}</span>
            <h2 className={styles.headline}>{headline}</h2>
          </div>

          {showOrder && nextBuy && (
            <>
              <dl className={styles.orderStats}>
                <div>
                  <dt>주문 수량</dt>
                  <dd className={styles.big + ' ' + styles.buy}>{orderQty > 0 ? `${fmt(orderQty)}주` : '-'}</dd>
                  <dd className={styles.sub}>
                    기준 {fmt(nextBuy.quantity)}주{qtyAdj !== 0 ? ` ${qtyAdj > 0 ? '+' : '−'} 현재가 보정 ${fmt(Math.abs(qtyAdj))}주` : ''}
                  </dd>
                </div>
                <div>
                  <dt>예상 매수가</dt>
                  <dd className={styles.big}>≈{fmt(cur)}</dd>
                  <dd className={styles.sub}>종가 기준 · 기준가 {fmt(nextBuy.price)}보다 {sg(((cur - nextBuy.price) / nextBuy.price) * 100)}</dd>
                </div>
                <div>
                  <dt>예상 금액</dt>
                  <dd className={styles.big}>≈{man(orderQty * cur)}</dd>
                  <dd className={styles.sub}>계획 금액 {man(planAmt)}과 같게</dd>
                </div>
              </dl>
              <ul className={styles.checklist}>
                <li>
                  <span className={buyReached ? styles.ok : styles.no}>{buyReached ? '✓' : '✗'}</span>
                  <span>
                    <b>가격 조건</b> · 현재가 {fmt(cur)} {buyReached ? '≤' : '>'} {nextBuy.level}차 기준가 {fmt(nextBuy.price)}
                    {isRuleB && bottom > 0 && <span className={styles.muted}> (룰B: 추적 저점 {fmt(bottom)} × 0.9)</span>}
                  </span>
                </li>
                <li>
                  <span className={candle !== null && candle > 0 ? styles.ok : styles.no}>{candle !== null && candle > 0 ? '✓' : '✗'}</span>
                  <span>
                    <b>캔들 조건</b> ·{' '}
                    {candle === null ? '오늘 시가 정보 없음' : `오늘 ${candle > 0 ? '양봉' : candle < 0 ? '음봉' : '보합'} ${sg(candle)} (시가 ${fmt(open)})`}
                  </span>
                </li>
                {afterBuy && (
                  <li>
                    <span className={styles.info}>!</span>
                    <span>
                      <b>다음 단계</b> · 체결되면 {afterBuy.level}차 기준가 {fmt(afterBuy.price)} (현재가 {distLabel(afterBuy.price)}) 감시 시작
                    </span>
                  </li>
                )}
              </ul>
            </>
          )}

          <div className={styles.nextGrid}>
            <div className={styles.nextBox}>
              <span className={styles.nextLabel}>다음 매수</span>
              {nextBuy ? (
                <>
                  <span className={styles.nextMain}>
                    <b className={styles.buy}>{nextBuy.level}차 {fmt(nextBuy.price)}</b>
                    <span className={buyReached ? styles.buyStrong : styles.muted}>{buyReached ? '조건 충족' : distLabel(nextBuy.price)}</span>
                  </span>
                  <span className={styles.sub}>계획 {fmt(nextBuy.quantity)}주{orderQty > 0 && qtyAdj !== 0 ? ` · 현재가 기준 ${fmt(orderQty)}주` : ''}</span>
                </>
              ) : (
                <span className={styles.muted}>{buyTotal}차까지 모두 체결</span>
              )}
            </div>
            <div className={styles.nextBox}>
              <span className={styles.nextLabel}>다음 매도</span>
              {nextSell ? (
                <>
                  <span className={styles.nextMain}>
                    <b className={styles.sell}>+{nextSell.percent}% {fmt(nextSell.price)}</b>
                    <span className={sellReached ? styles.sellStrong : styles.muted}>{sellReached ? '도달' : distLabel(nextSell.price)}</span>
                  </span>
                  <span className={styles.sub}>{fmt(nextSell.quantity)}주{nextSell.percent >= 25 ? ' · 수동 매도' : ''}</span>
                </>
              ) : (
                <span className={styles.muted}>남은 매도 단계 없음</span>
              )}
            </div>
          </div>
        </article>

        {/* 내 포지션 */}
        <article className={`${styles.card} ${styles.position}`}>
          <h2 className={styles.cardTitle}>내 포지션</h2>
          <dl className={styles.posGrid}>
            <div>
              {isTradeCompleted ? (
                <>
                  <dt>실현손익</dt>
                  <dd className={`${styles.mid} ${realizedProfit >= 0 ? styles.gain : styles.loss}`}>{sg(realizedProfitPct)}</dd>
                  <dd className={`${styles.sub} ${realizedProfit >= 0 ? styles.gain : styles.loss}`}>{realizedProfit >= 0 ? '+' : '−'}{fmt(Math.abs(realizedProfit))}원 · 수수료 추정 차감</dd>
                </>
              ) : (
                <>
                  <dt>평가손익</dt>
                  <dd className={`${styles.mid} ${profitPercent >= 0 ? styles.gain : styles.loss}`}>{sg(profitPercent)}</dd>
                  <dd className={`${styles.sub} ${profitAmount >= 0 ? styles.gain : styles.loss}`}>{profitAmount >= 0 ? '+' : '−'}{fmt(Math.abs(profitAmount))}원</dd>
                </>
              )}
            </div>
            <div>
              <dt>평균단가 · 보유</dt>
              <dd className={styles.mid}>{avgShown > 0 ? fmt(avgShown) : '-'}</dd>
              <dd className={styles.sub}>
                {fmt(stock.totalQuantity || 0)}주 · 평가 {man(evalAmt)}
                {avgPriceDiffers && ` · 체결 기준 ${fmt(actualAvgPrice)}`}
              </dd>
            </div>
            <div>
              <dt>진입 차수</dt>
              <dd className={styles.small}>{filledBuys} / {buyTotal}차</dd>
              <dd className={styles.sub}>{filledBuys >= 4 ? '4차 이상 · 비중 주의' : ' '}</dd>
            </div>
            <div>
              <dt>매도 횟수</dt>
              <dd className={styles.small}>누적 {stock.sellCount || 0}회</dd>
              <dd className={styles.sub}>마지막 매수 후 {stock.sellsSinceLastBuy || 0}회{(stock.sellsSinceLastBuy || 0) >= 3 ? ' · 룰B 조건' : ''}</dd>
            </div>
          </dl>
          {hasCur && mas.length > 0 && (
            <div className={styles.maBlock}>
              <h3 className={styles.miniTitle}>이동평균선 · 현재가 대비{stock.maCalcDate ? ` (${stock.maCalcDate})` : ''}</h3>
              <div className={styles.maGrid}>
                {mas.map((m) => (
                  <div key={m.label} className={m.above ? styles.maAbove : styles.maBox}>
                    <span className={styles.maLabel}>{m.label}{m.above ? ' · 위' : ''}</span>
                    <b>{fmt(m.val)}</b>
                    <span className={styles.maGap}>{m.above ? `▲${(((m.val - cur) / cur) * 100).toFixed(1)}% 오르면 도달` : `현재가 ${sg(m.gap)}`}</span>
                  </div>
                ))}
              </div>
              <p className={styles.sub}>이평선 도달 시 손실이어도 매도 (태산 원칙)</p>
            </div>
          )}
        </article>

        {/* 가격 지도 — 2열 (매도·저항 | 매수·지지), 가운데 현재가·평단 피벗 */}
        {levels.length > 1 && (
          <article className={`${styles.card} ${styles.ladderCard}`}>
            <div>
              <h2 className={styles.cardTitle}>가격 지도</h2>
              <p className={styles.sub}>왼쪽은 매도·저항, 오른쪽은 추가 매수·지지 · 숫자는 현재가에서의 거리</p>
            </div>

            {/* 현재가·평단 피벗 */}
            <div className={styles.mapPivot}>
              {curLevel && (
                <div className={styles.pivotCur}>
                  <span className={styles.pivotLabel}>현재가</span>
                  <span className={styles.pivotPrice}>{fmt(curLevel.p)}</span>
                </div>
              )}
              {refRows.map((r, i) => (
                <div key={`ref-${i}`} className={styles.pivotRef}>
                  <span className={styles.pivotLabel}>{r.label}</span>
                  <span className={styles.pivotRefPrice}>{fmt(r.p)}</span>
                  {hasCur && <span className={r.p >= cur ? styles.gain : styles.loss}>{distLabel(r.p)}</span>}
                </div>
              ))}
            </div>

            {/* 2열 */}
            <div className={styles.mapCols}>
              <div className={styles.mapCol}>
                <div className={`${styles.mapColHead} ${styles.mapHeadSell}`}>매도 · 저항</div>
                {sellCol.length === 0 && <div className={styles.mapEmpty}>—</div>}
                {sellCol.map((l, i) => (
                  <div key={`s-${i}`} className={`${styles.mapRow} ${l.tag ? styles.mapRowTag : ''}`}>
                    <span className={`${styles.mapPrice} ${l.p > cur ? styles.gain : l.p < cur ? styles.loss : ''}`}>{fmt(l.p)}</span>
                    <span className={styles.mapLabel}>
                      <span className={styles.ladderText}>{l.label}</span>
                      {l.tag && <span className={styles.tagSell}>{l.tag}</span>}
                    </span>
                    <span className={l.p >= cur ? styles.gain : styles.loss}>{distLabel(l.p)}</span>
                  </div>
                ))}
              </div>
              <div className={styles.mapCol}>
                <div className={`${styles.mapColHead} ${styles.mapHeadBuy}`}>매수 · 지지</div>
                {buyCol.length === 0 && <div className={styles.mapEmpty}>—</div>}
                {buyCol.map((l, i) => (
                  <div key={`b-${i}`} className={`${styles.mapRow} ${l.tag === '조건 충족' ? styles.ladderHit : l.tag ? styles.mapRowTag : ''}`}>
                    <span className={`${styles.mapPrice} ${l.p > cur ? styles.gain : l.p < cur ? styles.loss : ''}`}>{fmt(l.p)}</span>
                    <span className={styles.mapLabel}>
                      <span className={styles.ladderText}>{l.label}</span>
                      {l.tag && <span className={styles.tagBuy}>{l.tag}</span>}
                    </span>
                    <span className={l.p >= cur ? styles.gain : styles.loss}>{distLabel(l.p)}</span>
                  </div>
                ))}
              </div>
            </div>
          </article>
        )}
      </section>
    </div>
  );
}
