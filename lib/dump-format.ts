// Firestore 값 ↔ 덤프 JSON 표현 (SA-06 S1.5, fs-dump). 네트워크를 쓰지 않는다.
//
// JSON에 없는 타입은 `{ "__type__": "...", ... }`로 적는다. Firestore는 `__x__` 꼴의
// 필드 이름을 예약해 두어 실제 데이터와 겹치지 않는다(겹치면 예외).
// 한계: 클라이언트 SDK가 정수와 실수를 같은 number로 주므로 둘은 구분되지 않는다.
import {
  Bytes,
  DocumentReference,
  GeoPoint,
  Timestamp,
  VectorValue,
  vector,
} from 'firebase/firestore';

// 3부터 novels의 하위 컬렉션을 subdocs.json에 담는다(SA-06 S2). 2도 읽는다.
export const DUMP_FORMAT = 3;
export const READABLE_DUMP_FORMATS: readonly number[] = [2, DUMP_FORMAT];
export const DUMP_COLLECTIONS = [
  'novels',
  'promptTemplates',
  'grammarJobs',
] as const;
export type DumpCollection = (typeof DUMP_COLLECTIONS)[number];

export type DumpDoc = { __id: string } & Record<string, unknown>;
// subdocs의 __id는 `novels/{id}/parts/{partId}` 같은 전체 경로.
export type DumpData = Record<DumpCollection, DumpDoc[]> & {
  subdocs?: DumpDoc[];
};

export interface DumpSummary {
  format?: number;
  complete?: boolean;
  exportedAt?: string;
  project?: string;
  summary?: unknown;
}

const TAG = '__type__';

// 오류 메시지에는 위치만 담는다(값은 담지 않는다).
export function encodeValue(value: unknown, path: string): unknown {
  if (value === null) return null;
  if (typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (Number.isFinite(value) && !Object.is(value, -0)) return value;
    return {
      [TAG]: 'number',
      value: Object.is(value, -0) ? '-0' : String(value),
    };
  }
  if (Array.isArray(value)) {
    return value.map((v, i) => encodeValue(v, `${path}[${i}]`));
  }
  if (value instanceof Timestamp) {
    return {
      [TAG]: 'timestamp',
      seconds: value.seconds,
      nanoseconds: value.nanoseconds,
    };
  }
  if (value instanceof GeoPoint) {
    return {
      [TAG]: 'geopoint',
      latitude: value.latitude,
      longitude: value.longitude,
    };
  }
  if (value instanceof Bytes) {
    return { [TAG]: 'bytes', base64: value.toBase64() };
  }
  if (value instanceof DocumentReference) {
    return { [TAG]: 'reference', path: value.path };
  }
  if (value instanceof VectorValue) {
    return { [TAG]: 'vector', values: value.toArray() };
  }
  const proto =
    typeof value === 'object' ? Object.getPrototypeOf(value) : undefined;
  if (proto !== Object.prototype && proto !== null) {
    throw new Error(`unsupported value type at ${path}`);
  }
  const entries = Object.entries(value as object);
  if (entries.some(([k]) => k === TAG)) {
    throw new Error(`reserved key ${TAG} at ${path}`);
  }
  return Object.fromEntries(
    entries.map(([k, v]) => [k, encodeValue(v, `${path}.${k}`)])
  );
}

// encodeValue의 역변환. reference는 db가 있어야 만들 수 있어 makeRef로 받는다.
export function decodeValue(
  value: unknown,
  makeRef: (path: string) => unknown,
  path: string
): unknown {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    return value.map((v, i) => decodeValue(v, makeRef, `${path}[${i}]`));
  }
  const tagged = value as Record<string, never>;
  if (!Object.hasOwn(tagged, TAG)) {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [
        k,
        decodeValue(v, makeRef, `${path}.${k}`),
      ])
    );
  }
  switch (tagged[TAG] as string) {
    case 'number':
      return Number(tagged.value);
    case 'timestamp':
      return new Timestamp(tagged.seconds, tagged.nanoseconds);
    case 'geopoint':
      return new GeoPoint(tagged.latitude, tagged.longitude);
    case 'bytes':
      return Bytes.fromBase64String(tagged.base64);
    case 'reference':
      return makeRef(tagged.path);
    case 'vector':
      return vector(tagged.values);
    default:
      throw new Error(`unknown ${TAG} at ${path}`);
  }
}

export function toDumpDoc(
  collectionName: string,
  id: string,
  data: Record<string, unknown>
): DumpDoc {
  // __id는 덤프가 문서 id를 적는 자리라, 같은 이름의 필드가 있으면 덮어써진다.
  if (Object.hasOwn(data, '__id')) {
    throw new Error(`reserved field __id at ${collectionName}/${id}`);
  }
  const fields = encodeValue(data, `${collectionName}/${id}`);
  return { __id: id, ...(fields as Record<string, unknown>) };
}
