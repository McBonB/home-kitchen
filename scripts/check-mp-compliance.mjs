#!/usr/bin/env node
// 微信个人主体小程序「2.1 纯工具类」合规门禁（零外部依赖，ESM）。
// 审核驳回理由：个人主体不得提供用户自行生成内容（文字 / 图片 / 音频）的记录与分享（社交-笔记类目）。
// 另外挡掉审核机（无彩色 Emoji 字体）会渲染成方框豆腐块 □ 的字符，以及真机 WXML 编译报错的反引号。
//
// 用法：node scripts/check-mp-compliance.mjs   （全部通过退出 0，任一项不通过退出 1）
// 扫描 miniprogram/ 下的 .ts / .js / .wxml / .json / .wxss（跳过 node_modules/ 与 assets/）；
// 可执行代码（.ts / .js）按 codeFiles 一起查，防止用 .js 后门绕过 API / 路由扫描。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MP = path.join(ROOT, 'miniprogram');

function walk(dir, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === 'node_modules' || ent.name === 'assets') continue;
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(p, out);
    else if (/\.(ts|js|wxml|json|wxss)$/.test(ent.name)) out.push(p);
  }
  return out;
}

const files = walk(MP);
const tsFiles = files.filter((f) => f.endsWith('.ts'));
const codeFiles = files.filter((f) => /\.(ts|js)$/.test(f)); // 小程序可执行代码（.ts + .js）
const wxmlFiles = files.filter((f) => f.endsWith('.wxml'));
const jsonFiles = files.filter((f) => f.endsWith('.json'));
const rel = (f) => path.relative(ROOT, f);
const read = (f) => fs.readFileSync(f, 'utf8');

/** 解析 <input …> 标签内的属性：返回 Map(name, value)；无值布尔属性（`password`）的 value 为 null。属性值里的引号 / 空格 / password 字样不会被当成属性名。 */
function parseAttrs(tag) {
  const attrs = new Map();
  const body = tag.replace(/^<\/?[a-zA-Z][\w-]*|\/?>$/g, '');
  const re = /([^\s=/>"']+)(?:\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
  for (const m of body.matchAll(re)) attrs.set(m[1], m[2] === undefined ? null : (m[3] ?? m[4] ?? m[5]));
  return attrs;
}

/** 在 source 里逐个匹配，返回 `文件:行  片段` */
function hits(f, re) {
  const src = read(f);
  const lines = src.split('\n');
  const out = [];
  for (const m of src.matchAll(re)) {
    const line = src.slice(0, m.index).split('\n').length;
    out.push(`${rel(f)}:${line}  ${lines[line - 1].trim().slice(0, 110)}`);
  }
  return out;
}

const checks = [];
function check(title, bad) {
  checks.push({ title, bad });
}

// 1) 媒体采集 / 上传 API
{
  const re = /\b(chooseMedia|chooseImage|chooseVideo|chooseMessageFile|uploadFile|startRecord|getRecorderManager|chooseAvatar|openDocument)\b/g;
  const bad = codeFiles.flatMap((f) => hits(f, re));
  check('0 处媒体采集 / 上传 API（chooseMedia / chooseImage / uploadFile / startRecord …）', bad);
}

// 2) 图片分享 / 转发
{
  // v6 精准白名单：只有「微信好友邀请卡片」这一种转发放开，且只在大厨小馆设置 / 食客我的两页；
  // 图片分享、保存相册、朋友圈在任何文件（含白名单页）都照拦
  const SHARE_PAGES_TS = new Set(['miniprogram/pages/chef/settings/index.ts', 'miniprogram/pages/diner/mine/index.ts']);
  const SHARE_PAGES_WXML = new Set(['miniprogram/pages/chef/settings/index.wxml', 'miniprogram/pages/diner/mine/index.wxml']);
  const bad = [
    ...codeFiles.flatMap((f) => hits(f, /\b(showShareImageMenu|saveImageToPhotosAlbum|onShareTimeline)\b/g)),
    ...codeFiles.filter((f) => !SHARE_PAGES_TS.has(rel(f))).flatMap((f) => hits(f, /\bonShareAppMessage\b/g)),
    ...wxmlFiles.filter((f) => !SHARE_PAGES_WXML.has(rel(f))).flatMap((f) => hits(f, /open-type\s*=\s*["']share["']/g)),
  ];
  check('0 处图片分享 / 转发（showShareImageMenu / saveImageToPhotosAlbum / onShareTimeline 全拦；onShareAppMessage / open-type="share" 仅白名单两页放行）', bad);
}

// 3) <textarea>
{
  const bad = wxmlFiles.flatMap((f) => hits(f, /<textarea\b/g));
  check('0 处 <textarea>（多行自由文本）', bad);
}

// 4) wx.showModal({ editable: true }) —— 系统弹窗里的自由文本输入
{
  const re = /wx\.showModal\s*\((?:[^()]|\((?:[^()]|\([^)]*\))*\))*?\beditable\b/g;
  const bad = codeFiles.flatMap((f) => hits(f, re));
  check('0 处 wx.showModal 带 editable（弹窗文本输入）', bad);
}

// 5) <input>：只许登录口令（独立的 password 属性名）或纯数字（type="number" / "digit" / "password" / "safe-password"）
//    属性名与属性值严格分开：placeholder="password" / name="password" 不算口令框；password="false" / {{false}} / 0 / "" 是明确假值，不放行。
{
  const bad = [];
  for (const f of wxmlFiles) {
    const src = read(f);
    for (const m of src.matchAll(/<input\b[^>]*>/g)) {
      const tag = m[0];
      const attrs = parseAttrs(tag);
      const type = attrs.get('type');
      const pwd = attrs.get('password'); // undefined = 没有该属性；null = 无值的布尔属性 <input password>
      const pwdTruthy = attrs.has('password') && (pwd === null || !/^(false|\{\{\s*false\s*\}\}|0|)$/.test(pwd.trim()));
      const ok = ['number', 'digit', 'password', 'safe-password'].includes(type ?? '') || pwdTruthy;
      if (!ok) {
        const line = src.slice(0, m.index).split('\n').length;
        bad.push(`${rel(f)}:${line}  ${tag.slice(0, 110)}`);
      }
    }
  }
  check('<input> 只允许独立 password 属性（登录口令）或 type="number" / "digit" / "password" / "safe-password"（纯数字）', bad);
}

// 6) 豆腐块字符：non-BMP（U+10000 以上）、ZWJ（U+200D）、变体选择符（U+FE0F），以及 BMP 里只有部分字体才有的符号
//    （安全白名单：· › ‹ ✓ × ＋ − ● ▲ ▼ → ⋯ —— 基础标点与几何符号，任何机型都有）
{
  const SAFE = new Set([...'›‹✓×＋−●▲▼→⋯·']);
  const RISKY_BMP = /[\u2190-\u2BFF\uFE0F\u200D]/; // 箭头、数学、杂项符号、装饰符号、变体选择符、ZWJ
  const bad = [];
  // miniprogram/shared/ 是 shared/*.ts 的字节级镜像（sync-shared 门禁锁死，不能在小程序侧单改）：
  // 那里只查硬性项 non-BMP / ZWJ / 变体选择符，不查 BMP 扩展符号
  const isMirror = (f) => rel(f).startsWith('miniprogram/shared');
  for (const f of [...wxmlFiles, ...codeFiles, ...jsonFiles]) {
    const src = read(f);
    const lines = src.split('\n');
    let line = 1;
    for (let i = 0; i < src.length; i++) {
      const code = src.codePointAt(i);
      line += src[i] === '\n' ? 1 : 0;
      const ch = String.fromCodePoint(code);
      const nonBmp = code > 0xffff || ch === '\u200d' || ch === '\ufe0f';
      if (nonBmp || (!isMirror(f) && RISKY_BMP.test(ch) && !SAFE.has(ch))) {
        bad.push(`${rel(f)}:${line}  U+${code.toString(16).toUpperCase().padStart(4, '0')} ${ch}  ${lines[line - 1].trim().slice(0, 90)}`);
        if (code > 0xffff) i++;
      }
    }
  }
  check('0 处 non-BMP / ZWJ / 变体选择符 / 高风险符号（.wxml / .ts / .js / .json，审核机无 Emoji 字体会出方框豆腐块）', bad);
}

// 7) .wxml 里的外链导流文案
{
  const re = /https?:\/\/|xiaofan\.store|网页版|H5\b|浏览器打开/gi;
  const bad = wxmlFiles.flatMap((f) => hits(f, re));
  check('0 处 .wxml 外链导流文案（http:// / https:// / xiaofan.store / 网页版）', bad);
}

// 8) .wxml 反引号（真机 WXML 编译报错）
{
  const bad = wxmlFiles.flatMap((f) => hits(f, /`/g));
  check('0 处 .wxml 反引号', bad);
}

// 9) 路由完整性：app.json 的 pages / tabBar.list、usingComponents、代码里的 url: '/pages/…' 全部对应真实文件
{
  const bad = [];
  const app = JSON.parse(read(path.join(MP, 'app.json')));
  const pageExists = (p) => {
    const base = path.join(MP, p);
    const ok = ['.ts', '.wxml'].every((ext) => fs.existsSync(base + ext) && fs.statSync(base + ext).isFile());
    if (!ok) bad.push(`app.json 或代码引用的页面不存在（缺 .ts / .wxml）：${p}`);
    return ok;
  };
  for (const p of app.pages ?? []) pageExists(p);
  for (const t of app.tabBar?.list ?? []) {
    if (!(app.pages ?? []).includes(t.pagePath)) bad.push(`tabBar.list 里的 ${t.pagePath} 不在 app.json pages 中`);
    pageExists(t.pagePath);
  }
  for (const f of files.filter((x) => x.endsWith('.json'))) {
    let json;
    try { json = JSON.parse(read(f)); } catch { bad.push(`${rel(f)} 不是合法 JSON`); continue; }
    for (const [name, c] of Object.entries(json.usingComponents ?? {})) {
      if (/^(plugin|ext):\/\//.test(c)) continue; // 插件 / 扩展库外链，不在仓库内
      // 绝对路径按小程序根解析，相对路径按当前 JSON 所在目录解析；解析结果必须仍在 miniprogram/ 内且真有 <target>.json
      const target = c.startsWith('/') ? path.join(MP, c) : path.resolve(path.dirname(f), c);
      const inside = target === MP || target.startsWith(MP + path.sep);
      if (!inside) bad.push(`${rel(f)} 的组件 ${name} → ${c} 解析后越出 miniprogram/ 目录`);
      else if (!fs.existsSync(target + '.json') || !fs.statSync(target + '.json').isFile()) bad.push(`${rel(f)} 的组件 ${name} → ${c} 不存在`);
    }
  }
  // pages/ 目录下每个 index.wxml 都要在 app.json 里登记（防删页面漏登记 / 加页面漏登记）
  const declared = new Set(app.pages ?? []);
  for (const f of wxmlFiles) {
    const r = path.relative(MP, f).replace(/\.wxml$/, '').replace(/\\/g, '/');
    if (r.startsWith('pages/') && !declared.has(r)) bad.push(`页面文件存在但 app.json 没登记：${r}`);
  }
  for (const f of [...codeFiles, ...wxmlFiles]) {
    const src = read(f);
    const re = /url\s*[:=]\s*[`"'](\/pages\/[A-Za-z0-9_\/-]+)/g;
    for (const m of src.matchAll(re)) pageExists(m[1].slice(1));
  }
  check('路由完整：app.json pages / tabBar.list / usingComponents / 代码内 url 全部对应真实文件，0 死链', bad);
}

// 10) WXML 成对标签开闭栈平衡（防手改删标签把整页结构带歪：未闭合的 <view class="card">、多出来的 </view>）
//     只查必须成对的容器标签；自闭合（<input />、<image /> 等）与 <block wx:if /> 的单边写法不算在内。
{
  const PAIRED = ['view', 'block', 'scroll-view', 'swiper', 'swiper-item', 'button', 'text', 'picker', 'template', 'label', 'checkbox-group', 'checkbox', 'navigator', 'form', 'cover-view', 'movable-area', 'movable-view'];
  const VOID = new Set(['input', 'image', 'icon', 'progress', 'slider', 'switch', 'textarea', 'import', 'include', 'wxs']);
  const bad = [];
  for (const f of wxmlFiles) {
    const src = read(f).replace(/<!--[\s\S]*?-->/g, (c) => c.replace(/[^\n]/g, ' ')); // 注释里有标签不算
    const stack = [];
    const lineOf = (i) => src.slice(0, i).split('\n').length;
    // 属性值引号内的 > （如 {{item.value > 0 ? …}}）不算标签结束
    for (const m of src.matchAll(/<(\/?)([a-zA-Z][\w-]*)\b((?:"[^"]*"|'[^']*'|[^'"<>])*?)(\/?)>/g)) {
      const [, close, name, attrs, selfClose] = m;
      if (!PAIRED.includes(name) && !VOID.has(name)) continue;
      if (close) {
        const top = stack.pop();
        if (!top || top.name !== name) {
          bad.push(`${rel(f)}:${lineOf(m.index)}  </${name}> 对不上${top ? `未闭合的 <${top.name}>（第 ${top.line} 行）` : '空栈'}`);
          break;
        }
        continue;
      }
      if (selfClose || VOID.has(name)) continue; // 自闭合 / 空元素不入栈
      stack.push({ name, line: lineOf(m.index) });
    }
    for (const s of stack) bad.push(`${rel(f)}:${s.line}  <${s.name}> 没有闭合`);
  }
  check('WXML 成对标签（view / block / scroll-view / button / text / picker / template …）开闭栈平衡，0 未闭合 / 0 多余闭合', bad);
}

let failed = 0;
for (const c of checks) {
  if (c.bad.length) {
    failed++;
    console.log(`✗ ${c.title}  —— ${c.bad.length} 处`);
    for (const b of c.bad) console.log(`    ${b}`);
  } else {
    console.log(`✓ ${c.title}`);
  }
}
console.log(failed ? `[check-mp-compliance] ${failed}/${checks.length} 项不通过` : `[check-mp-compliance] ${checks.length}/${checks.length} 项全部通过`);
process.exit(failed ? 1 : 0);
