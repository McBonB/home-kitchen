import { useEffect, useState } from 'react';
import { ApiError } from '../services/api';

type ToastItem = { id: number; text: string; kind: 'info' | 'ok' | 'err' };
const listeners = new Set<(items: ToastItem[]) => void>();
let items: ToastItem[] = [];
let seq = 0;

export function toast(text: string, kind: ToastItem['kind'] = 'info', ms = 2200): void {
  const id = ++seq;
  items = [...items.slice(-2), { id, text, kind }];
  for (const l of listeners) l(items);
  window.setTimeout(() => {
    items = items.filter((t) => t.id !== id);
    for (const l of listeners) l(items);
  }, ms);
}
/** 常见英文校验词 → 中文（Zod 默认文案没走自定义 message 时兜底）；全部带 g，一条里出现几次就翻几次 */
const EN_TO_ZH: Array<[RegExp, string]> = [
  [/Number must be greater than or equal to (\d+(?:\.\d+)?)/g, '数量不能少于 $1'],
  [/Number must be greater than (\d+(?:\.\d+)?)/g, '数量须大于 $1'],
  [/Number must be less than or equal to (\d+(?:\.\d+)?)/g, '数量不能超过 $1'],
  [/Number must be less than (\d+(?:\.\d+)?)/g, '数量须小于 $1'],
  [/Number must be an integer/g, '数量须是整数'],
  [/Number must be a finite number/g, '数量须是有效数字'],
  [/Number must be a multiple of (\d+(?:\.\d+)?)/g, '数量须是 $1 的倍数'],
  [/String must contain[^.,;，。；]*/g, '内容不符合格式要求'],
  [/String must (?:be|contain|not contain|match|start with|end with|be at least|be at most)[^.,;，。；]*/gi, '内容不符合格式要求'],
  [/Invalid (?:enum value|input: expected one of)[^,，]*(?:,\s*received [^,，]*)?/gi, '选项不在可选范围内'],
  [/Expected (?:"[^"]*"(?:\s*\|\s*"[^"]*")*|'[^']*'(?:\s*\|\s*'[^']*')*)[^,，]*(?:,\s*received [^,，]*)?/gi, '选项不在可选范围内'],
  [/Invalid datetime[^.,;，。；]*/gi, '时间格式不对'],
  [/Invalid url[^.,;，。；]*/gi, '地址格式不对'],
  [/Invalid input[^.,;，。；]*/gi, '填的内容不对'],
  [/Invalid [a-z_]+ value[^.,;，。；]*/gi, '填的内容不对'],
  [/Too big: expected string to be <=(\d+)[^,，]*/g, '内容太长了，最多 $1 个字'],
  [/Too small: expected string to be >=(\d+)[^,，]*/g, '内容太短了，至少 $1 个字'],
  [/Too (?:big|small): expected (?:array|number)[^,，]*?(\d+)[^,，]*/gi, '数量不在允许范围（$1）'],
  [/Expected [a-z ]+(?:, received [a-z]+)?/gi, '格式不对'],
  [/Unrecognized key[^.,;，。；]*/gi, '有不认识的多余字段'],
  [/Required/gi, '这一项必填'],
];
/** 翻不出中文时的统一兜底 */
const FALLBACK_TEXT = '请检查所填内容是否符合格式要求';
/** 把一条报错文案翻成给用户看的中文：翻英文校验词、剔掉内部环境变量提示、剩下的纯英文原文兜成中文 */
export function friendlyErrorText(raw: string): string {
  let s = raw;
  for (const [re, zh] of EN_TO_ZH) s = s.replace(re, zh);
  // 「（本地联调请设 XXX=true）」这类只给开发看的括注整段去掉；没括号的「请设 XXX=true」也去掉
  s = s
    .replace(/\s*[（(][^()（）]*DEV_ALLOW_[A-Z_]+\s*=\s*\S*[^()（）]*[)）]/g, '')
    .replace(/\s*[^，。；;：:]*DEV_ALLOW_[A-Z_]+\s*=\s*\S+/g, '')
    .replace(/\b[A-Z][A-Z0-9]*_[A-Z0-9_]{2,}\b/g, '相关配置') // 其余带下划线的环境变量名（WX_APPID / WX_MOCK_… 等）不让普通用户看见；不带下划线的 JPG / HEIC 是图片格式名，保留
    .trim();
  // 还夹着连续英文（校验原文、环境变量名）且整句没有中文可留：整条换成中文兜底，不向用户吐英文
  if (/[A-Za-z]{3,}/.test(s) && !/[\u4e00-\u9fff]/.test(s)) return FALLBACK_TEXT;
  return s;
}
export function toastError(e: unknown): void {
  const raw = e instanceof Error ? e.message : String(e);
  const msg = friendlyErrorText(raw);
  // 参数校验失败：后端 message 是笼统的「请求参数不合法」，真正原因在 details 里，拼给用户看
  const detail = e instanceof ApiError ? friendlyErrorText(e.details[0] ?? '') : '';
  toast(detail ? `${msg}：${detail}` : msg || '出错了，稍后再试', 'err', 3600);
}

export function Toaster() {
  const [list, setList] = useState<ToastItem[]>(items);
  useEffect(() => {
    listeners.add(setList);
    return () => { listeners.delete(setList); };
  }, []);
  return (
    <div className="toast-wrap" aria-live="polite">
      {list.map((t) => <div key={t.id} className={`toast ${t.kind}`}>{t.text}</div>)}
    </div>
  );
}
