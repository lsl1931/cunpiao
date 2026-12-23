#!/usr/bin/env python3
"""Normalize the owner's new 93-line 存票清单 into records for the new site.

Rules (chosen to keep every detail without guessing):
- The first numeric expression in a line is the main 存票数字; arithmetic is
  evaluated and checked against the written result after "=".
- A parenthesized word directly after it is its tag: 吉 / 折 / 原 / 限 / ...
- Additional numeric groups are kept as detail text with their label and final
  computed value, e.g. "星限 0 · 会员限 0".
- Rows that only contain 插/反、插队、品音/颜、品颜 have no main number (null)
  and that status is kept as their detail.
- Name suffixes such as （10礼）/（10级礼） stay part of the display name.
"""

from __future__ import annotations

import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "art-incoming" / "new-data-raw.txt"
OUTPUT = ROOT / "storage" / "new-records.json"

MAIN_EXPR = re.compile(r"^([+-]?\d+(?:[+-]\d+)*)(?:\s*=\s*(-?\d+))?(.*)$")
LABEL_ONLY = re.compile(r"^（([^（）]+)）$")
EXTRA_EXPR = re.compile(r"^([+-]?\d+(?:[+-]\d+)*)(?:\s*=\s*(-?\d+))?(.*)$")
QUEUE_EXPR = re.compile(r"^插队(\d+)-(\d+)=(\d+)次（([^（）]+)）$")


def evaluate(expression: str) -> int:
    if not re.fullmatch(r"[+-]?\d+(?:[+-]\d+)*", expression):
        raise ValueError(f"不支持的算式：{expression!r}")
    return sum(int(part) for part in re.findall(r"[+-]?\d+", expression))


def split_name_and_content(index: int, line: str) -> tuple[str, str]:
    match = re.match(r"^([^：:]+)[：:](.*)$", line)
    if match:
        return match.group(1).strip(), match.group(2).strip()
    # The source has one missing colon: pessimist（10级礼）26678-2093=24585
    match = re.match(r"^(.*?（[^）]+）)\s*([+-]?\d.*)$", line)
    if match:
        return match.group(1).strip(), match.group(2).strip()
    raise ValueError(f"第 {index} 行无法分出姓名和内容：{line!r}")


def normalize_line(index: int, line: str) -> dict:
    name, content = split_name_and_content(index, line)
    groups = [part.strip() for part in re.split(r"\s{2,}", content) if part.strip()]
    number: int | None = None
    tag = ""
    details: list[str] = []

    for group_index, group in enumerate(groups):
        expression_match = MAIN_EXPR.match(group)
        if expression_match and not (group_index > 0 and LABEL_ONLY.match(group)):
            raw_expression, written, suffix = expression_match.groups()
            value = evaluate(raw_expression)
            if written is not None and int(written) != value:
                raise ValueError(
                    f"第 {index} 行算式不一致：{raw_expression}={written}，实际为 {value}"
                )
            suffix = suffix.strip()
            if group_index == 0:
                number = value
                label_match = LABEL_ONLY.match(suffix)
                if label_match:
                    tag = label_match.group(1)
                    suffix = ""
                elif suffix.startswith("（"):
                    close = suffix.find("）")
                    if close > 1:
                        tag = suffix[1:close]
                        suffix = suffix[close + 1 :].strip()
                if suffix:
                    details.append(suffix)
            else:
                # Additional numeric item: keep its computed final value.
                label = ""
                label_match = LABEL_ONLY.match(suffix)
                if label_match:
                    label = label_match.group(1)
                elif suffix:
                    details.append(f"{suffix}：{value}")
                    continue
                if label:
                    details.append(f"{label} {value}")
                else:
                    details.append(f"附加票项 {value}")
            continue

        label_match = LABEL_ONLY.match(group)
        if label_match and group_index > 0 and number is not None and not tag and not details:
            tag = label_match.group(1)
            continue
        queue_match = QUEUE_EXPR.match(group)
        if queue_match:
            before, deducted, written, label = queue_match.groups()
            value = int(before) - int(deducted)
            if value != int(written):
                raise ValueError(f"第 {index} 行插队次数算式不一致：{group}")
            details.append(f"插队 {value} 次（{label}）")
            continue
        details.append(group)

    return {
        "sourceLine": index,
        "name": name,
        "number": number,
        "tag": tag,
        "detail": " · ".join(details),
        "raw": line,
    }


def main() -> None:
    lines = [
        line.strip()
        for line in RAW.read_text(encoding="utf-8").splitlines()
        if line.strip()
    ]
    records = [normalize_line(index, line) for index, line in enumerate(lines, 1)]
    names = [record["name"].casefold() for record in records]
    if len(set(names)) != len(names):
        duplicates = sorted({name for name in names if names.count(name) > 1})
        raise ValueError(f"姓名重复：{duplicates}")
    for record in records:
        if len(record["name"]) > 40:
            raise ValueError(f"姓名过长：{record['name']}")
        if not record["name"] or not record["name"].strip():
            raise ValueError("出现空姓名")
    payload = {
        "source": RAW.name,
        "count": len(records),
        "rules": {
            "mainNumber": "每行第一个数字算式，计算成最终值；允许负数",
            "tag": "主数字后紧跟的括号标签，如 吉、折、原",
            "detail": "后续票项、状态次数及其他备注，保留最终值",
            "missingNumber": "只有插队/插反/品音等状态时主数字为空",
        },
        "records": records,
    }
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    OUTPUT.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"已解析 {len(records)} 条，输出 {OUTPUT}")
    for record in records:
        print(
            f"{record['sourceLine']:>2} | {record['name']} | "
            f"数字={record['number']!s:>7} | 标签={record['tag'] or '-':<2} | "
            f"备注={record['detail'] or '-'}"
        )


if __name__ == "__main__":
    main()
