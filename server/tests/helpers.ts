/** 集成测试公用脚手架：独立临时 SQLite（WAL）+ 真 Fastify app.inject()，不联网。 */
import { expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance, InjectOptions, LightMyRequestResponse as InjectResponse } from 'fastify';
import { PrismaClient } from '@prisma/client';
import { createPrisma } from '../src/lib/prisma';
import { buildApp } from '../src/app';
import type { FetchLike } from '../src/modules/notify/webhook-channel';
import type { NotifyService, NotifyServiceOptions } from '../src/modules/notify/service';

export const PASSCODE = 'verify-local-passcode';
export type Joined = { token: string; userId: string; kitchenId: string; currentRole: string; user: { id: string } };

export interface Harness {
  tmp: string;
  prisma: PrismaClient;
  app: FastifyInstance;
  notify: NotifyService;
  joined(code: string, role: 'CHEF' | 'DINER'): Promise<Joined>;
  call(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, token?: string, payload?: InjectOptions['payload'], headers?: Record<string, string>): Promise<InjectResponse>;
  cleanup(): Promise<void>;
}

const saved: Record<string, string | undefined> = {};
function setEnv(k: string, v: string | undefined) {
  if (!(k in saved)) saved[k] = process.env[k];
  if (v === undefined) delete process.env[k];
  else process.env[k] = v;
}

/** 假 Webhook：可编程的失败次数，记录每次请求。 */
export interface FakeWebhook {
  fetch: FetchLike;
  calls: Array<{ url: string; body: Record<string, unknown> }>;
  failTimes: number;
}
export function fakeWebhook(failTimes = 0): FakeWebhook {
  const fw: FakeWebhook = {
    calls: [],
    failTimes,
    fetch: async (url, init) => {
      fw.calls.push({ url, body: JSON.parse(init?.body ?? '{}') });
      if (fw.failTimes > 0) {
        fw.failTimes--;
        return { ok: false, status: 500 };
      }
      return { ok: true, status: 200 };
    },
  };
  return fw;
}

export async function setupHarness(opts: { fetch?: FetchLike; notify?: NotifyServiceOptions } = {}): Promise<Harness> {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hk-v104-'));
  setEnv('DATABASE_URL', `file:${path.join(tmp, 'kitchen.db')}`);
  setEnv('JWT_SECRET', 'verify-local-secret-0123456789abcdef');
  setEnv('FAMILY_JOIN_PASSCODE', PASSCODE);
  setEnv('DEV_MOCK_WX_LOGIN', 'true');
  setEnv('DEV_ALLOW_SELF_VERIFY', 'false');
  setEnv('UPLOAD_DIR', path.join(tmp, 'uploads'));
  setEnv('CATALOG_DIR', path.join(tmp, 'catalog'));
  fs.mkdirSync(path.join(tmp, 'catalog'), { recursive: true });
  fs.copyFileSync(path.resolve(__dirname, '../../data/catalog.json'), path.join(tmp, 'catalog', 'catalog.json'));
  const prisma = await createPrisma({ wal: true });
  const app = await buildApp({ prisma, notify: { fetch: opts.fetch, retryDelayMs: 0, sleep: async () => undefined, ...(opts.notify ?? {}) } });

  const joined = async (code: string, role: 'CHEF' | 'DINER') => {
    const pre = await app.inject({ method: 'POST', url: '/api/v1/auth/wx-login', payload: { code } });
    const r = await app.inject({ method: 'POST', url: '/api/v1/auth/join', headers: { authorization: `Bearer ${pre.json().data.preToken}` }, payload: { passcode: PASSCODE, role } });
    if (r.statusCode !== 200) throw new Error(r.body);
    const d = r.json().data as Joined;
    return { ...d, userId: d.user.id };
  };
  const call = async (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, token?: string, payload?: InjectOptions['payload'], headers: Record<string, string> = {}) =>
    app.inject({ method, url, headers: token ? { authorization: `Bearer ${token}`, ...headers } : headers, ...(payload === undefined ? {} : { payload }) });

  return {
    tmp, prisma, app, notify: app.notify, joined, call,
    async cleanup() {
      await app.notify.onIdle();
      await app.close();
      await prisma.$disconnect();
      fs.rmSync(tmp, { recursive: true, force: true });
    },
  };
}

export function expectError(r: InjectResponse, status: number, code: string) {
  expect(r.statusCode, r.body).toBe(status);
  expect(r.json().error.code, r.body).toBe(code);
}

export function data<T = any>(r: InjectResponse): T {
  expect(r.statusCode, r.body).toBeLessThan(300);
  return r.json().data;
}
