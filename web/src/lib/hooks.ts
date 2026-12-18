import { useCallback, useEffect, useRef, useState } from 'react';

/** 加载态：loading / error / data；reload 重新拉取 */
export function useAsync<T>(fn: () => Promise<T>, deps: unknown[]) {
  const [state, setState] = useState<{ data: T | null; error: string | null; loading: boolean }>({ data: null, error: null, loading: true });
  const seq = useRef(0);
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const run = useCallback(async () => {
    const id = ++seq.current;
    setState((s) => ({ ...s, loading: true, error: null }));
    try {
      const data = await fnRef.current();
      if (id === seq.current) setState({ data, error: null, loading: false });
    } catch (e) {
      if (id === seq.current) setState((s) => ({ ...s, loading: false, error: e instanceof Error ? e.message : String(e) }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => { void run(); }, [run]);
  return { ...state, reload: run };
}

/** 防重锁：执行期间 busy=true，忽略并发点击 */
export function useLock(): [boolean, <T>(fn: () => Promise<T>) => Promise<T | undefined>] {
  const [busy, setBusy] = useState(false);
  const lockRef = useRef(false);
  const run = useCallback(async <T,>(fn: () => Promise<T>) => {
    if (lockRef.current) return undefined;
    lockRef.current = true;
    setBusy(true);
    try { return await fn(); } finally { lockRef.current = false; setBusy(false); }
  }, []);
  return [busy, run];
}
