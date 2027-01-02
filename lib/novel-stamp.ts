// `novels` 문서 쓰기의 시각 도장 (SA-06, firestore.rules 규칙 0).
//
// 여러 배포가 같은 Firestore를 쓰기 때문에, 옛 코드(옛 배포·오래 열린 탭)가 낡은
// 상태로 소설 문서를 덮어쓰는 일을 규칙으로 막는다. 규칙은
// `request.resource.data.updatedAt == request.time`이 아닌 생성·수정을 거부한다.
// 그래서 `novels/{id}`에 쓰는 모든 SDK 호출(화면·서버·스크립트)은 payload를 이
// 함수로 감싼다. lib/novel-write-guard.test.ts가 빠뜨린 곳을 잡는다.
//
// 반드시 SDK 호출 자리에서 가장 마지막에 감싼다. serverTimestamp()는 클래스
// 인스턴스(센티널)라서, stripUndefined처럼 객체를 다시 만드는 함수를 뒤에 거치면
// 빈 객체로 망가져 도장이 되지 않는다.
import { type FieldValue, serverTimestamp } from 'firebase/firestore';

export function stampNovelWrite<T extends object>(
  payload: T
): Omit<T, 'updatedAt'> & { updatedAt: FieldValue } {
  return { ...payload, updatedAt: serverTimestamp() };
}
