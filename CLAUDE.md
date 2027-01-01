# 태산매매 웹 (taesan-web)

태산매매법(스윙, 분할매수·분할매도) 종목 관리 앱. 키움 REST API로 체결·잔고를 동기화하고 매수/매도 차수를 계산한다.
JB Trader Web(`../jb-trader-web`)의 키움 브릿지·스크리너 함수도 **이 프로젝트에서 배포**된다.

- Firebase 프로젝트: `teasan-f4c17` (철자 주의: teasan). Functions region `asia-northeast3`, Node 22
- Hosting: Firebase Hosting (`dist`). `netlify.toml`도 있지만 Firebase가 기준
- GitHub: `changbae-son/taesan`, **main 직접 작업**(브랜치 없음)
- 키움 호출은 VPC connector `kiwoom-connector` + 정적 IP `34.22.64.217`로만 나감(키움 등록 IP)

## 명령

```bash
npm run dev            # 프론트 (launch.json: taesan-dev, port 5173)
npm run build          # tsc -b && vite build
npm run lint
cd functions && npm run build                       # functions tsc → lib/
npx firebase deploy --only hosting --project teasan-f4c17
npx firebase deploy --only functions --force --project teasan-f4c17
```

`.firebaserc`가 없으므로 `--project teasan-f4c17`를 붙인다.

## 구조

- `src/components/StockDetail.tsx`(~4200줄): 차수·슬롯 편집 UI의 중심
- `src/hooks/useStocks.ts`: `recalcStock` (프론트 파생 계산)
- `functions/src/index.ts`(~14000줄): 동기화·reconcile·진단·스케줄·스크리너 전부
- `functions/src/jb-bridge.ts`: jb-s-web용 `jb*` 엔드포인트(별도 키 `KIWOOM_JB_APP_KEY/SECRET`, jb-s-web ID 토큰 검증)
- `kiwoom-sync/`: 구 OpenAPI+ (32bit Python) 로컬 동기화 서버. 레거시
- `docs/ARCHITECTURE_SOURCE_OF_TRUTH.md`: **데이터 정본 설계 문서. 동기화·평단·슬롯 로직을 건드리기 전에 반드시 읽을 것**

## 3대 정본 (위반하면 회귀가 난다)

1. **체결** = 키움 주문번호 `ord_no` (kt00007). 저장 후 불변. ka10072 fallback은 중복 원인 → dedup V2로 정리
2. **잔고·평단** = 키움 잔고 `buy_uv` (kt00005, 매도원가 차감 이동평균). 시스템이 평단을 재계산하지 않는다
3. **매도 분류(슬롯)** = 사용자 확정(`slotLocked`). 자동 분류는 제안만 하고, 충돌하면 미분류로 둔다

- 매도 슬롯/MA의 정본은 **trade의 `sellSlot`/`sellSlotSplit`**. `stock.sellPlans`/`maSells`를 직접 편집하면 reconcile이 되돌린다 → 반드시 `retagSells` / `setSellSplit` / `splitSellSlot` 경로 사용
- 라운드 범위는 `[thisBuy, nextBuy)` (매수 당일 매도 포함). 프론트·백엔드가 같아야 한다
- 룰B N차 기준가 = [referencePeakDate ~ 마지막 체결 매수일] 장중 최저가 × 0.9. `runRuleBTracker`가 `bottomPrice`를 소유

## 로그인·권한

- 화면은 구글 로그인 + 허용 목록(Firestore `access/{이메일}` 문서)이 있어야 열린다. 목록은 Firebase 콘솔에서만 바꾼다. 공개 저장소이므로 이메일·키·계좌번호를 코드에 적지 않는다
- 데이터 차단은 `firestore.rules`가 한다. **새 컬렉션이나 설정 문서를 프론트에서 읽거나 쓰면 규칙에도 추가**하고 `npx firebase deploy --only firestore:rules --project teasan-f4c17`
- 프론트에서 서버 함수를 부를 때는 `fetch` 대신 `serverFetch`(`src/firebase.ts`)를 쓴다. 로그인 토큰이 붙는다
- `functions/src/index.ts`의 HTTP 함수는 반드시 `corsHandler(req, res, ...)`로 감싼다. 여기서 호출 계정을 확인한다 (없으면 401)
- 진단 엔드포인트를 curl로 부를 때는 `-H "X-Ops-Key: $TAESAN_OPS_KEY"`가 필요하다. 값은 Firestore `settings/ops_key` 문서의 `key`(32자 이상)와 같아야 한다

## 배포 규칙 (실제 사고 이력 있음)

- 공유 함수(`reconcileStockPlans`, `collectSlot`, `computeSellTags`, dedup 등)를 고치면 **functions 전체 배포**. 일부만 배포하면 함수마다 다른 규칙으로 돈다
- `--force` 필수: 소스에서 지운 옛 함수가 남아 있으면 배포가 abort되는데 exit code는 0이다 → 출력에서 "Deploy complete"를 확인
- 스크리너 상수/라벨 변경 후에는 해당 `sScreener*` 함수 배포 + `sScreenerDailySNow` / `sScreenerDailyS2Now` 재스캔. 커밋만 하고 배포를 빠뜨린 사례 있음
- 스케줄 잡은 us-central1 Cloud Scheduler에 생성됨(`firebase-schedule-{fn}-asia-northeast3`). 매수신호 4개 스케줄(Pre 08시 / 정규 09-14 / Close 15시 / After 16-20)은 **NXT 대응 의도**이므로 줄이지 말 것

## 배포 후 검증 루틴

1. `reconcileAllStocks` 2회 (멱등성 확인)
2. 대상 종목 `inspectStockTrades` / `diagByCode`
3. `diagHealthCheck` → 이상 0이어야 함
- 그 밖의 진단: `reconcileHoldingsTruth`(키움 vs 시스템 잔고·평단, dry-run 기본), `diagSellGap?source=kt00007`, `diagSellDup`, `diagSellDedupV2`(dry-run), `diagCreditCheck`, `buyGapFix`/`sellGapFix`(기본 dry-run, `?apply=true`)
- 자동 정합: `healthCheckCron`(평일 16:10)이 `runHoldingsTruth` → 매도갭·매수갭 보정 → 진단 → 텔레그램

## 작업 방식

- 변경 전 호출처를 grep으로 전수 확인하고, 필요하면 전 종목 진단 엔드포인트로 영향 범위를 먼저 확인 (정상 케이스 보존 negative 검증 포함)
- 작업·배포·검증이 끝나면 묻지 말고 `git push origin main`
- 루트의 `inspect_*.json`, `*_result.json`, `purge*.json` 등은 디버그 산출물(gitignored)
