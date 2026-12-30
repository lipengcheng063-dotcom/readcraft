#!/usr/bin/env node
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');

const ROOT = __dirname;
const DATA = path.join(ROOT, 'data');
const BOOKS_DIR = path.join(DATA, 'books');
const UPLOADS = path.join(ROOT, 'uploads');
const PUBLIC = path.join(ROOT, 'public');
const PARSER = path.join(ROOT, 'parser.py');
const REQUIREMENTS = path.join(ROOT, 'requirements.txt');
const PYDEPS = path.join(ROOT, 'pydeps');
const PORT = Number(process.env.PORT || 4173);
const HOST = process.env.PORT ? '0.0.0.0' : '127.0.0.1';
const MAX_BODY = 120 * 1024 * 1024; // 120MB

for (const d of [DATA, BOOKS_DIR, UPLOADS, PUBLIC]) fs.mkdirSync(d, { recursive: true });

let writeChain = Promise.resolve();
function serialize(fn) {
  const next = writeChain.then(fn, fn);
  writeChain = next.catch(() => {});
  return next;
}
function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
function writeJson(file, obj) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}
function bookDir(id) { return path.join(BOOKS_DIR, id); }
function metaFile(id) { return path.join(bookDir(id), 'meta.json'); }
function contentFile(id) { return path.join(bookDir(id), 'content.json'); }
function loadMeta(id) { return readJson(metaFile(id), null); }
function loadContent(id) { return readJson(contentFile(id), []); }
function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function uid() { return crypto.randomBytes(6).toString('hex'); }
function getSettings() {
  return readJson(path.join(DATA, 'settings.json'), { aiBaseUrl: '', aiKey: '', aiModel: '' });
}

function computeProgress(meta) {
  const chapters = meta.chapters || [];
  const read = new Set(meta.readChapters || []);
  const total = chapters.length;
  const readChars = chapters.reduce((s, c) => s + (read.has(c.index) ? c.chars : 0), 0);
  const pct = meta.totalChars > 0 ? Math.round((readChars / meta.totalChars) * 100) : 0;
  return {
    percent: pct,
    readChapters: read.size,
    totalChapters: total,
    readChars,
    totalChars: meta.totalChars,
    finished: !!meta.finished,
    lastReadAt: meta.lastReadAt || null,
    cardCount: (meta.cards || []).length,
    masteredCards: (meta.cards || []).filter(c => c.mastery === 'mastered').length,
  };
}

function withProgress(meta) {
  return meta ? { ...meta, progress: computeProgress(meta) } : null;
}

// ---------------- AI 可选增强 ----------------
async function aiChat(systemPrompt, userPrompt) {
  const s = getSettings();
  if (!s.aiBaseUrl || !s.aiKey || !s.aiModel) {
    throw new Error('未配置 AI 接口，请先在「设置」中填写接口地址、密钥与模型名');
  }
  let url = s.aiBaseUrl.trim().replace(/\/+$/, '');
  if (!url.endsWith('/chat/completions')) url += '/chat/completions';
  const resp = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + s.aiKey.trim() },
    body: JSON.stringify({
      model: s.aiModel.trim(),
      temperature: 0.3,
      messages: [{ role: 'system', content: systemPrompt }, { role: 'user', content: userPrompt }],
    }),
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error(data.error?.message || `AI 接口返回 ${resp.status}`);
  const text = data.choices?.[0]?.message?.content;
  if (!text) throw new Error('AI 未返回有效内容');
  return text.trim();
}

function parseAiJson(text) {
  const m = text.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  const raw = m ? m[1] : text;
  const start = raw.indexOf('[');
  const end = raw.lastIndexOf(']');
  if (start < 0 || end <= start) throw new Error('AI 返回格式无法解析为卡片数组');
  return JSON.parse(raw.slice(start, end + 1));
}

// ---------------- 规则生成卡片 ----------------
function termFromPoint(text) {
  const m = text.match(/^(?:所谓)?([「“]?[\u4e00-\u9fa5A-Za-z0-9\-]{2,16}[」”]?)(?:，)?(?:是指|指的是|定义为|即指|就是|称为|意味着)/);
  return m ? m[1].replace(/[「”」“]/g, '') : '';
}
function makeRuleCards(meta, chapterIndex) {
  const ch = meta.chapters.find(c => c.index === chapterIndex);
  if (!ch) throw new Error('章节不存在');
  const existing = new Set((meta.cards || []).map(c => c.back.slice(0, 60)));
  const cards = [];
  for (const p of (ch.points || [])) {
    const text = p.text.trim();
    if (existing.has(text.slice(0, 60))) continue;
    existing.add(text.slice(0, 60));
    let front = '';
    if (p.type === '概念') {
      const term = termFromPoint(text);
      front = term ? `「${term}」是什么？` : `本章如何定义核心概念？`;
    } else if (p.type === '方法') {
      front = `本章提出了哪些可落地的方法或步骤？`;
    } else if (p.type === '金句') {
      const q = text.match(/[“「『"]([^”」』"]{4,40})/);
      front = q ? `如何理解「${q[1]}」？` : `这句话带给你的启发是什么？`;
    } else if (p.type === '观点') {
      front = `作者在「${ch.title}」中的核心判断是什么？`;
    } else {
      front = `「${ch.title}」的关键要点是什么？`;
    }
    cards.push({
      id: uid(), chapterIndex, chapterTitle: ch.title,
      type: p.type, front, back: text,
      source: `《${meta.title}》· ${ch.title}`,
      mastery: 'new', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    });
  }
  return cards;
}

async function makeAiCards(meta, chapterIndex) {
  const content = loadContent(meta.id);
  const ch = content[chapterIndex];
  if (!ch) throw new Error('章节内容不存在');
  const body = ch.text.slice(0, 14000);
  const prompt = `请严格依据以下书籍章节原文，提取 5-10 张读书卡片，以 JSON 数组返回。
每张卡片字段：type（概念/观点/金句/方法/要点）、front（启发式提问，不超过 50 字）、back（忠于原文的准确表述，不超过 180 字）。
禁止编造原文没有的内容。只输出 JSON 数组。

章节标题：${ch.title}
原文：
${body}`;
  const raw = await aiChat('你是严谨的读书卡片整理助手，只依据给定原文工作，输出合法 JSON。', prompt);
  const arr = parseAiJson(raw);
  return arr.slice(0, 15).filter(x => x && x.front && x.back).map(x => ({
    id: uid(), chapterIndex, chapterTitle: ch.title,
    type: ['概念', '观点', '金句', '方法', '要点'].includes(x.type) ? x.type : '要点',
    front: String(x.front).slice(0, 200), back: String(x.back).slice(0, 800),
    source: `《${meta.title}》· ${ch.title}`,
    mastery: 'new', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  }));
}

// ---------------- 读书笔记汇总 ----------------
function buildRuleSummary(meta) {
  const p = computeProgress(meta);
  const read = new Set(meta.readChapters || []);
  const cards = meta.cards || [];
  const chNotes = meta.chapterNotes || {};
  const lines = [];
  lines.push(`# 《${meta.title}》读书笔记`);
  lines.push('');
  lines.push(`- 作者：${meta.author || '未记录'}`);
  lines.push(`- 格式：${meta.format}　|　字数：${meta.totalChars.toLocaleString()} 字　|　章节：${meta.chapters.length} 章`);
  lines.push(`- 导入时间：${meta.createdAt.slice(0, 10)}　|　阅读进度：${p.percent}%（${p.readChapters}/${p.totalChapters} 章）`);
  if (meta.finishedAt) lines.push(`- 读完时间：${meta.finishedAt.slice(0, 10)}`);
  lines.push('');
  lines.push('## 一、章节脉络');
  lines.push('');
  for (const ch of meta.chapters) {
    const mark = read.has(ch.index) ? '[x]' : '[ ]';
    const pts = (ch.points || []).slice(0, 2).map(x => x.text.slice(0, 90)).join('；');
    lines.push(`- ${mark} **${ch.title}**（${ch.chars} 字）${pts ? '：' + pts : ''}`);
    if (chNotes[ch.index]) lines.push(`  - 章节笔记：${chNotes[ch.index].replace(/\n/g, '\n  ')}`);
  }
  lines.push('');
  lines.push('## 二、核心卡片');
  lines.push('');
  if (!cards.length) {
    lines.push('_尚未生成读书卡片，可在「卡片」视图从章节提炼。_');
  } else {
    for (const t of ['概念', '观点', '方法', '金句', '要点']) {
      const group = cards.filter(c => c.type === t);
      if (!group.length) continue;
      lines.push(`### ${t}（${group.length}）`);
      group.forEach((c, i) => {
        lines.push(`${i + 1}. ${c.front}`);
        lines.push(`   - ${c.back}`);
      });
      lines.push('');
    }
  }
  lines.push('## 三、读书心得');
  lines.push('');
  lines.push(meta.insights && meta.insights.trim() ? meta.insights.trim() : '_（在此写下你的心得：这本书改变了哪个认知？哪些内容可以立刻实践？）_');
  lines.push('');
  lines.push('## 四、行动清单');
  lines.push('');
  const actions = cards.filter(c => c.type === '方法');
  if (actions.length) actions.forEach((c, i) => lines.push(`${i + 1}. [ ] ${c.back.slice(0, 120)}`));
  else lines.push('- [ ] _（从「方法」类卡片中提炼可执行动作）_');
  lines.push('');
  return lines.join('\n');
}

async function buildAiSummary(meta) {
  const p = computeProgress(meta);
  const outline = meta.chapters.map(c =>
    `${c.index + 1}. ${c.title}：${(c.points || []).slice(0, 2).map(x => x.text.slice(0, 100)).join(' / ')}`
  ).join('\n');
  const cardsText = (meta.cards || []).map(c => `[${c.type}] ${c.front} → ${c.back}`).join('\n').slice(0, 12000);
  const notesText = Object.entries(meta.chapterNotes || {}).map(([k, v]) => `第${Number(k) + 1}章：${v}`).join('\n');
  const prompt = `请依据以下读书数据，生成一份结构完整的中文《${meta.title}》读书笔记与心得（Markdown）。
要求：
1. 包含「全书脉络」「核心观点」「金句与方法」「我的读书心得」「行动建议」五部分；
2. 只基于提供的资料归纳，不得编造书中不存在的内容；
3. 若「我的心得」资料为空，仅给出 3 个引导性问题，不要代写个人感受；
4. 语气客观、简练，可回查来源章节。

阅读进度：${p.percent}%（${p.readChapters}/${p.totalChapters} 章）
章节脉络：
${outline.slice(0, 12000)}

卡片：
${cardsText}

用户章节笔记：
${notesText}

用户全书心得：
${meta.insights || '（空）'}`;
  return await aiChat('你是严谨的读书笔记整理助手，忠于原文与用户记录，不虚构内容。', prompt);
}

// ---------------- HTTP 工具 ----------------
function sendJson(res, code, obj) {
  const buf = Buffer.from(JSON.stringify(obj), 'utf8');
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': buf.length,
    'Cache-Control': 'no-store',
  });
  res.end(buf);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', c => {
      size += c.length;
      if (size > MAX_BODY) { reject(new Error('文件超过 120MB 上限')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
async function readJsonBody(req) {
  const buf = await readBody(req);
  if (!buf.length) return {};
  try { return JSON.parse(buf.toString('utf8')); } catch { throw new Error('请求体不是合法 JSON'); }
}
const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8', '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.ico': 'image/x-icon',
};
function serveStatic(req, res, urlPath) {
  const rel = decodeURIComponent(urlPath === '/' ? '/index.html' : urlPath).replace(/^\/+/, '');
  const file = path.resolve(PUBLIC, rel);
  if (!file.startsWith(PUBLIC)) { res.writeHead(403); res.end('Forbidden'); return; }
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
    res.writeHead(404); res.end('Not found'); return;
  }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
}
function downloadText(res, filename, content, mime = 'text/markdown; charset=utf-8') {
  const buf = Buffer.from(content, 'utf8');
  res.writeHead(200, {
    'Content-Type': mime,
    'Content-Length': buf.length,
    'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
  });
  res.end(buf);
}

function execPy(cmd, args, timeout = 180000) {
  const env = {
    ...process.env,
    PYTHONPATH: [PYDEPS, process.env.PYTHONPATH].filter(Boolean).join(path.delimiter),
  };
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { maxBuffer: 4 * 1024 * 1024, timeout, env }, (err, stdout, stderr) => {
      if (err) return reject({ err, stdout, stderr });
      resolve(stdout);
    });
  });
}
async function installParserDeps(python) {
  try {
    await execPy(python, ['-m', 'pip', 'install', '--quiet', '--target', PYDEPS, '-r', REQUIREMENTS], 180000);
    return true;
  } catch { return false; }
}
async function runParser(inputPath, outPath) {
  const candidates = [process.env.PYTHON, 'python3', 'python'].filter(Boolean);
  let lastError = '未找到可用的 Python 解释器';
  for (const python of candidates) {
    for (let round = 0; round < 2; round++) {
      try {
        const stdout = await execPy(python, [PARSER, inputPath, outPath]);
        try { return JSON.parse(stdout); } catch { throw new Error('解析器输出异常'); }
      } catch (e) {
        const message = (() => {
          try { const j = JSON.parse(e.stdout); if (j && j.error) return j.error; } catch {}
          return e.stderr || e.stdout || (e.err && e.err.message) || '解析失败';
        })();
        lastError = message;
        const missingDep = /No module named|ModuleNotFoundError/i.test(message);
        if (e.err && (e.err.code === 'ENOENT' || e.err.code === 'EACCES')) break;
        if (missingDep && round === 0 && await installParserDeps(python)) continue;
        break;
      }
    }
  }
  throw new Error(lastError);
}

// ---------------- 路由 ----------------
async function handle(req, res) {
  const url = new URL(req.url, `http://${HOST}:${PORT}`);
  const p = url.pathname;
  const method = req.method;

  if (method === 'GET' && !p.startsWith('/api/')) return serveStatic(req, res, p);

  try {
    // 设置
    if (p === '/api/settings' && method === 'GET') return sendJson(res, 200, getSettings());
    if (p === '/api/settings' && method === 'POST') {
      const body = await readJsonBody(req);
      const s = {
        aiBaseUrl: String(body.aiBaseUrl || '').trim(),
        aiKey: String(body.aiKey || '').trim(),
        aiModel: String(body.aiModel || '').trim(),
      };
      return serialize(() => { writeJson(path.join(DATA, 'settings.json'), s); sendJson(res, 200, { ok: true, ...s, aiKeySet: !!s.aiKey }); });
    }

    // 书架
    if (p === '/api/books' && method === 'GET') {
      const files = fs.readdirSync(BOOKS_DIR).filter(f => f.endsWith('.json') && f !== 'settings.json');
      const list = [];
      for (const id of fs.readdirSync(BOOKS_DIR)) {
        const m = loadMeta(id);
        if (m) list.push(withProgress(m));
      }
      list.sort((a, b) => String(b.lastReadAt || b.createdAt).localeCompare(String(a.lastReadAt || a.createdAt)));
      return sendJson(res, 200, { books: list });
    }

    // 导入书籍
    if (p === '/api/books/import' && method === 'POST') {
      const rawName = Buffer.from(req.headers['x-filename'] || '', 'base64').toString('utf8');
      const filename = path.basename(rawName || 'book.epub');
      const ext = path.extname(filename).toLowerCase();
      if (!['.epub', '.mobi', '.pdf'].includes(ext)) throw new Error('仅支持 EPUB / MOBI / PDF 文件');
      const buf = await readBody(req);
      if (!buf.length) throw new Error('上传文件为空');
      const id = uid();
      const saved = path.join(UPLOADS, id + ext);
      fs.writeFileSync(saved, buf);
      const outPath = path.join(bookDir(id), '_parsed.json');
      fs.mkdirSync(bookDir(id), { recursive: true });
      let parsed;
      try {
        parsed = await runParser(saved, outPath);
      } catch (e) {
        try { fs.unlinkSync(saved); } catch {}
        throw e;
      }
      const parsedData = readJson(outPath, null);
      try { fs.unlinkSync(outPath); } catch {}
      if (!parsedData) throw new Error('解析结果为空');
      const now = new Date().toISOString();
      const meta = {
        id, title: parsedData.title, author: parsedData.author, language: parsedData.language,
        format: parsedData.format, filename, fileSize: buf.length,
        totalChars: parsedData.totalChars, needsOcr: parsedData.needsOcr, warnings: parsedData.warnings || [],
        createdAt: now, lastReadAt: null,
        chapters: parsedData.chapters.map(c => ({
          id: c.id, index: c.index, title: c.title, chars: c.chars,
          startPage: c.startPage, endPage: c.endPage, points: c.points,
        })),
        readChapters: [], progressLog: {}, cards: [], chapterNotes: {},
        insights: '', summary: '', finished: false, finishedAt: null,
      };
      const content = parsedData.chapters.map(c => ({ id: c.id, index: c.index, title: c.title, text: c.text, chars: c.chars, points: c.points }));
      await serialize(() => {
        writeJson(metaFile(id), meta);
        writeJson(contentFile(id), content);
      });
      return sendJson(res, 201, { book: withProgress(meta), parser: parsed });
    }

    // 单本书
    const mBook = p.match(/^\/api\/books\/([a-f0-9]+)$/);
    if (mBook && method === 'GET') {
      const meta = loadMeta(mBook[1]);
      if (!meta) return sendJson(res, 404, { error: '书籍不存在' });
      return sendJson(res, 200, { book: withProgress(meta) });
    }
    if (mBook && method === 'DELETE') {
      const id = mBook[1];
      return serialize(() => {
        fs.rmSync(bookDir(id), { recursive: true, force: true });
        for (const f of fs.readdirSync(UPLOADS)) if (f.startsWith(id + '.')) fs.unlinkSync(path.join(UPLOADS, f));
        sendJson(res, 200, { ok: true });
      });
    }

    // 章节正文
    const mCh = p.match(/^\/api\/books\/([a-f0-9]+)\/chapters\/(\d+)$/);
    if (mCh && method === 'GET') {
      const meta = loadMeta(mCh[1]);
      if (!meta) return sendJson(res, 404, { error: '书籍不存在' });
      const content = loadContent(mCh[1]);
      const ch = content[Number(mCh[2])];
      if (!ch) return sendJson(res, 404, { error: '章节不存在' });
      return sendJson(res, 200, {
        chapter: ch,
        note: meta.chapterNotes?.[ch.index] || '',
        read: (meta.readChapters || []).includes(ch.index),
      });
    }

    // 阅读进度
    if (p.match(/^\/api\/books\/[a-f0-9]+\/read$/) && method === 'POST') {
      const id = p.split('/')[3];
      const body = await readJsonBody(req);
      const index = Number(body.index);
      const read = body.read !== false;
      let updated = null;
      await serialize(() => {
        const meta = loadMeta(id);
        if (!meta) throw new Error('书籍不存在');
        const ch = meta.chapters.find(c => c.index === index);
        if (!ch) throw new Error('章节不存在');
        const set = new Set(meta.readChapters || []);
        if (read && !set.has(index)) {
          set.add(index);
          meta.progressLog = meta.progressLog || {};
          meta.progressLog[today()] = (meta.progressLog[today()] || 0) + ch.chars;
          meta.lastReadAt = new Date().toISOString();
        } else if (!read) {
          set.delete(index);
        }
        meta.readChapters = [...set].sort((a, b) => a - b);
        meta.finished = meta.readChapters.length === meta.chapters.length;
        if (meta.finished && !meta.finishedAt) meta.finishedAt = new Date().toISOString();
        if (!meta.finished) meta.finishedAt = null;
        writeJson(metaFile(id), meta);
        updated = withProgress(meta);
      });
      return sendJson(res, 200, { book: updated });
    }

    // 手动标记读完
    if (p.match(/^\/api\/books\/[a-f0-9]+\/finish$/) && method === 'POST') {
      const id = p.split('/')[3];
      const body = await readJsonBody(req);
      const finished = body.finished !== false;
      let updated = null;
      await serialize(() => {
        const meta = loadMeta(id);
        if (!meta) throw new Error('书籍不存在');
        meta.finished = finished;
        meta.finishedAt = finished ? new Date().toISOString() : null;
        if (finished) meta.readChapters = meta.chapters.map(c => c.index);
        writeJson(metaFile(id), meta);
        updated = withProgress(meta);
      });
      return sendJson(res, 200, { book: updated });
    }

    // 卡片 CRUD
    if (p.match(/^\/api\/books\/[a-f0-9]+\/cards$/) && method === 'POST') {
      const id = p.split('/')[3];
      const body = await readJsonBody(req);
      let updated = null;
      await serialize(() => {
        const meta = loadMeta(id);
        if (!meta) throw new Error('书籍不存在');
        meta.cards = meta.cards || [];
        const card = body.card || {};
        const now = new Date().toISOString();
        if (card.id) {
          const i = meta.cards.findIndex(c => c.id === card.id);
          if (i >= 0) meta.cards[i] = { ...meta.cards[i], ...card, updatedAt: now };
          else meta.cards.push({ ...card, id: uid(), createdAt: now, updatedAt: now });
        } else {
          meta.cards.push({
            id: uid(), chapterIndex: Number(card.chapterIndex ?? 0),
            chapterTitle: card.chapterTitle || '', type: card.type || '要点',
            front: String(card.front || '').slice(0, 300),
            back: String(card.back || '').slice(0, 2000),
            source: card.source || `《${meta.title}》`,
            mastery: 'new', createdAt: now, updatedAt: now,
          });
        }
        writeJson(metaFile(id), meta);
        updated = withProgress(meta);
      });
      return sendJson(res, 200, { book: updated });
    }
    const mCard = p.match(/^\/api\/books\/([a-f0-9]+)\/cards\/([a-f0-9]+)$/);
    if (mCard && method === 'DELETE') {
      const [, id, cardId] = mCard;
      let updated = null;
      await serialize(() => {
        const meta = loadMeta(id);
        if (!meta) throw new Error('书籍不存在');
        meta.cards = (meta.cards || []).filter(c => c.id !== cardId);
        writeJson(metaFile(id), meta);
        updated = withProgress(meta);
      });
      return sendJson(res, 200, { book: updated });
    }

    // 卡片提炼
    if (p.match(/^\/api\/books\/[a-f0-9]+\/cards\/extract$/) && method === 'POST') {
      const id = p.split('/')[3];
      const body = await readJsonBody(req);
      const index = Number(body.index || 0);
      const mode = body.mode === 'ai' ? 'ai' : 'rule';
      const meta = loadMeta(id);
      if (!meta) throw new Error('书籍不存在');
      const cards = mode === 'ai' ? await makeAiCards(meta, index) : makeRuleCards(meta, index);
      let updated = null;
      await serialize(() => {
        const m = loadMeta(id);
        m.cards = [...(m.cards || []), ...cards];
        writeJson(metaFile(id), m);
        updated = withProgress(m);
      });
      return sendJson(res, 200, { added: cards.length, book: updated });
    }

    // 章节笔记
    if (p.match(/^\/api\/books\/[a-f0-9]+\/note$/) && method === 'POST') {
      const id = p.split('/')[3];
      const body = await readJsonBody(req);
      const index = Number(body.index);
      let updated = null;
      await serialize(() => {
        const meta = loadMeta(id);
        if (!meta) throw new Error('书籍不存在');
        meta.chapterNotes = meta.chapterNotes || {};
        if (body.text && body.text.trim()) meta.chapterNotes[index] = String(body.text);
        else delete meta.chapterNotes[index];
        writeJson(metaFile(id), meta);
        updated = withProgress(meta);
      });
      return sendJson(res, 200, { book: updated });
    }

    // 全书心得
    if (p.match(/^\/api\/books\/[a-f0-9]+\/insights$/) && method === 'POST') {
      const id = p.split('/')[3];
      const body = await readJsonBody(req);
      let updated = null;
      await serialize(() => {
        const meta = loadMeta(id);
        if (!meta) throw new Error('书籍不存在');
        meta.insights = String(body.text || '');
        writeJson(metaFile(id), meta);
        updated = withProgress(meta);
      });
      return sendJson(res, 200, { book: updated });
    }

    // 生成读书笔记汇总
    if (p.match(/^\/api\/books\/[a-f0-9]+\/summary\/generate$/) && method === 'POST') {
      const id = p.split('/')[3];
      const body = await readJsonBody(req);
      const meta = loadMeta(id);
      if (!meta) throw new Error('书籍不存在');
      const text = body.mode === 'ai' ? await buildAiSummary(meta) : buildRuleSummary(meta);
      await serialize(() => {
        const m = loadMeta(id);
        m.summary = text;
        writeJson(metaFile(id), m);
      });
      return sendJson(res, 200, { summary: text });
    }

    // 导出
    const mExp = p.match(/^\/api\/books\/([a-f0-9]+)\/export\/(notes|cards-md|cards-tsv)$/);
    if (mExp && method === 'GET') {
      const [, id, type] = mExp;
      const meta = loadMeta(id);
      if (!meta) throw new Error('书籍不存在');
      const safe = meta.title.replace(/[\\/:*?"<>|]/g, '_');
      if (type === 'notes') {
        const text = meta.summary || buildRuleSummary(meta);
        return downloadText(res, `${safe}-读书笔记.md`, text);
      }
      if (type === 'cards-md') {
        const lines = [`# 《${meta.title}》读书卡片`, ''];
        for (const c of (meta.cards || [])) {
          lines.push(`## [${c.type}] ${c.front}`, '', c.back, '', `> 来源：${c.source}`, '');
        }
        return downloadText(res, `${safe}-读书卡片.md`, lines.join('\n'));
      }
      const esc = s => `"${String(s || '').replace(/"/g, '""').replace(/\n/g, ' ')}"`;
      const rows = [`"问题"、"答案"、"标签"、"来源"`];
      for (const c of (meta.cards || [])) {
        rows.push([esc(c.front), esc(c.back), esc(c.type), esc(c.source)].join('\t'));
      }
      return downloadText(res, `${safe}-Anki.tsv`, '\uFEFF' + rows.join('\n'), 'text/tab-separated-values; charset=utf-8');
    }

    return sendJson(res, 404, { error: '接口不存在' });
  } catch (e) {
    return sendJson(res, 400, { error: e.message || '请求处理失败' });
  }
}

http.createServer(handle).listen(PORT, HOST, () => {
  console.log(`ReadCraft running at http://${HOST}:${PORT}`);
});
