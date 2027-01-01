import { initializeApp } from 'firebase/app';
import { connectFirestoreEmulator, initializeFirestore } from 'firebase/firestore';
import { connectAuthEmulator, getAuth } from 'firebase/auth';

const firebaseConfig = {
  apiKey: 'AIzaSyCHfH8OMl1GKxjjz9JJjZTlwRsaHJWzII0',
  authDomain: 'teasan-f4c17.firebaseapp.com',
  projectId: 'teasan-f4c17',
  storageBucket: 'teasan-f4c17.firebasestorage.app',
  messagingSenderId: '228309130032',
  appId: '1:228309130032:web:27d6703af4262e508ec6f5',
};

const app = initializeApp(firebaseConfig);
// ignoreUndefinedProperties: setDoc 시 undefined 필드 자동 제거 (저장 silent fail 방지)
//   룰B 전환 시 bottomPriceDate/ruleBSignalDate 등 미설정 필드가 undefined여도 저장 가능
export const db = initializeFirestore(app, {
  ignoreUndefinedProperties: true,
});

export const auth = getAuth(app);

// 내 컴퓨터 시험용: 주소가 127.0.0.1 일 때만 실제 데이터 대신 에뮬레이터에 연결
if (window.location.hostname === '127.0.0.1') {
  connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
  connectFirestoreEmulator(db, '127.0.0.1', 8085);
}

/**
 * 태산 서버 함수(Cloud Functions) 호출. 로그인한 계정의 토큰을 붙여 보낸다.
 * 서버는 이 토큰으로 허용된 계정인지 확인하므로, 서버 함수는 fetch 대신 이것으로 부를 것.
 */
export async function serverFetch(url: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  const token = await auth.currentUser?.getIdToken();
  if (token) headers.set('Authorization', `Bearer ${token}`);
  return fetch(url, { ...init, headers });
}
