#!/usr/bin/env python3
"""Extract the name/number pair from each meaningful row of 票.xlsx.

Only columns A and B are read. The source workbook is never modified.
This is a one-time migration helper; day-to-day changes happen in the admin UI.
Requires openpyxl (available in DSH's bundled Python).
"""

from __future__ import annotations

import argparse
import json
import sys
import unicodedata
from collections import defaultdict
from pathlib import Path

from openpyxl import load_workbook


def display_name(value):
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        if not isinstance(value, int) and not float(value).is_integer():
            return None
        value = str(int(value))
    if not isinstance(value, str):
        return None
    text = unicodedata.normalize("NFC", value)
    text = "".join(" " if ord(ch) < 32 or ord(ch) == 127 else ch for ch in text)
    return " ".join(text.split())


def parse_number(value):
    if value is None or value == "":
        return 0
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError(f"数字单元格格式不支持: {value!r}")
    if isinstance(value, float) and not value.is_integer():
        raise ValueError(f"数字不是整数: {value!r}")
    number = int(value)
    if number < 0:
        raise ValueError(f"数字不能为负数: {value!r}")
    return number


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", required=True, help="源 Excel 文件路径")
    parser.add_argument("--output", required=True, help="输出的 JSON 文件路径")
    parser.add_argument(
        "--keep-duplicate-rows",
        default="",
        help="同名组中要保留的 Excel 行号，逗号分隔（须明确指定）",
    )
    args = parser.parse_args()

    try:
        keep_rows = {int(part.strip()) for part in args.keep_duplicate_rows.split(",") if part.strip()}
    except ValueError:
        parser.error("--keep-duplicate-rows 必须是逗号分隔的行号")

    workbook = load_workbook(args.input, read_only=True, data_only=True)
    worksheet = workbook.active
    entries = []
    skipped_blank = 0

    for row_number, row in enumerate(worksheet.iter_rows(min_col=1, max_col=2, values_only=True), 1):
        raw_name, raw_number = row[0], row[1]
        if raw_name is None and raw_number is None:
            skipped_blank += 1
            continue
        if raw_name is None or (isinstance(raw_name, str) and not raw_name.strip()):
            raise ValueError(f"第 {row_number} 行有数字但没有姓名")
        name = display_name(raw_name)
        if not name:
            raise ValueError(f"第 {row_number} 行姓名格式不支持")
        if len(name) > 40:
            raise ValueError(f"第 {row_number} 行姓名超过 40 个字")
        try:
            number = parse_number(raw_number)
        except ValueError as error:
            raise ValueError(f"第 {row_number} 行：{error}") from error
        entries.append(
            {
                "sourceRow": row_number,
                "name": name,
                "nameKey": name.lower(),
                "number": number,
            }
        )

    groups = defaultdict(list)
    for entry in entries:
        groups[entry["nameKey"]].append(entry)
    duplicate_groups = [group for group in groups.values() if len(group) > 1]
    duplicate_rows = {entry["sourceRow"] for group in duplicate_groups for entry in group}
    irrelevant_kept_rows = keep_rows - duplicate_rows
    if irrelevant_kept_rows:
        raise ValueError(
            "--keep-duplicate-rows 包含不在同名组中的行: "
            + ", ".join(str(row) for row in sorted(irrelevant_kept_rows))
        )

    selected = []
    for group in groups.values():
        if len(group) == 1:
            selected.append(group[0])
            continue
        chosen = [entry for entry in group if entry["sourceRow"] in keep_rows]
        if len(chosen) != 1:
            rows = ", ".join(str(entry["sourceRow"]) for entry in group)
            raise ValueError(
                f"同名组（行 {rows}）必须在 --keep-duplicate-rows 中明确保留且只保留一行"
            )
        selected.append(chosen[0])

    selected.sort(key=lambda entry: entry["sourceRow"])
    records = [
        {"sourceRow": entry["sourceRow"], "name": entry["name"], "number": entry["number"]}
        for entry in selected
    ]
    payload = {
        "source": Path(args.input).name,
        "sheet": worksheet.title,
        "rules": {
            "columns": ["A: 姓名", "B: 存票数字"],
            "missingNumber": 0,
            "keepDuplicateRows": sorted(keep_rows),
        },
        "records": records,
    }
    output_path = Path(args.output)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(
        f"已读取 {len(entries)} 条姓名记录，跳过 {skipped_blank} 个空行；"
        f"{len(duplicate_groups)} 组同名已按指定行各保留 1 条，最终 {len(records)} 条。"
    )
    print(f"结果已写入: {output_path.resolve()}")


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print(f"提取失败: {error}", file=sys.stderr)
        sys.exit(1)
