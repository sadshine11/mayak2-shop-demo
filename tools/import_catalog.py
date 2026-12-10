# /// script
# requires-python = ">=3.10"
# dependencies = ["xlrd==2.0.2"]
# ///

import argparse
import json
import re
from pathlib import Path
from tempfile import NamedTemporaryFile

import xlrd


PROJECT = Path(__file__).resolve().parents[1]
GROUPS = {
    "001": "large",
    "002": "small",
    "003": "built-in",
    "004": "care",
    "005": "coffee",
    "006": "tv",
    "007": "climate",
    "008": "computers",
    "019": "accessories",
}


def label(value):
    return re.sub(r"^\d+\.?\s*", "", value.strip(" <>")).strip().capitalize()


def category_from_line(value):
    parts = [part for part in re.split(r"</>|[<>]*/", value) if part]
    if len(parts) < 2:
        raise ValueError(f"Не удалось разобрать категорию: {value}")
    root = re.match(r"\d+", parts[1].strip())
    if not root or root[0] not in GROUPS:
        raise ValueError(f"Неизвестная основная категория: {parts[1]}")
    subcategories = [label(part) for part in parts[2:]]
    return GROUPS[root[0]], subcategories


def parse_catalog(source=None, *, file_contents=None):
    workbook = xlrd.open_workbook(source, file_contents=file_contents)
    sheet = workbook.sheet_by_index(0)
    header = next(
        (index for index in range(sheet.nrows) if sheet.cell_value(index, 1) == "Код"),
        None,
    )
    expected = ["Код", "Наименование", "Наличие на складе", "Резерв", "Доступно", "Ожидание", "Цена Оптовая"]
    if header is None or [str(value).strip() for value in sheet.row_values(header)[1:8]] != expected:
        raise ValueError("Формат заголовков прайса изменился")
    as_of = xlrd.xldate_as_datetime(sheet.cell_value(2, 3), workbook.datemode)

    products = []
    codes = set()
    group, trail = None, []
    for row in range(header + 1, sheet.nrows):
        code, name, _, _, available, incoming, price = sheet.row_values(row)[1:8]
        if code and not name:
            group, trail = category_from_line(str(code))
            continue
        if not code:
            if name and str(name).strip().lower() != "итого:":
                raise ValueError(f"Строка {row + 1}: отсутствует код")
            continue

        sku = str(int(code)) if isinstance(code, float) and code.is_integer() else str(code).strip()
        if not group or not name or sku in codes:
            raise ValueError(f"Строка {row + 1}: неверные данные или повтор кода {sku}")
        if any(not isinstance(n, (int, float)) or n < 0 or int(n) != n for n in (available, incoming)):
            raise ValueError(f"Строка {row + 1}: неверный остаток")
        if not isinstance(price, (int, float)) or price <= 0:
            raise ValueError(f"Строка {row + 1}: отсутствует цена")

        # A model code may contain a slash, so only split spaced delimiters.
        title, *details = re.split(r"\s*\|\s*|\s+/\s+", str(name).strip())
        products.append({
            "id": sku,
            "category": group,
            "subcategory": trail,
            "title": re.sub(r"\s+", " ", title),
            "details": [detail.strip() for detail in details if detail.strip()],
            "available": int(available),
            "incoming": int(incoming),
            "priceKopecks": round(price * 100),
        })
        codes.add(sku)
    if not products:
        raise ValueError("В прайсе нет товарных строк")
    return {"asOf": as_of.date().isoformat(), "products": products}


def write_catalog(payload, output):
    output.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(mode="w", encoding="utf-8", dir=output.parent, delete=False) as temp:
        temporary = Path(temp.name)
        try:
            temp.write(json.dumps(payload, ensure_ascii=False, indent=2) + "\n")
        except BaseException:
            temp.close()
            temporary.unlink(missing_ok=True)
            raise
    try:
        temporary.replace(output)
    finally:
        temporary.unlink(missing_ok=True)


def main():
    parser = argparse.ArgumentParser(description="Преобразовать прайс «Маяк2» в каталог демоверсии")
    parser.add_argument("source", type=Path)
    parser.add_argument("--output", type=Path, default=PROJECT / "data" / "catalog.json")
    args = parser.parse_args()
    payload = parse_catalog(args.source)
    write_catalog(payload, args.output)
    print(f"{len(payload['products'])} products, snapshot {payload['asOf']}")


if __name__ == "__main__":
    main()
