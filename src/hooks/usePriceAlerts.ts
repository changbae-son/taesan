import { useState, useEffect, useCallback } from 'react';
import type { Stock, WatchItem } from '../types';
import { collectPriceAlertHits, kstToday, type PriceAlertHit } from '../utils/priceAlerts';

// ─────────────────────────────────────────────────────────────
// 브라우저 화면 알림 (앱을 열어 둔 동안만 동작)
//  · 켜기/끄기와 "오늘 이미 알린 목표"는 이 브라우저의 localStorage에만 저장 (기기별)
//  · 브라우저 알림 권한이 있으면 시스템 알림, 없거나 지원 안 되면(휴대폰 등) 앱 안 메시지
//  · 서버·Firestore·텔레그램은 건드리지 않음
// ─────────────────────────────────────────────────────────────

const ENABLED_KEY = 'taesan.browserAlerts.enabled';
const SENT_KEY = 'taesan.browserAlerts.sent';

export type AlertPermission = NotificationPermission | 'unsupported';

const supported = () => typeof window !== 'undefined' && 'Notification' in window;
const readPermission = (): AlertPermission => (supported() ? Notification.permission : 'unsupported');

function loadSent(today: string): Set<string> {
  try {
    const arr = JSON.parse(localStorage.getItem(SENT_KEY) || '[]') as string[];
    return new Set(arr.filter((k) => k.startsWith(`${today}|`))); // 지난 날짜 키는 버림
  } catch {
    return new Set();
  }
}

function saveSent(sent: Set<string>) {
  try {
    localStorage.setItem(SENT_KEY, JSON.stringify([...sent]));
  } catch {
    /* 저장 공간 부족 등은 무시 (최악의 경우 같은 알림이 한 번 더 뜸) */
  }
}

// 시스템 알림 시도 → 실패하면 false (안드로이드 크롬처럼 new Notification을 막는 환경)
function showSystemNotification(hit: PriceAlertHit, onClick: () => void): boolean {
  if (readPermission() !== 'granted') return false;
  try {
    const n = new Notification(hit.title, { body: hit.body, tag: hit.key, icon: '/favicon.svg' });
    n.onclick = () => {
      window.focus();
      onClick();
      n.close();
    };
    return true;
  } catch {
    return false;
  }
}

interface Options {
  stocks: Stock[];
  watchItems: WatchItem[];
  onInApp: (msg: string) => void; // 앱 안 메시지 (토스트)
  onOpenStock: (id: string) => void;
}

export function usePriceAlerts({ stocks, watchItems, onInApp, onOpenStock }: Options) {
  const [enabled, setEnabled] = useState<boolean>(() => {
    try {
      return localStorage.getItem(ENABLED_KEY) === '1';
    } catch {
      return false;
    }
  });
  const [permission, setPermission] = useState<AlertPermission>(readPermission);

  // 가격 스냅샷이 바뀔 때마다 새로 도달한 목표만 알림
  useEffect(() => {
    if (!enabled) return;
    const today = kstToday();
    const sent = loadSent(today);
    const fresh = collectPriceAlertHits(stocks, watchItems, today).filter((h) => !sent.has(h.key));
    if (fresh.length === 0) return;
    const inApp: string[] = [];
    for (const hit of fresh) {
      sent.add(hit.key);
      const shown = showSystemNotification(hit, () => {
        if (hit.stockId) onOpenStock(hit.stockId);
      });
      if (!shown) inApp.push(hit.title);
    }
    saveSent(sent);
    if (inApp.length > 0) {
      onInApp(`🔔 ${inApp[0]}${inApp.length > 1 ? ` 외 ${inApp.length - 1}건` : ''}`);
    }
  }, [enabled, stocks, watchItems, onInApp, onOpenStock]);

  const turnOn = useCallback(async () => {
    let perm = readPermission();
    if (perm === 'default') {
      try {
        perm = await Notification.requestPermission();
      } catch {
        perm = readPermission();
      }
    }
    setPermission(perm);
    try { localStorage.setItem(ENABLED_KEY, '1'); } catch { /* 무시 */ }
    setEnabled(true);
    if (perm === 'granted') {
      const ok = showSystemNotification(
        { key: 'taesan-alert-on', title: '태산 화면 알림이 켜졌어요', body: '앱을 열어 둔 동안 목표가에 닿으면 알려 드려요.' },
        () => {},
      );
      onInApp(ok ? '🔔 화면 알림 켜짐' : '🔔 화면 알림 켜짐 (이 기기는 앱 안 메시지로 알려요)');
    } else if (perm === 'denied') {
      onInApp('🔔 켜짐 — 브라우저가 알림을 막아서 앱 안 메시지로만 알려요');
    } else {
      onInApp('🔔 화면 알림 켜짐 (이 브라우저는 앱 안 메시지로 알려요)');
    }
  }, [onInApp]);

  const turnOff = useCallback(() => {
    try { localStorage.setItem(ENABLED_KEY, '0'); } catch { /* 무시 */ }
    setEnabled(false);
    onInApp('🔕 화면 알림 꺼짐');
  }, [onInApp]);

  const toggle = useCallback(() => {
    if (enabled) turnOff();
    else void turnOn();
  }, [enabled, turnOn, turnOff]);

  return { enabled, permission, toggle };
}
