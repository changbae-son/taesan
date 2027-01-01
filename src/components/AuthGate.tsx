import { useEffect, useState, type ReactNode } from 'react';
import { GoogleAuthProvider, onAuthStateChanged, signInWithPopup, signOut } from 'firebase/auth';
import { doc, getDocFromServer } from 'firebase/firestore';
import { auth, db } from '../firebase';
import styles from './AuthGate.module.css';

// 로그인한 허용 계정에만 앱을 연다.
// 실제 차단은 firestore.rules 와 서버 함수의 계정 확인이 하고, 이 화면은 안내만 한다.
// 허용 목록은 Firestore access/{이메일} 문서 (공개 저장소라 코드에 이메일을 적지 않는다).
// App 은 허용이 확인된 뒤에만 그려지므로, 그 전에는 데이터 구독이 시작되지 않는다.
type Gate =
  | { state: 'checking' }
  | { state: 'signedOut'; error?: string }
  | { state: 'denied'; email: string }
  | { state: 'failed' }
  | { state: 'open' };

async function login(): Promise<string | undefined> {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  try {
    await signInWithPopup(auth, provider);
  } catch (e) {
    const code = (e as { code?: string }).code || '';
    if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') return;
    if (code === 'auth/popup-blocked') return '로그인 창이 막혔어요. 주소창에서 팝업을 허용하고 다시 눌러 주세요.';
    return `로그인하지 못했어요. 잠시 뒤 다시 눌러 주세요. (${code || '오류'})`;
  }
}

export default function AuthGate({ children }: { children: ReactNode }) {
  const [gate, setGate] = useState<Gate>({ state: 'checking' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let alive = true;
    const unsub = onAuthStateChanged(auth, async (user) => {
      if (!user) {
        setGate({ state: 'signedOut' });
        return;
      }
      const email = user.email || '';
      try {
        const snap = await getDocFromServer(doc(db, 'access', email));
        if (!alive || auth.currentUser?.uid !== user.uid) return;
        setGate(snap.exists() ? { state: 'open' } : { state: 'denied', email });
      } catch (e) {
        if (!alive || auth.currentUser?.uid !== user.uid) return;
        const denied = (e as { code?: string }).code === 'permission-denied';
        setGate(denied ? { state: 'denied', email } : { state: 'failed' });
      }
    });
    return () => { alive = false; unsub(); };
  }, [attempt]);

  if (gate.state === 'open') return <>{children}</>;

  const handleLogin = async () => {
    const error = await login();
    if (error) setGate({ state: 'signedOut', error });
  };

  return (
    <div className={styles.screen}>
      <div className={styles.box}>
        <h1 className={styles.title}>태산매매법</h1>
        {gate.state === 'checking' && <p role="status">로그인 확인 중…</p>}
        {gate.state === 'signedOut' && (
          <>
            <p role="status">{gate.error || '손대표님 구글 계정으로 로그인해 주세요.'}</p>
            <button className={styles.button} onClick={handleLogin}>Google 계정으로 로그인</button>
          </>
        )}
        {gate.state === 'denied' && (
          <>
            <p role="status">{gate.email} 계정은 볼 수 있는 권한이 없어요.</p>
            <button className={styles.button} onClick={handleLogin}>다른 계정으로 로그인</button>
          </>
        )}
        {gate.state === 'failed' && (
          <>
            <p role="status">접속을 확인하지 못했어요. 인터넷 연결을 확인하고 다시 시도해 주세요.</p>
            <button
              className={styles.button}
              onClick={() => { setGate({ state: 'checking' }); setAttempt((n) => n + 1); }}
            >
              다시 시도
            </button>
          </>
        )}
      </div>
    </div>
  );
}

/** 로그인 계정 표시와 로그아웃 (키움 연동 화면에서 사용) */
export function AccountRow() {
  return (
    <div className={styles.account}>
      <span>로그인 계정: {auth.currentUser?.email}</span>
      <button className={styles.logout} onClick={() => signOut(auth)}>로그아웃</button>
    </div>
  );
}
