// 아직 끝나지 않은 작업을 키별로 하나만 둔다. 오프라인 setDoc처럼 끝나지 않는
// 저장을 기다리다 포기한 뒤 다시 시도해도 같은 작업을 이어 기다리게 해서, 같은
// 것이 두 번 만들어지지 않게 한다. 작업이 끝나면(성공·실패) 키를 비운다.
export function createInflightByKey<T>() {
  const running = new Map<string, Promise<T>>();
  return {
    has: (key: string) => running.has(key),
    run(key: string, start: () => Promise<T>): Promise<T> {
      const existing = running.get(key);
      if (existing) return existing;
      const promise = start();
      running.set(key, promise);
      const clear = () => {
        running.delete(key);
      };
      promise.then(clear, clear);
      return promise;
    },
  };
}

// 같은 키의 작업을 부른 순서대로 하나씩 실행한다. 앞 작업이 실패해도 다음 작업은
// 실행하고, 뒤에 기다리는 작업이 없으면 키를 비운다.
export function createSerialByKey() {
  const tails = new Map<string, Promise<unknown>>();
  return {
    has: (key: string) => tails.has(key),
    run<T>(key: string, start: () => Promise<T>): Promise<T> {
      const result = (tails.get(key) ?? Promise.resolve()).then(start);
      const clear = () => {
        if (tails.get(key) === tail) tails.delete(key);
      };
      const tail: Promise<void> = result.then(clear, clear);
      tails.set(key, tail);
      return result;
    },
  };
}
