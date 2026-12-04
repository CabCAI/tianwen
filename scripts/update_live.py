#!/usr/bin/env python3
"""田问 GitHub Pages 数据更新器。

只使用 Python 标准库，抓取：
  - 中央气象台气象灾害预警（列表 + 详情）
  - 农业农村部动态（列表 + 文章正文）
并把结果合并进 data/live.json。

设计原则与本地版一致：只抓原文，失败就保留旧缓存，不编造。
"""

from __future__ import annotations

import hashlib
import html as html_lib
import json
import os
import re
import ssl
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
LIVE_PATH = ROOT / "data" / "live.json"
CST = timezone(timedelta(hours=8))
UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36"
)
ALERT_TYPES = "寒潮|霜冻|暴雪|道路结冰|大风|干旱|高温|冰雹|雷电|大雾|霾|沙尘|台风|暴雨|洪涝|强对流|低温"


def now_iso() -> str:
    return datetime.now(CST).replace(microsecond=0).isoformat()


def fetch(url: str, timeout: int = 30) -> str:
    request = urllib.request.Request(
        url,
        headers={
            "User-Agent": UA,
            "Accept": "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8",
            "Accept-Language": "zh-CN,zh;q=0.9",
        },
    )
    context = ssl.create_default_context()
    with urllib.request.urlopen(request, timeout=timeout, context=context) as response:
        raw = response.read()
        content_type = response.headers.get("Content-Type", "")
        charset = ""
        match = re.search(r"charset=([\w-]+)", content_type, re.I)
        if match:
            charset = match.group(1)
        if not charset:
            head = raw[:4096].decode("ascii", errors="ignore")
            match = re.search(r'<meta[^>]+charset=["\']?([\w-]+)', head, re.I)
            if match:
                charset = match.group(1)
        encoding = "utf-8"
        if charset.lower() in ("gb2312", "gbk", "gb18030"):
            encoding = "gb18030"
        elif charset:
            encoding = charset
        return raw.decode(encoding, errors="replace")


def fetch_json(url: str):
    return json.loads(fetch(url))


def clean_html(fragment: str) -> str:
    if not fragment:
        return ""
    text = re.sub(r"(?is)<style[^>]*>.*?</style>", "", fragment)
    text = re.sub(r"(?is)<script[^>]*>.*?</script>", "", text)
    text = re.sub(r"(?is)<!--.*?-->", "", text)
    text = re.sub(r"(?i)<br\s*/?>", "\n", text)
    text = re.sub(r"(?i)</(p|div|h[1-6]|li|tr|section|article|blockquote)>", "\n", text)
    text = re.sub(r"<[^>]+>", "", text)
    return html_lib.unescape(text).replace("\r\n", "\n").replace("\r", "\n")


def split_lines(text: str, title: str = "") -> list[str]:
    lines: list[str] = []
    seen: set[str] = set()
    for raw in text.split("\n"):
        line = re.sub(r"[ \t\u3000]+", " ", raw).strip()
        line = re.sub(r"^[\-—–·•]+\s*", "", line)
        if len(line) < 3:
            continue
        if title and line == title:
            continue
        if re.match(r"^(时间|来源|发布日期|发布时间|日期|作者|字号|打印|分享|扫一扫|上一篇|下一篇|责任编辑|访问统计|主办|承办|地址|电话|网站标识码|备案号)[：:]", line):
            continue
        if re.match(r"^【?字体[：:]", line):
            continue
        if re.match(r"^(返回顶部|关闭窗口|打印此页)", line):
            continue
        if re.search(r"(function\s*\(|var\s+\w+\s*=|window\.|\.css|\.js\b)", line):
            continue
        if line in seen:
            continue
        seen.add(line)
        lines.append(line)
    return lines


def is_heading(line: str) -> bool:
    if len(line) > 42:
        return False
    if re.match(r"^\d+[．.]", line) and line.endswith("。"):
        return False
    return bool(
        re.match(r"^[一二三四五六七八九十]+、", line)
        or re.match(r"^（[一二三四五六七八九十]+）", line)
        or re.match(r"^\d+[．.]\s*\S", line)
    )


def to_paragraphs(text: str, title: str = "") -> list[dict]:
    lines = split_lines(text, title)
    paragraphs: list[dict] = []
    index = 0
    while index < len(lines):
        line = lines[index]
        if is_heading(line) and index + 1 < len(lines) and not is_heading(lines[index + 1]):
            paragraphs.append({"heading": line, "text": lines[index + 1]})
            index += 2
        else:
            paragraphs.append({"heading": "", "text": line})
            index += 1
    return [item for item in paragraphs if len(item["text"]) >= 4]


def crops_from_text(text: str) -> list[str]:
    mapping = [
        ("小麦", "小麦"), ("油菜", "油菜"), ("水稻", "水稻"), ("玉米", "玉米"),
        ("大豆", "大豆"), ("蔬菜", "蔬菜"), ("果树", "果树"), ("苹果", "果树"),
        ("茶叶", "茶叶"), ("棉花", "棉花"), ("马铃薯", "马铃薯"), ("畜禽", "畜禽"),
        ("畜牧", "畜禽"), ("渔业", "渔业"), ("水产", "渔业"),
    ]
    result: list[str] = []
    for key, label in mapping:
        if key in text and label not in result:
            result.append(label)
    return result


def tags_from_text(text: str) -> list[str]:
    mapping = [
        ("冬前田管", "冬前田管"), ("防灾减灾", "防灾减灾"), ("寒潮", "寒潮"),
        ("冻害", "冻害"), ("倒春寒", "倒春寒"), ("干旱", "干旱"),
        ("洪涝", "洪涝"), ("台风", "台风"), ("病虫害", "病虫害"),
        ("冬灌", "冬灌"), ("镇压", "镇压"), ("清园", "清园"),
        ("保温", "保温"), ("饲草料", "饲草料"), ("单产提升", "单产提升"),
    ]
    result: list[str] = []
    for key, label in mapping:
        if key in text and label not in result:
            result.append(label)
    return result[:6]


def stable_id(prefix: str, text: str) -> str:
    digest = hashlib.sha1(text.encode("utf-8")).hexdigest()[:12]
    return f"{prefix}-{digest}"


def iso_from_minute(value: str) -> str:
    value = value.strip()
    for fmt in ("%Y/%m/%d %H:%M", "%Y-%m-%d %H:%M", "%Y/%m/%d %H:%M:%S", "%Y-%m-%d %H:%M:%S"):
        try:
            return datetime.strptime(value, fmt).replace(tzinfo=CST).isoformat()
        except ValueError:
            pass
    return value


def iso_from_date(value: str) -> str:
    value = value.strip()
    match = re.search(r"(20\d{2})[-/.年](\d{1,2})[-/.月](\d{1,2})", value)
    if match:
        year, month, day = map(int, match.groups())
        return datetime(year, month, day, tzinfo=CST).isoformat()
    return value


def nmc_alerts() -> list[dict]:
    items: list[dict] = []
    for page in (1, 2):
        api = f"https://www.nmc.cn/rest/findAlarm?pageNo={page}&pageSize=20&_={int(time.time() * 1000)}"
        payload = fetch_json(api)
        if payload.get("code") != 0:
            continue
        for item in payload.get("data", {}).get("page", {}).get("list", []) or []:
            title = str(item.get("title", ""))
            if "解除" in title:
                continue
            if not re.search(ALERT_TYPES, title):
                continue
            items.append(item)

    alerts: list[dict] = []
    seen_titles: set[str] = set()
    for item in items:
        if len(alerts) >= 8:
            break
        title = str(item.get("title", ""))
        if title in seen_titles:
            continue
        seen_titles.add(title)
        match = re.match(r"^(.+?气象台)(?:发布|变更)(.+?)(红色|橙色|黄色|蓝色)预警信号", title)
        if not match:
            continue
        org, alert_type, level = match.groups()
        region = org.removesuffix("气象台")
        url = "https://www.nmc.cn" + str(item.get("url", ""))
        try:
            page = fetch(url, timeout=25)
        except Exception as error:  # noqa: BLE001
            print(f"[warn] 预警详情失败 {title}: {error}")
            continue
        parts = [clean_html(text_match.group(1)).strip() for text_match in re.finditer(
            r"<div id=alarmtext[^>]*>(.*?)</div>", page, re.S
        )]
        parts = [part for part in parts if len(part) > 3]
        if not parts:
            continue
        text = parts[0]
        defense = "\n".join(parts[1:]) if len(parts) > 1 else ""
        if not defense and "防御指南" in text:
            bits = re.split(r"防御指南[：:]?", text, maxsplit=1)
            text = bits[0].strip()
            if len(bits) > 1:
                defense = bits[1].strip()
        defense = re.sub(r"^\s*防御指南[：:]?\s*", "", defense).strip()
        alerts.append({
            "id": str(item.get("alertid", "")),
            "title": title,
            "level": level,
            "type": alert_type,
            "region": region,
            "org": org,
            "issuedAt": iso_from_minute(str(item.get("issuetime", ""))),
            "url": url,
            "sourceName": "中央气象台",
            "text": text,
            "defense": defense,
        })
    return alerts


def moa_docs() -> list[dict]:
    list_url = "https://www.moa.gov.cn/xw/zwdt/"
    page = fetch(list_url)
    pattern = re.compile(
        r"<li class=\"ztlb\">\s*<a href=\"([^\"]+)\"[^>]*title='([^']*)'[^>]*>[\s\S]*?<span>\s*([^<]+)</span>"
    )
    candidates: list[dict] = []
    seen: set[str] = set()
    for match in pattern.finditer(page):
        href, title, date = match.group(1), html_lib.unescape(match.group(2)).strip(), match.group(3).strip()
        if not href or not title:
            continue
        if re.search(r"会见|出席|论坛|座谈|人才|党建|竞赛|交易会|活动|宪法|中德|研讨|开幕|闭幕|执法|休渔|质量安全|品牌|党组|培训班|安全生产", title):
            continue
        if not re.search(r"小麦|油菜|水稻|玉米|大豆|蔬菜|果树|茶叶|棉花|马铃薯|畜禽|畜牧|渔业|水产|病虫害|田管|防灾|减灾|寒潮|冻害|春耕|秋播|冬种|播种|收获|农机|技术|生产|单产", title):
            continue
        url = urllib.parse.urljoin(list_url, href)
        if url in seen:
            continue
        seen.add(url)
        candidates.append({"url": url, "title": title, "date": date})

    docs: list[dict] = []
    for candidate in candidates[:7]:
        try:
            detail = fetch(candidate["url"])
        except Exception as error:  # noqa: BLE001
            print(f"[warn] 部委文章失败 {candidate['title']}: {error}")
            continue
        title = candidate["title"]
        title_match = re.search(r'<h1 class="bjjMTitle">([\s\S]*?)</h1>', detail)
        if title_match:
            title = html_lib.unescape(re.sub(r"<[^>]+>", "", title_match.group(1))).strip()
        date_match = re.search(r"日期：<span class=\"dc_3\">\s*([^<]+)", detail)
        published = date_match.group(1).strip() if date_match else candidate["date"]
        agency_match = re.search(r"来源：<span class=\"dc_3\">\s*([^<]+)", detail)
        agency = agency_match.group(1).strip() if agency_match else "农业农村部"
        body_match = re.search(r'<div class="arc_body[^"]*">([\s\S]*?)<div class="fujian_download', detail)
        if not body_match:
            body_match = re.search(r'<div class="arc_body[^"]*">([\s\S]*?)</div>\s*</div>\s*<div class="bjjMCenterBBorder"', detail)
        if not body_match:
            continue
        paragraphs = to_paragraphs(clean_html(body_match.group(1)), title)
        if not paragraphs:
            continue
        plain = "\n".join(item["text"] for item in paragraphs)
        if len(plain) < 80:
            continue
        combined = title + "\n" + plain
        docs.append({
            "id": stable_id("live-moa", candidate["url"]),
            "title": title,
            "sourceId": "moa",
            "sourceName": "农业农村部",
            "agency": agency,
            "sourceType": "official",
            "url": candidate["url"],
            "publishedAt": iso_from_date(published),
            "fetchedAt": now_iso(),
            "region": "全国",
            "crops": crops_from_text(combined),
            "tags": tags_from_text(combined),
            "summary": plain[:180],
            "homepage": True,
            "verified": True,
            "origin": "live",
            "paragraphs": paragraphs,
        })
    return docs


def load_json(path: Path, fallback: dict) -> dict:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return fallback


def main() -> int:
    existing = load_json(LIVE_PATH, {"updatedAt": None, "alerts": [], "documents": [], "status": []})
    statuses: list[dict] = []
    alerts = None
    docs = None

    started = time.time()
    try:
        alerts = nmc_alerts()
        statuses.append({"name": "中央气象台预警", "ok": True, "count": len(alerts), "ms": int((time.time() - started) * 1000), "error": ""})
        print(f"[ok] 中央气象台：{len(alerts)} 条预警")
    except Exception as error:  # noqa: BLE001
        statuses.append({"name": "中央气象台预警", "ok": False, "count": 0, "ms": int((time.time() - started) * 1000), "error": str(error)})
        print(f"[warn] 中央气象台失败：{error}")

    started = time.time()
    try:
        docs = moa_docs()
        statuses.append({"name": "农业农村部动态", "ok": True, "count": len(docs), "ms": int((time.time() - started) * 1000), "error": ""})
        print(f"[ok] 农业农村部：{len(docs)} 篇原文")
    except Exception as error:  # noqa: BLE001
        statuses.append({"name": "农业农村部动态", "ok": False, "count": 0, "ms": int((time.time() - started) * 1000), "error": str(error)})
        print(f"[warn] 农业农村部失败：{error}")

    if alerts is None and docs is None:
        summary = "两个官方源均抓取失败，保留上次 live.json，不更新快照。"
        print(summary)
        write_summary(summary, statuses)
        return 0

    if alerts is None:
        alerts = existing.get("alerts", [])
    if docs is None:
        docs = existing.get("documents", [])
    else:
        merged: list[dict] = []
        seen_urls: set[str] = set()
        for doc in list(docs) + list(existing.get("documents", [])):
            url = str(doc.get("url", ""))
            if not url or url in seen_urls:
                continue
            seen_urls.add(url)
            merged.append(doc)
            if len(merged) >= 40:
                break
        docs = merged

    live = {
        "updatedAt": now_iso(),
        "alerts": alerts,
        "documents": docs,
        "status": statuses,
    }
    temp = LIVE_PATH.with_suffix(".json.tmp")
    temp.write_text(json.dumps(live, ensure_ascii=False, indent=2), encoding="utf-8")
    temp.replace(LIVE_PATH)
    summary = f"更新完成：{len(alerts)} 条预警，{len(docs)} 篇部委文章。"
    print(summary)
    write_summary(summary, statuses)
    return 0


def write_summary(summary: str, statuses: list[dict]) -> None:
    target = os.environ.get("GITHUB_STEP_SUMMARY")
    if not target:
        return
    lines = ["## 田问官方数据更新", "", summary, "", "| 来源 | 状态 | 条数 | 耗时 |", "|---|---|---:|---:|"]
    for item in statuses:
        mark = "✅" if item.get("ok") else "❌"
        lines.append(f"| {item.get('name')} | {mark} | {item.get('count', 0)} | {item.get('ms', 0)} ms |")
        if item.get("error"):
            lines.append(f"|  | {item['error']} |  |  |")
    try:
        with open(target, "a", encoding="utf-8") as handle:
            handle.write("\n".join(lines) + "\n")
    except OSError:
        pass


if __name__ == "__main__":
    sys.exit(main())
