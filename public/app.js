'use strict';
const S = {
  books: [], currentId: null, view: 'shelf', chapterIndex: 0,
  chapter: null, chapterNote: '', chapterRead: false,
  cardFilter: '全部', cardQuery: '', reviewMode: false, reviewIdx: 0, reviewFlipped: false,
  settings: {},
};

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtNum = n => Number(n || 0).toLocaleString('zh-CN');
const dateStr = s => s ? String(s).slice(0, 10) : '—';

function toast(msg, error = false) {
  const el = $('toast');
  el.textContent = msg;
  el.className = 'toast show' + (error ? ' error' : '');
  clearTimeout(el._t);
  el._t = setTimeout(() => el.className = 'toast', 3200);
}
async function api(path, opts = {}) {
  const o = { ...opts };
  if (o.body && typeof o.body !== 'string' && !(o.body instanceof ArrayBuffer) && !(o.body instanceof Blob)) {
    o.headers = { 'Content-Type': 'application/json', ...(o.headers || {}) };
    o.body = JSON.stringify(o.body);
  }
  const r = await fetch(path, o);
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || `请求失败 (${r.status})`);
  return data;
}
function currentBook() { return S.books.find(b => b.id === S.currentId) || null; }
function syncBook(updated) {
  if (!updated) return;
  const i = S.books.findIndex(b => b.id === updated.id);
  if (i >= 0) S.books[i] = updated; else S.books.push(updated);
}

// ---------------- 全局布局 ----------------
function renderChrome() {
  document.querySelectorAll('.nav-item').forEach(b => b.classList.toggle('active', b.dataset.view === S.view));
  $('bookCount').textContent = S.books.length;
  $('shelfList').innerHTML = S.books.length ? S.books.map(b => `
    <div class="shelf-item ${b.id === S.currentId ? 'selected' : ''}" data-book="${b.id}">
      <div class="shelf-badge ${b.format}">${b.format}</div>
      <div class="shelf-item-info">
        <div class="shelf-item-title" title="${esc(b.title)}">${esc(b.title)}</div>
        <div class="shelf-item-meta">${b.progress.percent}% · ${b.progress.readChapters}/${b.progress.totalChapters} 章</div>
      </div>
    </div>`).join('') : '<div class="small muted" style="padding:8px">暂无书籍</div>';
  document.querySelectorAll('.shelf-item').forEach(el => el.onclick = () => openBook(el.dataset.book, 'reader'));

  const titles = {
    shelf: ['书架', '导入书籍源文件，自动切分章节与知识点'],
    reader: ['阅读', currentBook() ? `《${currentBook().title}》· 章节阅读与知识点提炼` : '选择一本书开始阅读'],
    cards: ['读书卡片', '概念 · 观点 · 金句 · 方法 · 自测复习'],
    progress: ['进度看板', '阅读轨迹、章节完成度与卡片掌握情况'],
    notes: ['笔记与心得', '章节笔记、全书心得与读书笔记汇总'],
    settings: ['设置', '本地数据存储与可选 AI 增强'],
  };
  const [t, sub] = titles[S.view] || titles.shelf;
  $('viewTitle').textContent = t;
  $('viewSubtitle').textContent = sub;
  $('topActions').innerHTML = '';
}

function render() {
  renderChrome();
  const root = $('viewRoot');
  if (S.view === 'shelf') renderShelf(root);
  else if (S.view === 'reader') renderReader(root);
  else if (S.view === 'cards') renderCards(root);
  else if (S.view === 'progress') renderProgress(root);
  else if (S.view === 'notes') renderNotes(root);
  else if (S.view === 'settings') renderSettings(root);
}

// ---------------- 书架 ----------------
function renderShelf(root) {
  const totalBooks = S.books.length;
  const finished = S.books.filter(b => b.progress.finished).length;
  const totalCards = S.books.reduce((s, b) => s + b.progress.cardCount, 0);
  root.innerHTML = `
    <div class="dropzone" id="dropzone">
      <div class="dz-icon" style="color:var(--accent)">▤</div>
      <h3>拖拽书籍到此处，或点击导入</h3>
      <div class="small muted">支持 EPUB / MOBI / PDF　·　自动识别目录、切分章节与知识点　·　文件仅保存在本机</div>
    </div>
    <div class="toolbar">
      <span class="muted small">共 ${totalBooks} 本 · 已读完 ${finished} 本 · 读书卡片 ${totalCards} 张</span>
    </div>
    ${totalBooks ? `<div class="book-grid">${S.books.map(b => `
      <div class="panel book-card" data-book="${b.id}">
        <div class="book-head">
          <div class="book-cover">${esc(b.title.slice(0, 1))}</div>
          <div style="min-width:0">
            <div class="book-title">${esc(b.title)}</div>
            <div class="book-author">${esc(b.author || '佚名')}</div>
            <div style="margin-top:6px"><span class="tag ${b.format}">${b.format}</span>
            ${b.progress.finished ? '<span class="tag green">已读完</span>' : ''}
            ${b.needsOcr ? '<span class="tag gold">需 OCR</span>' : ''}</div>
          </div>
        </div>
        <div>
          <div class="progress-track"><div class="progress-fill" style="width:${b.progress.percent}%"></div></div>
          <div class="book-foot" style="margin-top:6px">
            <span>${b.progress.percent}%（${b.progress.readChapters}/${b.progress.totalChapters} 章）</span>
            <span>${fmtNum(b.totalChars)} 字</span>
          </div>
        </div>
        <div class="book-foot">
          <span>卡片 ${b.progress.cardCount} 张 · 最后阅读 ${dateStr(b.lastReadAt)}</span>
          <button class="btn btn-sm btn-ghost" data-del="${b.id}">删除</button>
        </div>
      </div>`).join('')}</div>` : '<div class="empty"><div class="big">✦</div>书库还是空的，导入第一本书开始吧</div>'}
  `;
  const dz = $('dropzone');
  dz.onclick = () => $('fileInput').click();
  dz.ondragover = e => { e.preventDefault(); dz.classList.add('dragover'); };
  dz.ondragleave = () => dz.classList.remove('dragover');
  dz.ondrop = e => {
    e.preventDefault(); dz.classList.remove('dragover');
    if (e.dataTransfer.files[0]) importFile(e.dataTransfer.files[0]);
  };
  root.querySelectorAll('.book-card').forEach(el => el.onclick = e => {
    if (e.target.dataset.del) return;
    openBook(el.dataset.book, 'reader');
  });
  root.querySelectorAll('[data-del]').forEach(btn => btn.onclick = async e => {
    e.stopPropagation();
    const b = S.books.find(x => x.id === btn.dataset.del);
    confirmModal(`删除《${b.title}》？`, '将同时删除该书的章节、卡片、笔记与源文件，且不可恢复。', async () => {
      await api(`/api/books/${b.id}`, { method: 'DELETE' });
      if (S.currentId === b.id) S.currentId = null;
      await loadBooks();
      toast('已删除');
    });
  });
}

async function importFile(file) {
  const ext = file.name.split('.').pop().toLowerCase();
  if (!['epub', 'mobi', 'pdf'].includes(ext)) return toast('仅支持 EPUB / MOBI / PDF', true);
  toast(`正在解析《${file.name}》，请稍候…`);
  try {
    const b64 = btoa(String.fromCharCode(...new TextEncoder().encode(file.name)));
    const buf = await file.arrayBuffer();
    const res = await api('/api/books/import', {
      method: 'POST',
      headers: { 'X-Filename': b64, 'Content-Type': 'application/octet-stream' },
      body: buf,
    });
    syncBook(res.book);
    S.currentId = res.book.id;
    toast(`导入成功：${res.parser.chapters} 章 · ${fmtNum(res.parser.chars)} 字` +
      (res.book.warnings?.length ? '（有解析提示，请留意）' : ''));
    await openBook(res.book.id, 'reader');
  } catch (e) { toast('导入失败：' + e.message, true); }
}

// ---------------- 阅读 ----------------
async function openBook(id, view = 'reader') {
  S.currentId = id;
  S.view = view;
  S.chapterIndex = 0;
  await loadChapter(0);
  render();
}
async function loadChapter(index) {
  if (!S.currentId) return;
  const d = await api(`/api/books/${S.currentId}/chapters/${index}`);
  S.chapter = d.chapter;
  S.chapterNote = d.note;
  S.chapterRead = d.read;
  S.chapterIndex = index;
}
function renderReader(root) {
  const b = currentBook();
  if (!b) { S.view = 'shelf'; return render(); }
  $('topActions').innerHTML = `
    <button class="btn btn-sm" id="btnReaderCards">查看卡片</button>
    <button class="btn btn-sm" id="btnReaderNotes">笔记与心得</button>`;
  $('btnReaderCards').onclick = () => { S.view = 'cards'; render(); };
  $('btnReaderNotes').onclick = () => { S.view = 'notes'; render(); };

  root.innerHTML = `<div class="reader-layout">
    <div class="panel chapter-list">
      <div class="small muted" style="padding:4px 9px 10px;font-weight:600">目录 · ${b.progress.readChapters}/${b.progress.totalChapters} 已读</div>
      ${b.chapters.map(c => `
        <div class="chapter-item ${c.index === S.chapterIndex ? 'active' : ''}" data-ch="${c.index}">
          <input type="checkbox" class="chapter-check" data-check="${c.index}" ${S.chapterRead && c.index === S.chapterIndex ? 'checked' : (b.readChapters.includes(c.index) ? 'checked' : '')}>
          <span>${esc(c.title)}</span>
        </div>`).join('')}
    </div>
    <div class="panel article" id="articlePane"></div>
  </div>`;
  renderArticlePane();
  root.querySelectorAll('[data-ch]').forEach(el => el.onclick = async e => {
    if (e.target.dataset.check !== undefined) return;
    await loadChapter(Number(el.dataset.ch));
    renderReader(root);
  });
  root.querySelectorAll('[data-check]').forEach(el => el.onchange = async e => {
    e.stopPropagation();
    await toggleRead(Number(el.dataset.check), el.checked);
  });
}
function renderArticlePane() {
  const pane = $('articlePane');
  if (!pane || !S.chapter) return;
  const ch = S.chapter;
  const b = currentBook();
  pane.innerHTML = `
    <h2>${esc(ch.title)}</h2>
    <div class="article-meta">
      ${ch.startPage ? `第 ${ch.startPage}${ch.endPage && ch.endPage !== ch.startPage ? '–' + ch.endPage : ''} 页　·　` : ''}
      ${fmtNum(ch.chars || ch.text.length)} 字　·　已识别 ${ch.points.length} 个知识点
    </div>
    <div class="article-body" id="articleBody">${esc(ch.text.replace(new RegExp('^' + ch.title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\n'), ''))}</div>
    <div class="article-actions">
      <button class="btn ${S.chapterRead ? '' : 'btn-primary'}" id="btnToggleRead">${S.chapterRead ? '✓ 已读本章（点击取消）' : '标记本章已读'}</button>
      <button class="btn" id="btnExtractRule">⚡ 提炼知识点卡片</button>
      <button class="btn" id="btnExtractAi">✦ AI 提炼卡片</button>
      <button class="btn" id="btnPrev" ${S.chapterIndex <= 0 ? 'disabled' : ''}>← 上一章</button>
      <button class="btn" id="btnNext" ${S.chapterIndex >= b.chapters.length - 1 ? 'disabled' : ''}>下一章 →</button>
    </div>
    <div class="points-box">
      <div class="section-title" style="margin-bottom:6px">本章知识点切分 <span class="small muted">（共 ${ch.points.length} 条）</span></div>
      ${ch.points.map(p => `<div class="point-row"><span class="tag gray">${esc(p.type)}</span><div class="point-text">${esc(p.text)}</div></div>`).join('') || '<div class="small muted">本章未识别出结构化知识点</div>'}
    </div>
    <div class="note-box">
      <div class="field"><label>本章随读笔记</label>
        <textarea id="chapterNote" rows="3" placeholder="记录疑问、联想或即时感悟…">${esc(S.chapterNote)}</textarea>
      </div>
      <button class="btn btn-sm" id="btnSaveNote">保存章节笔记</button>
    </div>
  `;
  $('btnToggleRead').onclick = () => toggleRead(S.chapterIndex, !S.chapterRead);
  $('btnExtractRule').onclick = () => extractCards('rule');
  $('btnExtractAi').onclick = () => extractCards('ai');
  $('btnPrev').onclick = () => switchChapter(S.chapterIndex - 1);
  $('btnNext').onclick = () => switchChapter(S.chapterIndex + 1);
  $('btnSaveNote').onclick = async () => {
    try {
      const d = await api(`/api/books/${b.id}/note`, { method: 'POST', body: { index: S.chapterIndex, text: $('chapterNote').value } });
      syncBook(d.book); S.chapterNote = $('chapterNote').value; renderChrome();
      toast('章节笔记已保存');
    } catch (e) { toast(e.message, true); }
  };
}
async function switchChapter(i) {
  await loadChapter(i);
  renderReader($('viewRoot'));
}
async function toggleRead(index, read) {
  try {
    const d = await api(`/api/books/${S.currentId}/read`, { method: 'POST', body: { index, read } });
    syncBook(d.book);
    if (index === S.chapterIndex) S.chapterRead = read;
    render();
    if (d.book.progress.finished && read) toast('恭喜读完全书！可前往「笔记与心得」生成总结');
  } catch (e) { toast(e.message, true); }
}
async function extractCards(mode) {
  const b = currentBook();
  try {
    toast(mode === 'ai' ? '正在调用 AI 提炼卡片…' : '正在提炼知识点卡片…');
    const d = await api(`/api/books/${b.id}/cards/extract`, { method: 'POST', body: { index: S.chapterIndex, mode } });
    syncBook(d.book);
    toast(`已生成 ${d.added} 张读书卡片`);
    renderChrome();
  } catch (e) { toast(e.message, true); }
}

// ---------------- 卡片 ----------------
function renderCards(root) {
  const b = currentBook();
  const all = b ? (b.cards || []) : S.books.flatMap(x => x.cards || []);
  const types = ['全部', '概念', '观点', '金句', '方法', '要点'];
  const list = all.filter(c => (S.cardFilter === '全部' || c.type === S.cardFilter) &&
    (!S.cardQuery || (c.front + c.back).toLowerCase().includes(S.cardQuery.toLowerCase())));
  $('topActions').innerHTML = `
    <button class="btn btn-sm" id="btnAddCard">＋ 新建卡片</button>
    <button class="btn btn-sm" id="btnReview">${S.reviewMode ? '退出复习' : '▶ 复习模式'}</button>
    <button class="btn btn-sm" id="btnExportCardsMd">导出 MD</button>
    <button class="btn btn-sm" id="btnExportAnki">导出 Anki</button>`;
  $('btnAddCard').onclick = () => cardModal(null);
  $('btnReview').onclick = () => { S.reviewMode = !S.reviewMode; S.reviewIdx = 0; S.reviewFlipped = false; render(); };
  $('btnExportCardsMd').onclick = () => { if (b) location.href = `/api/books/${b.id}/export/cards-md`; else toast('请先选择一本书', true); };
  $('btnExportAnki').onclick = () => { if (b) location.href = `/api/books/${b.id}/export/cards-tsv`; else toast('请先选择一本书', true); };

  if (S.reviewMode) {
    if (!list.length) { root.innerHTML = '<div class="empty">当前筛选下没有卡片可复习</div>'; return; }
    const idx = Math.min(S.reviewIdx, list.length - 1);
    const c = list[idx];
    root.innerHTML = `<div class="panel review-stage">
      <div class="small muted">复习 ${idx + 1} / ${list.length} · <span class="tag gray">${esc(c.type)}</span> · ${esc(c.source)}</div>
      <div class="q">${esc(c.front)}</div>
      ${S.reviewFlipped ? `<div class="a">${esc(c.back)}</div>` : '<div class="small muted">先回忆，再点击翻面</div>'}
      <div style="margin-top:24px;display:flex;gap:8px;justify-content:center;flex-wrap:wrap">
        <button class="btn btn-primary" id="btnFlip">${S.reviewFlipped ? '隐藏答案' : '显示答案'}</button>
        ${S.reviewFlipped ? `<button class="btn" id="btnMastered">✓ 已掌握</button><button class="btn" id="btnAgain">↻ 再复习</button>` : ''}
        <button class="btn" id="btnSkip">下一张 →</button>
      </div>
    </div>`;
    const next = () => { S.reviewFlipped = false; S.reviewIdx = (S.reviewIdx + 1) % list.length; render(); };
    $('btnFlip').onclick = () => { S.reviewFlipped = !S.reviewFlipped; render(); };
    $('btnSkip').onclick = next;
    $('btnMastered').onclick = async () => { await setMastery(c, 'mastered'); next(); };
    $('btnAgain').onclick = async () => { await setMastery(c, 'review'); next(); };
    return;
  }

  root.innerHTML = `
    <div class="toolbar">
      ${types.map(t => `<button class="filter-pill ${S.cardFilter === t ? 'active' : ''}" data-type="${t}">${t}</button>`).join('')}
      <input class="input" id="cardSearch" style="max-width:240px;margin-left:auto" placeholder="搜索卡片…" value="${esc(S.cardQuery)}">
    </div>
    ${list.length ? `<div class="grid grid-3">${list.map(c => `
      <div class="panel flashcard" data-id="${c.id}">
        <div><span class="tag gray">${esc(c.type)}</span> <span class="tag ${c.mastery === 'mastered' ? 'green' : c.mastery === 'review' ? 'gold' : 'gray'}">${{ new: '新卡', review: '复习中', mastered: '已掌握' }[c.mastery] || '新卡'}</span></div>
        <div class="fc-front">${esc(c.front)}</div>
        <div class="fc-back">${esc(c.back)}</div>
        <div class="fc-foot"><span>${esc(c.source || '')}</span>
          <span>
            <button class="btn btn-sm btn-ghost" data-edit="${c.id}">编辑</button>
            <button class="btn btn-sm btn-ghost" data-mastery="${c.id}">${c.mastery === 'mastered' ? '重置' : '掌握'}</button>
            <button class="btn btn-sm btn-ghost btn-danger" data-rm="${c.id}">删</button>
          </span>
        </div>
      </div>`).join('')}</div>` : '<div class="empty"><div class="big">▦</div>暂无卡片，可在阅读章节时点击「提炼知识点卡片」</div>'}
  `;
  root.querySelectorAll('[data-type]').forEach(el => el.onclick = () => { S.cardFilter = el.dataset.type; render(); });
  $('cardSearch').oninput = e => {
    S.cardQuery = e.target.value;
    const pos = e.target.selectionStart;
    render();
    const inp = $('cardSearch'); inp.focus(); inp.setSelectionRange(pos, pos);
  };
  root.querySelectorAll('[data-edit]').forEach(el => el.onclick = () => cardModal(all.find(c => c.id === el.dataset.edit)));
  root.querySelectorAll('[data-mastery]').forEach(el => el.onclick = () => setMastery(all.find(c => c.id === el.dataset.mastery), 'toggle'));
  root.querySelectorAll('[data-rm]').forEach(el => el.onclick = () => confirmModal('删除这张卡片？', '删除后无法恢复。', async () => {
    const card = all.find(c => c.id === el.dataset.rm);
    const owner = S.books.find(x => (x.cards || []).some(k => k.id === card.id));
    if (owner) {
      const d = await api(`/api/books/${owner.id}/cards/${card.id}`, { method: 'DELETE' });
      syncBook(d.book); renderChrome();
    }
    toast('已删除'); render();
  }));
}
async function setMastery(card, mode) {
  if (!card) return;
  const owner = S.books.find(x => (x.cards || []).some(k => k.id === card.id));
  if (!owner) return;
  const mastery = mode === 'toggle' ? (card.mastery === 'mastered' ? 'new' : 'mastered') : mode;
  const d = await api(`/api/books/${owner.id}/cards`, { method: 'POST', body: { card: { id: card.id, mastery } } });
  syncBook(d.book); render();
}
function cardModal(card) {
  const b = currentBook() || S.books[0];
  if (!b) return toast('请先导入一本书', true);
  modal(card ? '编辑卡片' : '新建卡片', `
    <div class="field"><label>卡片类型</label>
      <select class="input" id="fType">${['概念', '观点', '金句', '方法', '要点'].map(t => `<option ${card?.type === t ? 'selected' : ''}>${t}</option>`).join('')}</select>
    </div>
    <div class="field"><label>正面（提问 / 提示）</label><textarea id="fFront" rows="2">${esc(card?.front || '')}</textarea></div>
    <div class="field"><label>背面（答案 / 要点）</label><textarea id="fBack" rows="4">${esc(card?.back || '')}</textarea></div>
  `, async () => {
    const front = $('fFront').value.trim(), back = $('fBack').value.trim();
    if (!front || !back) throw new Error('正面与背面均不能为空');
    const payload = { card: { id: card?.id, type: $('fType').value, front, back, chapterTitle: card?.chapterTitle || '' } };
    const d = await api(`/api/books/${b.id}/cards`, { method: 'POST', body: payload });
    syncBook(d.book); S.currentId = b.id; renderChrome(); render();
    toast('卡片已保存');
  });
}

// ---------------- 进度看板 ----------------
function renderProgress(root) {
  const allLogs = {};
  let readChapters = 0, totalChapters = 0, readChars = 0, totalChars = 0, cards = 0, mastered = 0, finished = 0;
  for (const b of S.books) {
    readChapters += b.progress.readChapters; totalChapters += b.progress.totalChapters;
    readChars += b.progress.readChars; totalChars += b.progress.totalChars;
    cards += b.progress.cardCount; mastered += b.progress.masteredCards;
    if (b.progress.finished) finished++;
    for (const [d, v] of Object.entries(b.progressLog || {})) allLogs[d] = (allLogs[d] || 0) + v;
  }
  const days = [];
  for (let i = 13; i >= 0; i--) {
    const d = new Date(); d.setDate(d.getDate() - i);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    days.push({ key, label: key.slice(5), chars: allLogs[key] || 0 });
  }
  const maxBar = Math.max(1, ...days.map(d => d.chars));
  let streak = 0;
  for (let i = days.length - 1; i >= 0; i--) { if (days[i].chars > 0) streak++; else break; }
  const pct = totalChars ? Math.round(readChars / totalChars * 100) : 0;

  root.innerHTML = `
    <div class="grid grid-4" style="margin-bottom:20px">
      <div class="panel stat-card"><div class="stat-label">总体阅读进度</div><div class="stat-value">${pct}%</div><div class="stat-sub">${fmtNum(readChars)} / ${fmtNum(totalChars)} 字</div></div>
      <div class="panel stat-card"><div class="stat-label">章节完成</div><div class="stat-value">${readChapters}<span class="small muted"> / ${totalChapters}</span></div><div class="stat-sub">已读完 ${finished} 本</div></div>
      <div class="panel stat-card"><div class="stat-label">读书卡片</div><div class="stat-value">${cards}</div><div class="stat-sub">已掌握 ${mastered} 张（${cards ? Math.round(mastered / cards * 100) : 0}%）</div></div>
      <div class="panel stat-card"><div class="stat-label">连续阅读</div><div class="stat-value">${streak}<span class="small muted"> 天</span></div><div class="stat-sub">近 14 天记录</div></div>
    </div>
    <div class="grid grid-2">
      <div class="panel chart-wrap">
        <div class="section-title">近 14 天阅读量 <span class="small muted">（字）</span></div>
        <div class="bar-row">${days.map(d => `<div class="bar-col" title="${d.key}：${fmtNum(d.chars)} 字">
          <div class="bar" style="height:${Math.max(2, Math.round(d.chars / maxBar * 110))}px"></div>
          <div class="bar-label">${d.label}</div></div>`).join('')}</div>
      </div>
      <div class="panel panel-pad">
        <div class="section-title">各书进度</div>
        ${S.books.length ? S.books.map(b => `
          <div style="margin-bottom:14px">
            <div style="display:flex;justify-content:space-between;font-size:13px;margin-bottom:5px">
              <span style="font-weight:600">${esc(b.title)}</span>
              <span class="muted small">${b.progress.percent}% · ${b.progress.readChapters}/${b.progress.totalChapters} 章</span>
            </div>
            <div class="progress-track"><div class="progress-fill" style="width:${b.progress.percent}%"></div></div>
          </div>`).join('') : '<div class="small muted">暂无数据</div>'}
      </div>
    </div>
  `;
}

// ---------------- 笔记与心得 ----------------
function renderNotes(root) {
  const b = currentBook();
  if (!b) { root.innerHTML = '<div class="empty">请选择一本书</div>'; return; }
  $('topActions').innerHTML = `
    <button class="btn btn-sm" id="btnFinish">${b.progress.finished ? '✓ 已标记读完' : '标记全书读完'}</button>
    <button class="btn btn-sm" id="btnGenRule">生成读书笔记</button>
    <button class="btn btn-sm" id="btnGenAi">✦ AI 生成笔记心得</button>
    <button class="btn btn-sm" id="btnExportNotes">导出 MD</button>`;
  $('btnFinish').onclick = async () => {
    const d = await api(`/api/books/${b.id}/finish`, { method: 'POST', body: { finished: !b.progress.finished } });
    syncBook(d.book); render(); toast(d.book.progress.finished ? '已标记全书读完，可生成总结' : '已取消读完标记');
  };
  const gen = async mode => {
    try {
      toast(mode === 'ai' ? '正在调用 AI 生成笔记心得…' : '正在汇总读书笔记…');
      const d = await api(`/api/books/${b.id}/summary/generate`, { method: 'POST', body: { mode } });
      syncBook({ ...b, summary: d.summary });
      renderNotes(root); toast('读书笔记已生成');
    } catch (e) { toast(e.message, true); }
  };
  $('btnGenRule').onclick = () => gen('rule');
  $('btnGenAi').onclick = () => gen('ai');
  $('btnExportNotes').onclick = () => location.href = `/api/books/${b.id}/export/notes`;

  const noteEntries = Object.entries(b.chapterNotes || {}).sort((x, y) => Number(x[0]) - Number(y[0]));
  root.innerHTML = `
    <div class="grid grid-2">
      <div class="panel panel-pad">
        <div class="section-title">我的读书心得 · 《${esc(b.title)}》</div>
        <div class="small muted" style="margin-bottom:10px">记录这本书带来的认知变化、质疑与行动打算；生成总结时会纳入此部分。</div>
        <textarea id="insights" rows="14" placeholder="例如：&#10;1. 这本书最打动我的观点是…&#10;2. 它改变了我对…的理解&#10;3. 接下来 7 天我打算实践…">${esc(b.insights || '')}</textarea>
        <div style="margin-top:10px;display:flex;justify-content:flex-end"><button class="btn btn-primary btn-sm" id="btnSaveInsights">保存心得</button></div>
        <div class="section-title" style="margin-top:26px">章节随读笔记（${noteEntries.length}）</div>
        ${noteEntries.length ? noteEntries.map(([idx, text]) => `
          <div style="padding:10px 0;border-bottom:1px dashed var(--line)">
            <div style="font-weight:600;font-size:13px">${esc(b.chapters.find(c => c.index === Number(idx))?.title || '第 ' + (Number(idx) + 1) + ' 章')}</div>
            <div class="small" style="white-space:pre-wrap;color:var(--ink-2)">${esc(text)}</div>
          </div>`).join('') : '<div class="small muted">阅读章节时在页面底部保存随读笔记，会汇总到这里。</div>'}
      </div>
      <div class="panel panel-pad">
        <div class="section-title">读书笔记汇总 ${b.progress.finished ? '<span class="tag green">已读完</span>' : ''}</div>
        <div class="small muted" style="margin-bottom:12px">基于章节脉络、已提炼卡片与心得自动整理，可导出为 Markdown。</div>
        <div class="markdown-preview">${esc(b.summary || '点击右上角「生成读书笔记」或「AI 生成笔记心得」开始汇总。')}</div>
      </div>
    </div>
  `;
  $('btnSaveInsights').onclick = async () => {
    const d = await api(`/api/books/${b.id}/insights`, { method: 'POST', body: { text: $('insights').value } });
    syncBook(d.book); toast('心得已保存');
  };
}

// ---------------- 设置 ----------------
function renderSettings(root) {
  root.innerHTML = `
    <div class="panel panel-pad" style="max-width:680px">
      <div class="section-title">AI 增强（可选）</div>
      <div class="alert">不配置也可完整使用：章节切分、知识点提取、规则卡片与笔记汇总均在本地离线完成。配置兼容 OpenAI 的接口后，可启用「AI 提炼卡片」「AI 生成笔记心得」。密钥仅保存在本机 data/settings.json。</div>
      <div class="field"><label>接口地址（Base URL）</label><input class="input" id="aiUrl" placeholder="https://api.openai.com/v1" value="${esc(S.settings.aiBaseUrl || '')}"></div>
      <div class="field"><label>API Key</label><input class="input" id="aiKey" type="password" placeholder="${S.settings.aiKey ? '已保存，留空则不修改' : 'sk-…'}" value=""></div>
      <div class="field"><label>模型名称</label><input class="input" id="aiModel" placeholder="gpt-4o-mini / deepseek-chat" value="${esc(S.settings.aiModel || '')}"></div>
      <button class="btn btn-primary" id="btnSaveSettings">保存设置</button>
    </div>
    <div class="panel panel-pad" style="max-width:680px;margin-top:18px">
      <div class="section-title">本地数据</div>
      <div class="small muted">书籍源文件：readcraft/uploads/　·　章节与卡片数据：readcraft/data/books/　·　设置：readcraft/data/settings.json。所有数据均在本机，不会上传至第三方（AI 增强功能除外，仅将所选章节/卡片文本发送至你配置的接口）。</div>
    </div>
  `;
  $('btnSaveSettings').onclick = async () => {
    const body = { aiBaseUrl: $('aiUrl').value, aiModel: $('aiModel').value };
    if ($('aiKey').value.trim()) body.aiKey = $('aiKey').value;
    else body.aiKey = S.settings.aiKey || '';
    S.settings = await api('/api/settings', { method: 'POST', body });
    toast('设置已保存'); render();
  };
}

// ---------------- 通用弹窗 ----------------
function modal(title, bodyHtml, onConfirm) {
  $('modalRoot').innerHTML = `<div class="modal-mask" id="mask"><div class="modal">
    <h3>${esc(title)}</h3><div id="modalBody">${bodyHtml}</div>
    <div class="modal-foot"><button class="btn" id="mCancel">取消</button><button class="btn btn-primary" id="mOk">确定</button></div>
  </div></div>`;
  const close = () => { $('modalRoot').innerHTML = ''; };
  $('mCancel').onclick = close;
  $('mask').onclick = e => { if (e.target.id === 'mask') close(); };
  $('mOk').onclick = async () => {
    try { await onConfirm(); close(); } catch (e) { toast(e.message, true); }
  };
}
function confirmModal(title, text, onConfirm) {
  modal(title, `<div class="small muted">${esc(text)}</div>`, onConfirm);
}

// ---------------- 启动 ----------------
async function loadBooks() {
  const d = await api('/api/books');
  S.books = d.books;
  if (S.currentId && !S.books.some(b => b.id === S.currentId)) S.currentId = null;
}
async function init() {
  document.querySelectorAll('.nav-item').forEach(b => b.onclick = () => {
    S.view = b.dataset.view; S.reviewMode = false; render();
  });
  $('importBtn').onclick = () => $('fileInput').click();
  $('fileInput').onchange = e => {
    const f = e.target.files[0];
    if (f) importFile(f);
    e.target.value = '';
  };
  try {
    await Promise.all([loadBooks(), api('/api/settings').then(s => S.settings = s)]);
    render();
  } catch (e) { toast('初始化失败：' + e.message, true); }
}
init();
