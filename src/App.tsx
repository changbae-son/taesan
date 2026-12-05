import { useState, useEffect } from 'react';
import Sidebar from './components/Sidebar';
import StockList from './components/StockList';
import StockDetail from './components/StockDetail';
import TradeJournal from './components/TradeJournal';
import Dashboard from './components/Dashboard';
import KiwoomSettings from './components/KiwoomSettings';
import CompletedStocks from './components/CompletedStocks';
import Watchlist from './components/Watchlist';
import CreditStocks from './components/CreditStocks';
import { useStocks } from './hooks/useStocks';
import { useTrash } from './hooks/useTrash';
import { useWatchlist } from './hooks/useWatchlist';
import { useTrades } from './hooks/useTrades';
import { useSnapshots } from './hooks/useSnapshots';
import { useToast } from './hooks/useToast';
import { useFeatureFlags } from './hooks/useFeatureFlags';
import type { TabType } from './types';
import './App.css';

export default function App() {
  const { stocks, loading, saveStock, addStock, removeStock } = useStocks();
  const { trashed, restore: restoreTrash, purge: purgeTrash } = useTrash();
  const { trades, addTrade, updateTrade, removeTrade } = useTrades();
  const { snapshots, addSnapshot } = useSnapshots();
  const { visible, message, showToast } = useToast();
  const { items: watchItems, addItem: addWatchItem, removeItem: removeWatchItem, updateItem: updateWatchItem } = useWatchlist();
  const featureFlags = useFeatureFlags();

  const getTabFromHash = (): TabType => {
    const hash = window.location.hash.replace('#', '') || 'list';
    const validTabs: TabType[] = ['list', 'detail', 'credit', 'journal', 'dashboard', 'completed', 'watchlist', 'kiwoom'];
    return validTabs.includes(hash as TabType) ? (hash as TabType) : 'list';
  };

  const [activeTab, setActiveTab] = useState<TabType>(getTabFromHash());
  const [selectedStockId, setSelectedStockId] = useState<string | null>(null);
  const [synced, setSynced] = useState(true);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const selectedStock = stocks.find((s) => s.id === selectedStockId) || null;

  // URL 해시 변경 시 탭 동기화 (뒤로가기 지원)
  useEffect(() => {
    const handleHashChange = () => {
      setActiveTab(getTabFromHash());
    };
    window.addEventListener('hashchange', handleHashChange);
    return () => window.removeEventListener('hashchange', handleHashChange);
  }, []);

  // 탭 변경 시 URL 해시 업데이트
  const changeTab = (tab: TabType) => {
    window.location.hash = tab;
    setActiveTab(tab);
  };

  useEffect(() => {
    setSynced(false);
    const t = setTimeout(() => setSynced(true), 800);
    return () => clearTimeout(t);
  }, [stocks, trades]);

  const handleSelectStock = (id: string) => {
    setSelectedStockId(id);
    changeTab('detail');
    setMobileMenuOpen(false);
  };

  const handleAddStock = async (name: string) => {
    // ✅ 룰B 기준점 자동 전달: 같은 이름의 Watchlist 항목이 있으면 peakPrice/code 함께 저장
    const watchMatch = watchItems.find((w) => w.name === name);
    const options = watchMatch
      ? {
          referencePeakPrice: watchMatch.peakPrice,
          referencePeakDate: watchMatch.peakPriceDate || undefined,
          code: watchMatch.code,
        }
      : undefined;
    const id = await addStock(name, options);
    setSelectedStockId(id);
    changeTab('detail');
    showToast(
      watchMatch
        ? `종목이 추가되었습니다 (최고점 ${watchMatch.peakPrice.toLocaleString()}원 자동 적용)`
        : '종목이 추가되었습니다'
    );
  };

  const handleSaveStock = (stock: typeof stocks[0]) => {
    saveStock(stock);
    showToast();
  };

  const handleDeleteStock = (id: string) => {
    removeStock(id);
    setSelectedStockId(null);
    // 종목상세에서 삭제한 경우만 리스트로 이동, 그 외 탭(매매완료 등)에서는 현재 탭 유지
    if (activeTab === 'detail') {
      changeTab('list');
    }
    showToast('휴지통으로 이동했습니다 (30일 보관)');
  };

  const handleRestoreTrash = async (id: string) => {
    await restoreTrash(id);
    showToast('종목이 복원되었습니다');
  };

  const handlePurgeTrash = async (id: string) => {
    await purgeTrash(id);
    showToast('영구 삭제되었습니다');
  };

  if (loading) {
    return (
      <div className="loading">
        <div className="spinner" />
        <p>데이터를 불러오는 중...</p>
      </div>
    );
  }

  return (
    <div className="app">
      <button
        className="mobile-menu-btn"
        onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
      >
        &#9776;
      </button>

      <div className={`sidebar-wrap ${mobileMenuOpen ? 'sidebar-open' : ''}`}>
        <Sidebar
          stocks={stocks}
          selectedId={selectedStockId}
          onSelect={handleSelectStock}
          onAdd={handleAddStock}
          onTabChange={(tab) => {
            changeTab(tab);
            setMobileMenuOpen(false);
          }}
          synced={synced}
          watchItems={watchItems}
        />
      </div>

      <div className="main">
        <div className="tabs">
          {(() => {
            // 탭 순서: list → detail → (credit, flag ON일 때만) → journal → dashboard → completed → watchlist → kiwoom
            const baseTabs: TabType[] = ['list', 'detail'];
            const middleTabs: TabType[] = featureFlags.creditTabEnabled ? ['credit'] : [];
            const restTabs: TabType[] = ['journal', 'dashboard', 'completed', 'watchlist', 'kiwoom'];
            return [...baseTabs, ...middleTabs, ...restTabs].map((tab) => (
              <button
                key={tab}
                className={`tab ${activeTab === tab ? 'tab-active' : ''}`}
                onClick={() => changeTab(tab)}
              >
                {tab === 'list' && '전체 리스트'}
                {tab === 'detail' && '종목 상세'}
                {tab === 'credit' && '💳 신용종목'}
                {tab === 'journal' && '매매 일지'}
                {tab === 'dashboard' && '통계 대시보드'}
                {tab === 'completed' && '매매완료'}
                {tab === 'watchlist' && '관심종목'}
                {tab === 'kiwoom' && '키움 연동'}
              </button>
            ));
          })()}
        </div>

        <div className="content">
          {activeTab === 'list' && (
            <StockList
              stocks={stocks}
              trades={trades}
              watchItems={watchItems}
              onSelect={handleSelectStock}
              onOpenWatchlist={() => changeTab('watchlist')}
            />
          )}
          {activeTab === 'detail' &&
            (selectedStock ? (
              <StockDetail
                key={selectedStock.id}
                stock={selectedStock}
                stocks={stocks}
                trades={trades}
                snapshots={snapshots}
                onSave={handleSaveStock}
                onDelete={handleDeleteStock}
                onSelect={handleSelectStock}
                onSnapshot={addSnapshot}
              />
            ) : (
              <div className="detail-empty">
                <div className="detail-empty-card">
                  <h3>📊 종목을 선택하세요</h3>
                  <p className="detail-empty-hint">아래에서 종목을 선택하면 상세 정보가 표시됩니다.</p>
                  <select
                    className="detail-empty-select"
                    defaultValue=""
                    onChange={(e) => e.target.value && handleSelectStock(e.target.value)}
                  >
                    <option value="" disabled>— 종목 선택 —</option>
                    {[...stocks]
                      .filter((s) => s.name && s.name.trim())
                      .sort((a, b) => {
                        const tierOf = (s: typeof stocks[0]) => {
                          if ((s.totalQuantity || 0) > 0) return 0;
                          if ((s.buyPlans || []).some((b) => b.filled)) return 1;
                          return 2;
                        };
                        const ta = tierOf(a);
                        const tb = tierOf(b);
                        if (ta !== tb) return ta - tb;
                        return a.name.localeCompare(b.name, 'ko');
                      })
                      .map((s) => {
                        const tier = (s.totalQuantity || 0) > 0
                          ? '🟢'
                          : (s.buyPlans || []).some((b) => b.filled) ? '🔵' : '⚪';
                        return (
                          <option key={s.id} value={s.id}>
                            {tier} {s.name}{s.code ? ` (${s.code.replace(/^A/, '')})` : ''}
                          </option>
                        );
                      })}
                  </select>
                  <p className="detail-empty-legend">🟢 보유  ·  🔵 매매완료  ·  ⚪ 관찰</p>
                </div>
              </div>
            ))}
          {activeTab === 'credit' && featureFlags.creditTabEnabled && (
            <CreditStocks
              stocks={stocks}
              onSelectStock={(id) => {
                handleSelectStock(id);
                changeTab('detail');
              }}
            />
          )}
          {activeTab === 'credit' && !featureFlags.creditTabEnabled && (
            <div style={{ padding: 40, textAlign: 'center', color: '#888' }}>
              <p>신용종목 탭이 비활성화 상태입니다.</p>
              <p style={{ fontSize: 12, marginTop: 8 }}>
                featureFlags.creditTabEnabled = true로 토글하여 활성화하세요.
              </p>
            </div>
          )}
          {activeTab === 'journal' && (
            <TradeJournal
              trades={trades}
              stocks={stocks}
              onAdd={addTrade}
              onUpdate={updateTrade}
              onDelete={removeTrade}
            />
          )}
          {activeTab === 'dashboard' && (
            <Dashboard
              stocks={stocks}
              trades={trades}
              snapshots={snapshots}
            />
          )}
          {activeTab === 'completed' && (
            <CompletedStocks
              stocks={stocks}
              trades={trades}
              onDelete={handleDeleteStock}
              onSelect={handleSelectStock}
              trashed={trashed}
              onRestore={handleRestoreTrash}
              onPurge={handlePurgeTrash}
            />
          )}
          {activeTab === 'watchlist' && (
            <Watchlist
              items={watchItems}
              stocks={stocks}
              onRegisterStock={(name) => { void handleAddStock(name); }}
              onOpenStock={handleSelectStock}
              onAdd={addWatchItem}
              onRemove={removeWatchItem}
              onUpdatePeakPrice={async (id, peakPrice, peakPriceDate) => {
                const item = watchItems.find((w) => w.id === id);
                if (item) await updateWatchItem({ ...item, peakPrice, peakPriceDate: peakPriceDate ?? item.peakPriceDate });
              }}
            />
          )}
          {activeTab === 'kiwoom' && <KiwoomSettings />}
        </div>
      </div>

      {visible && <div className="toast">{message}</div>}
    </div>
  );
}
