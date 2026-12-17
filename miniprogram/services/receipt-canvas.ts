// 🧾 复古超市热敏小票风「催账 / 欠条图」：纯前端 Canvas 2D 渲染，零服务器算力。
// 布局计算（computeReceiptLayout）是纯函数，可在 Node / Vitest 里直接测；绘制与导出（renderReceiptToTempFile 等）只在小程序里跑。
import { INTIMATE_BASE } from '../shared/constants';

/** 亲密货币中文名（仅展示层；COIN 不上小票） */
const INTIMATE_TO_TEXT: Record<string, string> = { HUG: '拥抱', KISS: '亲吻', SLEEP: '睡觉' };

export type ReceiptPaymentType = 'HUG' | 'KISS' | 'SLEEP';
export interface ReceiptBillLine {
  paymentType: ReceiptPaymentType;
  amount: number;
  dishSummary: string;
  timeText: string;
}
export interface ReceiptDiner {
  nickname: string;
  hug: number;
  kiss: number;
  sleep: number;
  equivalentText: string;
  lines: ReceiptBillLine[];
}
export interface ReceiptPayload {
  kitchenName: string;
  dateText: string;
  equivalentText: string;
  diners: ReceiptDiner[];
}

/** 逻辑像素（CSS px）；真机按 dpr 放大画布像素，字不糊。 */
export const RECEIPT_WIDTH = 375;
const PAD = 22;
const TOOTH = 7; // 锯齿高度
const INNER = RECEIPT_WIDTH - PAD * 2;

/** bill 块：text=数量抬头（如「😘 2 亲吻」），itemLines=菜名折行，timeText/timeX/timeY=独立时间戳（绝不与菜名行共用拼接串） */
type BillBlock = { text: string; indent: number; itemLines: string[]; lineH: number; timeText: string; timeX: number; timeY: number; timeW: number };
type Block = { type: string; x: number; y: number; w: number; h: number; text?: string; fontPx?: number; indent?: number; lines?: number } & Partial<BillBlock>;

/** 菜名行与时间戳之间的最小水平间隙（px）；竖直方向时间戳要么与最后一行同一行且右边界 <= timeX - 间隙，要么独占下一行。 */
export const RECEIPT_TIME_GAP = 8;
const BILL_LINE_H = 18;

/** 菜名某一行的右边缘（逻辑 px） */
export function billLineRight(b: Block, line: string, measure?: Measure): number {
  return b.x + (b.indent ?? 0) + (measure ?? estimateTextWidth)(line, 12);
}
export interface ReceiptLayout {
  width: number;
  height: number;
  empty: boolean;
  tooth: number;
  blocks: Block[];
}

export type Measure = (text: string, fontPx: number) => number;

/** 字宽估算：CJK / Emoji / 全角按 1em，其余按 0.56em（真机可传 ctx.measureText）。 */
export function estimateTextWidth(text: string, fontPx: number): number {
  let w = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    const wide = code > 0x2e7f || code === 0x200d || (code >= 0xfe0f && code <= 0xfe0f) || (code >= 0x1f000 && code <= 0x1faff);
    w += wide ? fontPx : fontPx * 0.56;
  }
  return w;
}

/** 逐字折行（中英文 / Emoji 都不会被劈开）。 */
export function wrapText(text: string, maxWidth: number, fontPx: number, measure: Measure): string[] {
  const lines: string[] = [];
  let cur = '';
  let curW = 0;
  for (const ch of text) {
    const cw = measure(ch, fontPx);
    if (cur && curW + cw > maxWidth) {
      lines.push(cur);
      cur = '';
      curW = 0;
    }
    cur += ch;
    curW += cw;
  }
  if (cur) lines.push(cur);
  return lines.length ? lines : [''];
}

/** 3 拥抱 = 1 亲吻，3 亲吻 = 1 睡觉：小票「折合」文案的换算依据。 */
export const RECEIPT_INTIMATE_BASE = INTIMATE_BASE;

export const RECEIPT_COLORS = {
  paper: '#fbf6ea',
  paperDark: '#efe6d2',
  ink: '#2b2622',
  inkSoft: '#6b625a',
  red: '#d1342b',
  dash: '#b8ad9c',
} as const;

/**
 * 纯布局：按内容动态算总高，所有块从上到下严格不重叠（后一块 y >= 前一块 y+h）。
 * empty=true 表示没有欠账（调用方应直接 Toast，不渲染）。
 */
export function computeReceiptLayout(input: ReceiptPayload, measure?: Measure): ReceiptLayout {
  const m = measure ?? estimateTextWidth;
  const blocks: Block[] = [];
  let y = TOOTH + 18;
  const push = (type: string, x: number, w: number, h: number, text?: string, fontPx?: number) => {
    blocks.push({ type, x, y, w, h, ...(text !== undefined ? { text } : {}), ...(fontPx !== undefined ? { fontPx } : {}) });
    y += h;
  };
  const text = (type: string, s: string, fontPx: number, x = PAD, w = INNER, lineHeight = fontPx * 1.5) => {
    const lines = wrapText(s, w, fontPx, m);
    push(type, x, w, lines.length * lineHeight, s, fontPx);
  };
  const gap = (h: number) => {
    y += h;
  };
  const dashed = (type: string) => push(type, PAD, INNER, 1);

  const empty = input.diners.every((d) => d.lines.length === 0);
  // 抬头
  text('kitchen', input.kitchenName || '私家小馆', 24, PAD, INNER, 34);
  push('title', PAD, INNER, 20, '— 欠 账 小 票 —', 13);
  text('date', `日期：${input.dateText}`, 12);
  dashed('dash');
  gap(10);

  if (empty) {
    text('empty', 'TA 目前不欠账啦，今天也要好好吃饭 ❤', 14);
    gap(8);
  }
  for (const d of input.diners) {
    if (!d.lines.length) continue;
    text('diner', `欠账人：${d.nickname}`, 15, PAD, INNER, 24);
    for (const l of d.lines) {
      const head = `${emojiOf(l.paymentType)} ${l.amount} ${INTIMATE_TO_TEXT[l.paymentType]}`;
      const headActual = m(head, 13);
      const indent = headActual + 12;
      const x0 = PAD + indent;
      // 菜名逐字折行（原样保留，含 `|` 与 Emoji），可用宽度 = 整行右边界 - 抬头缩进
      const lines = wrapText(l.dishSummary || '—', PAD + INNER - x0, 12, m);
      // 时间戳独立：先量宽；与最后一行同行必须满足「行右边缘 + gap <= timeX」，否则独占菜名下一行 → 0px 重叠
      const timeW = m(l.timeText, 10);
      const timeX = PAD + INNER - timeW;
      const lastRight = x0 + m(lines[lines.length - 1], 12);
      const sameLine = lastRight + RECEIPT_TIME_GAP < timeX;
      const timeY = sameLine ? y + (lines.length - 1) * BILL_LINE_H + 2 : y + lines.length * BILL_LINE_H + 2;
      const h = Math.max(20, timeY + 12 - y);
      blocks.push({ type: 'bill', x: PAD, y, w: INNER, h, text: head, fontPx: 13, indent, lines: lines.length, itemLines: lines, lineH: BILL_LINE_H, timeText: l.timeText, timeX, timeY, timeW });
      y += h;
    }
    const totals = `${emojiOf('HUG')} ${d.hug}  ${emojiOf('KISS')} ${d.kiss}  ${emojiOf('SLEEP')} ${d.sleep}`;
    text('subtotal', `小计：${totals}`, 13);
    text('equivalent', `3:1 折合：${d.equivalentText}`, 12, PAD, INNER, 20);
    dashed('dash');
    gap(10);
  }
  if (!empty) {
    text('total', `合计折合：${input.equivalentText}`, 14);
    gap(6);
  }
  // 印章：底部右侧，倾斜红框
  const stampW = 150;
  const stampH = 54;
  const stampY = y + 6;
  blocks.push({ type: 'stamp', x: RECEIPT_WIDTH - PAD - stampW, y: stampY, w: stampW, h: stampH, text: '请尽快结清', fontPx: 20 });
  y = stampY + stampH;
  gap(14);
  text('footer', '凭此票到厨房结清 · 拥抱亲吻睡觉皆可 😘', 11);
  text('footer', '本小票由私家小馆出图，仅供催账', 10);
  gap(10);
  return { width: RECEIPT_WIDTH, height: Math.ceil(y + TOOTH), empty, tooth: TOOTH, blocks };
}

function emojiOf(t: string): string {
  return t === 'KISS' ? '😘' : t === 'SLEEP' ? '😴' : '🤗';
}


// ---------- 小程序侧渲染（Node 单测不会调用到这里） ----------

interface Ctx2D {
  scale(x: number, y: number): void;
  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void;
  clearRect(x: number, y: number, w: number, h: number): void;
  fillStyle: string;
  strokeStyle: string;
  lineWidth: number;
  font: string;
  fillRect(x: number, y: number, w: number, h: number): void;
  beginPath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  closePath(): void;
  fill(): void;
  stroke(): void;
  setLineDash(d: number[]): void;
  fillText(s: string, x: number, y: number): void;
  strokeText(s: string, x: number, y: number): void;
  strokeRect(x: number, y: number, w: number, h: number): void;
  save(): void;
  restore(): void;
  translate(x: number, y: number): void;
  rotate(r: number): void;
  textAlign: string;
  textBaseline: string;
  globalAlpha: number;
  measureText(s: string): { width: number };
}

function fontOf(px: number, bold = false): string {
  return `${bold ? 'bold ' : ''}${px}px "PingFang SC", "Heiti SC", monospace`;
}

/** 画锯齿纸边（顶边朝下凸、底边朝上凸）。 */
function drawZigzag(ctx: Ctx2D, y: number, tooth: number, down: boolean, width: number) {
  const step = 12;
  ctx.beginPath();
  ctx.moveTo(0, y);
  for (let x = 0; x < width; x += step) {
    ctx.lineTo(x + step / 2, down ? y + tooth : y - tooth);
    ctx.lineTo(x + step, y);
  }
  ctx.lineTo(width, down ? y - tooth : y + tooth);
  ctx.lineTo(0, down ? y - tooth : y + tooth);
  ctx.closePath();
  ctx.fill();
}

/** 按 computeReceiptLayout 的块逐个绘制；返回逻辑高度。 */
export function drawReceipt(ctx: Ctx2D, input: ReceiptPayload, dpr = 1): ReceiptLayout {
  const layout = computeReceiptLayout(input, (t, px) => {
    ctx.font = fontOf(px);
    return ctx.measureText(t).width;
  });
  const W = layout.width;
  const H = layout.height;
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = RECEIPT_COLORS.paper;
  ctx.fillRect(0, layout.tooth, W, H - layout.tooth * 2);
  ctx.fillStyle = RECEIPT_COLORS.paperDark;
  drawZigzag(ctx, layout.tooth, layout.tooth, false, W);
  drawZigzag(ctx, H - layout.tooth, layout.tooth, true, W);
  // 左右淡淡的「热敏纸」侧边阴影
  ctx.fillStyle = 'rgba(0,0,0,0.04)';
  ctx.fillRect(0, layout.tooth, 3, H - layout.tooth * 2);
  ctx.fillRect(W - 3, layout.tooth, 3, H - layout.tooth * 2);

  ctx.fillStyle = RECEIPT_COLORS.ink;
  ctx.textBaseline = 'top';
  for (const b of layout.blocks) {
    switch (b.type) {
      case 'dash': {
        ctx.strokeStyle = RECEIPT_COLORS.dash;
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(b.x, b.y + 0.5);
        ctx.lineTo(b.x + b.w, b.y + 0.5);
        ctx.stroke();
        ctx.setLineDash([]);
        break;
      }
      case 'stamp': {
        ctx.save();
        ctx.translate(b.x + b.w / 2, b.y + b.h / 2);
        ctx.rotate(-0.18);
        ctx.globalAlpha = 0.88;
        ctx.strokeStyle = RECEIPT_COLORS.red;
        ctx.lineWidth = 3;
        ctx.strokeRect(-b.w / 2, -b.h / 2, b.w, b.h);
        ctx.lineWidth = 1;
        ctx.strokeRect(-b.w / 2 + 4, -b.h / 2 + 4, b.w - 8, b.h - 8);
        ctx.fillStyle = RECEIPT_COLORS.red;
        ctx.font = fontOf(b.fontPx ?? 20, true);
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(b.text ?? '', 0, 1);
        ctx.restore();
        break;
      }
      case 'bill': {
        const lines = b.itemLines ?? [];
        ctx.textAlign = 'left';
        ctx.font = fontOf(13, true);
        ctx.fillText(b.text ?? '', b.x, b.y);
        ctx.font = fontOf(12);
        ctx.fillStyle = RECEIPT_COLORS.inkSoft;
        lines.forEach((ln, i) => ctx.fillText(ln, b.x + (b.indent ?? 0), b.y + i * (b.lineH ?? BILL_LINE_H)));
        ctx.font = fontOf(10);
        ctx.fillText(b.timeText ?? '', b.timeX ?? b.x, b.timeY ?? b.y);
        ctx.fillStyle = RECEIPT_COLORS.ink;
        break;
      }
      case 'kitchen':
      case 'title':
      case 'total': {
        ctx.textAlign = 'center';
        ctx.font = fontOf(b.fontPx ?? 14, true);
        ctx.fillText(b.text ?? '', W / 2, b.y);
        ctx.textAlign = 'left';
        break;
      }
      case 'equivalent':
      case 'subtotal': {
        ctx.textAlign = 'left';
        ctx.fillStyle = b.type === 'equivalent' ? RECEIPT_COLORS.red : RECEIPT_COLORS.inkSoft;
        ctx.font = fontOf(b.fontPx ?? 12, b.type === 'equivalent');
        ctx.fillText(b.text ?? '', b.x, b.y);
        ctx.fillStyle = RECEIPT_COLORS.ink;
        break;
      }
      default: {
        ctx.textAlign = 'left';
        ctx.font = fontOf(b.fontPx ?? 12);
        ctx.fillStyle = b.type === 'footer' || b.type === 'date' ? RECEIPT_COLORS.inkSoft : RECEIPT_COLORS.ink;
        ctx.fillText(b.text ?? '', b.x, b.y);
      }
    }
  }
  ctx.textAlign = 'left';
  return layout;
}

/** 微信 Canvas 2D 节点的最小形状（避免把 miniprogram-api-typings 拉进 Node 单测的类型依赖）。 */
export interface Canvas2DNode {
  width: number;
  height: number;
  getContext(type: '2d'): Ctx2D;
}

function wxApi<T>(name: string, options: Record<string, unknown>): Promise<T> {
  return new Promise((resolve, reject) => {
    const w = (globalThis as unknown as { wx: Record<string, (o: Record<string, unknown>) => void> }).wx;
    const fn = w?.[name];
    if (typeof fn !== 'function') return reject(new Error(`当前微信版本不支持 ${name}`));
    fn.call(w, { ...options, success: (r: T) => resolve(r), fail: (e: unknown) => reject(e) });
  });
}

type WxLike = { getWindowInfo?: () => { pixelRatio: number }; getSystemInfoSync?: () => { pixelRatio: number } };
function devicePixelRatio(): number | undefined {
  const w = (globalThis as unknown as { wx?: WxLike }).wx;
  return w?.getWindowInfo?.().pixelRatio ?? w?.getSystemInfoSync?.().pixelRatio;
}

const hasWx = (name: string) => typeof (globalThis as unknown as { wx?: Record<string, unknown> }).wx?.[name] === 'function';

/** 渲染高清小票并导出 PNG 临时文件路径。dpr 默认取设备像素比（最高 3）。 */
export async function renderReceiptToTempFile(canvas: Canvas2DNode, ctx: Ctx2D, input: ReceiptPayload, dpr?: number): Promise<string> {
  const ratio = dpr ?? Math.min(3, devicePixelRatio() ?? 2);
  const probe = computeReceiptLayout(input);
  canvas.width = Math.round(probe.width * ratio);
  canvas.height = Math.round(probe.height * ratio);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  drawReceipt(ctx, input, ratio);
  const r = await wxApi<{ tempFilePath: string }>('canvasToTempFilePath', {
    canvas,
    x: 0,
    y: 0,
    width: probe.width,
    height: probe.height,
    destWidth: Math.round(probe.width * ratio),
    destHeight: Math.round(probe.height * ratio),
    fileType: 'png',
  });
  return r.tempFilePath;
}

/** 保存到相册；相册权限被拒时弹窗引导去设置页，用户同意后自动重试一次。返回是否已保存。 */
export async function saveReceiptToAlbum(filePath: string): Promise<boolean> {
  try {
    await wxApi('saveImageToPhotosAlbum', { filePath });
    return true;
  } catch (e) {
    const msg = String((e as { errMsg?: string })?.errMsg ?? e);
    if (/auth|deny|denied/i.test(msg)) {
      const go = await wxApi<{ confirm: boolean }>('showModal', { title: '需要相册权限', content: '打开「保存到相册」权限后，才能把催账小票存下来', confirmText: '去设置' });
      if (!go.confirm) return false;
      const setting = await wxApi<{ authSetting: Record<string, boolean> }>('openSetting', {});
      if (!setting.authSetting || !setting.authSetting['scope.writePhotosAlbum']) return false;
      await wxApi('saveImageToPhotosAlbum', { filePath });
      return true;
    }
    await wxApi('showModal', { title: '保存失败', content: '小票图没能存进相册，请稍后再试', showCancel: false });
    return false;
  }
}

/** 转发微信好友：优先 showShareImageMenu，低版本优雅降级为「已保存」提示。 */
export async function shareReceiptImage(filePath: string): Promise<void> {
  if (hasWx('showShareImageMenu')) {
    try {
      await wxApi('showShareImageMenu', { path: filePath });
      return;
    } catch {
      /* 用户取消分享不算错 */
      return;
    }
  }
  await wxApi('showModal', { title: '转发好友', content: '当前微信版本不支持直接转发图片，请先保存到相册，再从相册发给 TA～', showCancel: false });
}
