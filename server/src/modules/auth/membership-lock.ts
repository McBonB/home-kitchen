/**
 * 进程内按 userId 串行化「成员资格变更」（create-kitchen / join-by-invite）。
 * 同一用户的并发请求排成一条 Promise 链逐个执行；不同用户互不阻塞。
 * 这是进程内那一层；跨进程那一层靠事务开头的写锁升级（见 service.ts 的 lockUserRow）。
 */
const tails = new Map<string, Promise<unknown>>();

export function withUserMembershipLock<T>(userId: string, fn: () => Promise<T>): Promise<T> {
  const prev = tails.get(userId) ?? Promise.resolve();
  const run = prev.catch(() => undefined).then(fn);
  const tail = run.catch(() => undefined).then(() => {
    if (tails.get(userId) === tail) tails.delete(userId); // 防链泄漏：队尾跑完即删
  });
  tails.set(userId, tail);
  return run;
}
