import { useState, useEffect, useCallback } from 'react';
import AppNav from './components/AppNav';
import StockList from './components/StockList';
import StockDetail from './components/StockDetail';
import TradeJournal from './components/TradeJournal';
import Dashboard from './components/Dashboard';
import DetailPicker from './components/DetailPicker';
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
import { usePriceAlerts } from './hooks/usePriceAlerts';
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
    window.scrollTo(0, 0);
  };

  useEffect(() => {
    setSynced(false);
    const t = setTimeout(() => setSynced(true), 800);
    return () => clearTimeout(t);
  }, [stocks, trades]);

  const handleSelectStock = (id: string) => {
    setSelectedStockId(id);
    changeTab('detail');
  };

  // 브라우저 화면 알림 (앱을 열어 둔 동안 목표가 도달 시)
  const showAlertToast = useCallback((msg: string) => showToast(msg, 6000), [showToast]);
  const openStockFromAlert = useCallback((id: string) => {
    setSelectedStockId(id);
    window.location.hash = 'detail';
    setActiveTab('detail');
  }, []);
  const priceAlerts = usePriceAlerts({
    stocks,
    watchItems,
    onInApp: showAlertToast,
    onOpenStock: openStockFromAlert,
  });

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
      <AppNav
        activeTab={activeTab}
        onTab={changeTab}
        stocks={stocks}
        watchItems={watchItems}
        onAddStock={(name) => { void handleAddStock(name); }}
        onSelectStock={handleSelectStock}
        synced={synced}
        creditTabEnabled={!!featureFlags.creditTabEnabled}
        alertsOn={priceAlerts.enabled}
        alertPermission={priceAlerts.permission}
        onToggleAlerts={priceAlerts.toggle}
      />

      <div className="main">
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
              <DetailPicker stocks={stocks} onSelect={handleSelectStock} />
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
              onSelectStock={handleSelectStock}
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
