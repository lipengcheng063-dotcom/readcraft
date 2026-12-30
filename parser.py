#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""ReadCraft 书籍解析与知识点切分引擎
支持 EPUB / MOBI / PDF，输出结构化章节与知识点 JSON。
用法: python parser.py <input_path> <output_json_path>
"""
import sys
import os
import re
import json
import html
import zipfile
import shutil
import tempfile
import xml.etree.ElementTree as ET
from html.parser import HTMLParser

BLOCK_TAGS = {"p", "div", "br", "li", "h1", "h2", "h3", "h4", "h5", "h6",
              "tr", "blockquote", "section", "article", "pre", "hr", "dt", "dd"}
SKIP_TAGS = {"script", "style", "svg", "head", "noscript"}


class TextExtractor(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.parts = []
        self.skip_depth = 0

    def handle_starttag(self, tag, attrs):
        t = tag.lower()
        if t in SKIP_TAGS:
            self.skip_depth += 1
        elif t in BLOCK_TAGS:
            self.parts.append("\n\u0001" if t in ("h1", "h2", "h3", "h4", "h5", "h6") else "\n")

    def handle_endtag(self, tag):
        t = tag.lower()
        if t in SKIP_TAGS:
            self.skip_depth = max(0, self.skip_depth - 1)
        elif t in BLOCK_TAGS:
            self.parts.append("\n\u0001" if t in ("h1", "h2", "h3", "h4", "h5", "h6") else "\n")

    def handle_data(self, data):
        if self.skip_depth == 0:
            self.parts.append(data)

    def text(self):
        raw = "".join(self.parts)
        raw = raw.replace("\u00a0", " ").replace("\u3000", " ")
        lines = []
        for line in raw.splitlines():
            hard = "\u0001" in line
            line = re.sub(r"[ \t\r\f\v\u0001]+", " ", line).strip()
            if line:
                lines.append((line, hard))
        # 合并被 HTML 标签切碎的同一段落行；标题行强制独立
        merged = []
        buf = ""
        hard_next = False
        for line, hard in lines:
            if not buf or hard_next or hard:
                if buf:
                    merged.append(buf)
                buf = line
                hard_next = hard
            elif (len(buf) < 90 and not buf.endswith(("。", "！", "？", ".", ":", "："))
                  and not re.match(r"^(第[一二三四五六七八九十百零\d]+[章节回篇部卷]|Chapter\s+\d+|[一二三四五六七八九十]+、|\d+(\.\d+)*\s)", line)):
                buf += line
            else:
                merged.append(buf)
                buf = line
        if buf:
            merged.append(buf)
        return "\n".join(merged)


def html_to_text(source):
    p = TextExtractor()
    try:
        p.feed(source)
        p.close()
    except Exception:
        pass
    return p.text()


def clean_meta(value):
    if not value:
        return ""
    return re.sub(r"\s+", " ", str(value)).strip()


def natural_key(s):
    return [int(t) if t.isdigit() else t.lower() for t in re.split(r"(\d+)", s)]


def norm_href(href):
    if not href:
        return ""
    href = href.split("#")[0].split("?")[0]
    return html.unescape(href).strip().lstrip("/")


# ---------------- EPUB ----------------

def parse_epub(path):
    warnings = []
    chapters = []
    title, author, language = "", "", ""
    with zipfile.ZipFile(path, "r") as z:
        names = z.namelist()
        container = "META-INF/container.xml"
        opf_path = ""
        if container in names:
            try:
                root = ET.fromstring(z.read(container))
                for el in root.iter():
                    if el.tag.endswith("rootfile"):
                        opf_path = el.attrib.get("full-path", "")
                        break
            except Exception as e:
                warnings.append("container.xml 解析失败: %s" % e)
        if not opf_path:
            opfs = [n for n in names if n.lower().endswith(".opf")]
            if opfs:
                opf_path = opfs[0]
        if not opf_path:
            raise ValueError("EPUB 缺少 OPF 书目文件")

        base = os.path.dirname(opf_path)
        opf = ET.fromstring(z.read(opf_path))
        ns = {"dc": "http://purl.org/dc/elements/1.1/",
              "opf": "http://www.idpf.org/2007/opf"}
        for tag, target in (("title", "title"), ("creator", "author"), ("language", "language")):
            el = opf.find(".//dc:" + tag, ns)
            if el is not None and el.text:
                if tag == "title":
                    title = clean_meta(el.text)
                elif not author:
                    author = clean_meta(el.text)
                elif not language:
                    language = clean_meta(el.text)

        manifest = {}
        nav_hrefs = []
        ncx_href = ""
        for item in opf.findall(".//opf:manifest/opf:item", ns):
            iid = item.attrib.get("id", "")
            href = norm_href(item.attrib.get("href", ""))
            media = item.attrib.get("media-type", "")
            props = item.attrib.get("properties", "")
            full = (base + "/" + href) if base else href
            manifest[iid] = {"href": full, "media": media, "id": iid, "props": props}
            if props.split() and "nav" in props.split():
                nav_hrefs.append(full)
            if media == "application/x-dtbncx+xml" or href.lower().endswith(".ncx"):
                ncx_href = full

        toc_map = {}
        for nav in nav_hrefs:
            if nav in names:
                try:
                    nav_doc = html_to_text(z.read(nav).decode("utf-8", "replace"))
                    _ = nav_doc
                    raw = z.read(nav).decode("utf-8", "replace")
                    for m in re.finditer(r"<a\b[^>]*href=[\"']([^\"']+)[\"'][^>]*>(.*?)</a>", raw, re.S | re.I):
                        label = clean_meta(html_to_text(m.group(2)))
                        if label:
                            toc_map[norm_href(os.path.join(base, m.group(1)))] = label
                except Exception:
                    pass
        if not toc_map and ncx_href and ncx_href in names:
            try:
                ncx = ET.fromstring(z.read(ncx_href))
                for np in ncx.iter():
                    if np.tag.endswith("navPoint"):
                        label_el = np.find(".//{http://www.daisy.org/z3986/2005/ncx/}text")
                        src_el = np.find(".//{http://www.daisy.org/z3986/2005/ncx/}content")
                        if label_el is not None and src_el is not None:
                            label = clean_meta(label_el.text)
                            src = norm_href(os.path.join(base, src_el.attrib.get("src", "")))
                            if label and src:
                                toc_map[src] = label
            except Exception as e:
                warnings.append("NCX 目录解析失败: %s" % e)

        spine = opf.find(".//opf:spine", ns)
        itemrefs = spine.findall("opf:itemref", ns) if spine is not None else []
        if not itemrefs:
            itemrefs = [ET.Element("itemref", {"idref": k}) for k in manifest]

        for idx, ref in enumerate(itemrefs):
            iid = ref.attrib.get("idref", "")
            entry = manifest.get(iid)
            if not entry:
                continue
            full = entry["href"]
            if full not in names:
                matches = [n for n in names if n.endswith("/" + full) or n == full]
                if not matches:
                    continue
                full = matches[0]
            if not re.search(r"\.(x?html?|xml)$", full, re.I):
                continue
            try:
                raw = z.read(full).decode("utf-8", "replace")
            except Exception:
                continue
            text = html_to_text(raw)
            if len(text) < 30:
                continue
            ch_title = toc_map.get(full, "")
            if not ch_title:
                first = text.splitlines()[0]
                ch_title = first[:60] if len(first) <= 60 else "第 %d 章" % (len(chapters) + 1)
            chapters.append({
                "title": clean_meta(ch_title),
                "text": text,
                "source": full,
            })
    if not title:
        title = os.path.splitext(os.path.basename(path))[0]
    return title, author, language, chapters, warnings


# ---------------- MOBI ----------------

def split_html_chapters(raw):
    """按标题标签把单文件 HTML 切成章节"""
    parts = re.split(r"(?=<h[1-3]\b[^>]*>)", raw, flags=re.I)
    out = []
    pending = ""
    for part in parts:
        if not part.strip():
            continue
        head_m = re.match(r"<h([1-3])\b[^>]*>(.*?)</h\1>", part, re.I | re.S)
        if head_m and pending.strip():
            out.append(("pending", pending))
            pending = part
        else:
            pending += part
    if pending.strip():
        out.append(("pending", pending))
    chapters = []
    for _, block in out:
        head_m = re.match(r"<h([1-3])\b[^>]*>(.*?)</h\1>", block, re.I | re.S)
        title = clean_meta(html_to_text(head_m.group(2))) if head_m else ""
        text = html_to_text(block)
        if len(text) < 40:
            continue
        if not title:
            title = text.splitlines()[0][:60]
        chapters.append({"title": title, "text": text})
    return chapters


def parse_mobi(path):
    warnings = []
    import mobi
    tempdir, filepath = mobi.extract(path)
    try:
        title, author, language = "", "", ""
        chapters = []
        if os.path.isdir(filepath):
            htmls = [os.path.join(filepath, f) for f in os.listdir(filepath)
                     if f.lower().endswith((".html", ".htm", ".xhtml"))]
            htmls.sort(key=lambda x: natural_key(os.path.basename(x)))
            for h in htmls:
                try:
                    raw = open(h, "r", encoding="utf-8", errors="replace").read()
                except Exception:
                    continue
                text = html_to_text(raw)
                if len(text) < 40:
                    continue
                first = text.splitlines()[0]
                chapters.append({"title": first[:60], "text": text})
        elif filepath.lower().endswith(".epub"):
            title, author, language, chapters, extra = parse_epub(filepath)
            warnings.extend(extra)
        elif filepath.lower().endswith(".pdf"):
            title, author, language, chapters, extra = parse_pdf(filepath)
            warnings.extend(extra)
        else:
            raw = open(filepath, "r", encoding="utf-8", errors="replace").read()
            chapters = split_html_chapters(raw)
            if len(chapters) < 2:
                text = html_to_text(raw)
                paragraphs = text.split("\n")
                chunk, chunks = [], []
                for line in paragraphs:
                    chunk.append(line)
                    if sum(len(x) for x in chunk) > 3000:
                        chunks.append("\n".join(chunk))
                        chunk = []
                if chunk:
                    chunks.append("\n".join(chunk))
                chapters = [{"title": "第 %d 部分" % (i + 1), "text": c}
                            for i, c in enumerate(chunks) if len(c) > 40]
        if not title:
            title = os.path.splitext(os.path.basename(path))[0]
        return title, author, language, chapters, warnings
    finally:
        shutil.rmtree(tempdir, ignore_errors=True)


# ---------------- PDF ----------------

CHAPTER_PATTERNS = [
    re.compile(r"^(第[一二三四五六七八九十百零〇\d]+[章节回篇部卷])([\s：:、·.\-].*)?$"),
    re.compile(r"^(Chapter|CHAPTER|Part|PART|Section|SECTION)\s+([0-9IVXLC]+)\b.*$"),
    re.compile(r"^([一二三四五六七八九十]+、)\S+"),
    re.compile(r"^(\d{1,2}(\.\d{1,2})?)\s+[\u4e00-\u9fa5A-Za-z]{2,40}$"),
]


def is_heading_line(line):
    s = line.strip()
    if not (2 <= len(s) <= 60):
        return False
    if s.endswith(("。", "；", "，", ".", ";")):
        return False
    for pat in CHAPTER_PATTERNS:
        if pat.match(s):
            return True
    return False


def parse_pdf(path):
    try:
        import pymupdf as fitz
    except ImportError:
        import fitz
    warnings = []
    doc = fitz.open(path)
    try:
        meta = doc.metadata or {}
        title = clean_meta(meta.get("title")) or os.path.splitext(os.path.basename(path))[0]
        author = clean_meta(meta.get("author"))
        language = ""
        n_pages = doc.page_count
        pages = []
        for i in range(n_pages):
            try:
                t = doc[i].get_text("text")
            except Exception:
                t = ""
            pages.append(re.sub(r"[ \t]+", " ", t).strip())

        total_chars = sum(len(p) for p in pages)
        needs_ocr = n_pages > 2 and (total_chars / n_pages) < 40
        if needs_ocr:
            warnings.append("检测到扫描版 PDF（平均每页可提取文字少于 40 字），建议先使用 OCR 工具处理后再导入。")

        toc = []
        try:
            toc = doc.get_toc() or []
        except Exception:
            pass
        level1 = [e for e in toc if e[0] == 1 and 1 <= e[2] <= n_pages]
        level1.sort(key=lambda e: e[2])

        chapters = []
        if 1 < len(level1) <= 300:
            for i, entry in enumerate(level1):
                start = max(0, entry[2] - 1)
                end = min(n_pages, level1[i + 1][2] - 1) if i + 1 < len(level1) else n_pages
                if end <= start:
                    continue
                text = "\n".join(p for p in pages[start:end] if p)
                if len(text) < 20:
                    continue
                chapters.append({"title": clean_meta(entry[1]) or "第 %d 章" % (i + 1),
                                 "text": text, "startPage": start + 1, "endPage": end})
        else:
            # 依据正文标题行智能切章
            marks = []
            for pno, text in enumerate(pages):
                for line in text.splitlines():
                    if is_heading_line(line):
                        marks.append((pno, clean_meta(line)))
                        break
            if len(marks) >= 2:
                for i, (start, heading) in enumerate(marks):
                    end = marks[i + 1][0] if i + 1 < len(marks) else n_pages
                    if i == 0 and start > 2:
                        preface = "\n".join(p for p in pages[:start] if p)
                        if len(preface) > 120:
                            chapters.append({"title": "前言 / 序", "text": preface,
                                             "startPage": 1, "endPage": start})
                    text = "\n".join(p for p in pages[start:end] if p)
                    if len(text) < 20:
                        continue
                    chapters.append({"title": heading, "text": text,
                                     "startPage": start + 1, "endPage": end})
            else:
                chunk_size = 8 if n_pages <= 80 else 12
                for start in range(0, n_pages, chunk_size):
                    end = min(n_pages, start + chunk_size)
                    text = "\n".join(p for p in pages[start:end] if p)
                    if len(text) < 20:
                        continue
                    chapters.append({"title": "第 %d 部分（第 %d–%d 页）" % (len(chapters) + 1, start + 1, end),
                                     "text": text, "startPage": start + 1, "endPage": end})
        return title, author, language, chapters, warnings
    finally:
        doc.close()


# ---------------- 知识点切分 ----------------

PT_PATTERNS = [
    ("概念", re.compile(r"(是指|指的是|定义为|所谓|即指|概念|术语|含义是|称为)")),
    ("方法", re.compile(r"(步骤|方法|如何|首先|其次|最后|第一|第二|第三|建议|做法|清单|流程|策略)")),
    ("金句", re.compile(r"[“「『\"][^”」』\"]{8,120}[”」』\"]")),
    ("观点", re.compile(r"(认为|主张|核心|关键|本质|重要|结论|因此|所以|必须|应该|意味着|真正)")),
]


def split_sentences(text):
    parts = re.split(r"(?<=[。！？!?；;])\s*", text)
    return [p.strip() for p in parts if p.strip()]


def classify_point(text):
    for label, pat in PT_PATTERNS:
        if pat.search(text):
            return label
    return "要点"


def extract_points(text, max_points=12):
    lines = [l.strip() for l in text.splitlines() if l.strip()]
    candidates = []
    seen = set()
    for line in lines:
        if len(line) < 12:
            continue
        # 过长段落按句切分
        units = split_sentences(line) if len(line) > 180 else [line]
        for u in units:
            u = u.strip()
            if not (12 <= len(u) <= 240):
                continue
            if re.match(r"^(版权|ISBN|出版社|印刷|网址|http|www\.|\d+\s*$)", u, re.I):
                continue
            key = u[:40]
            if key in seen:
                continue
            seen.add(key)
            ptype = classify_point(u)
            score = 0
            if ptype == "概念":
                score += 3
            elif ptype == "方法":
                score += 3
            elif ptype == "金句":
                score += 2
            elif ptype == "观点":
                score += 2
            if 20 <= len(u) <= 120:
                score += 2
            if re.search(r"\d|%|％|「|“|——", u):
                score += 1
            candidates.append((score, ptype, u))
    candidates.sort(key=lambda x: -x[0])
    limit = max(3, min(max_points, len(text) // 350 + 2, 15))
    selected = candidates[:limit]
    # 尽量保持原文顺序
    order = {u: i for i, (_, _, u) in enumerate(candidates)}
    selected.sort(key=lambda x: order[x[2]])
    return [{"type": t, "text": u} for _, t, u in selected]


def build_output(path):
    ext = os.path.splitext(path)[1].lower()
    if ext == ".epub":
        title, author, language, chapters, warnings = parse_epub(path)
        fmt = "EPUB"
    elif ext == ".mobi":
        title, author, language, chapters, warnings = parse_mobi(path)
        fmt = "MOBI"
    elif ext == ".pdf":
        title, author, language, chapters, warnings = parse_pdf(path)
        fmt = "PDF"
    else:
        raise ValueError("不支持的文件格式: %s（仅支持 EPUB / MOBI / PDF）" % ext)

    result_chapters = []
    total_chars = 0
    for i, ch in enumerate(chapters):
        text = ch["text"].strip()
        lines = text.splitlines()
        if lines and (lines[0].strip() == ch["title"].strip() or
                      (len(lines[0]) <= 60 and ch["title"].strip() in lines[0])):
            text = "\n".join(lines[1:]).strip()
        if len(text) < 20:
            continue
        pts = extract_points(text)
        total_chars += len(text)
        item = {
            "id": "ch-%d" % i,
            "index": len(result_chapters),
            "title": ch["title"] or "第 %d 章" % (len(result_chapters) + 1),
            "text": text,
            "chars": len(text),
            "points": pts,
        }
        for k in ("startPage", "endPage"):
            if k in ch:
                item[k] = ch[k]
        result_chapters.append(item)

    if not result_chapters:
        raise ValueError("未能从文件中提取到有效正文，可能是加密文件、扫描版 PDF 或格式损坏。")
    return {
        "title": title,
        "author": author,
        "language": language,
        "format": fmt,
        "totalChars": total_chars,
        "needsOcr": any("OCR" in w for w in warnings),
        "warnings": warnings,
        "chapters": result_chapters,
    }


def main():
    if len(sys.argv) < 3:
        print(json.dumps({"error": "usage: parser.py <input> <output.json>"}, ensure_ascii=False))
        sys.exit(2)
    src, dst = sys.argv[1], sys.argv[2]
    try:
        result = build_output(src)
        with open(dst, "w", encoding="utf-8") as f:
            json.dump(result, f, ensure_ascii=False)
        print(json.dumps({
            "ok": True, "title": result["title"], "format": result["format"],
            "chapters": len(result["chapters"]), "chars": result["totalChars"],
            "warnings": result["warnings"],
        }, ensure_ascii=False))
    except Exception as e:
        print(json.dumps({"ok": False, "error": str(e)}, ensure_ascii=False))
        sys.exit(1)


if __name__ == "__main__":
    main()
