from contextlib import closing
from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation, ROUND_CEILING
from email.message import EmailMessage
from hashlib import sha256
from io import BytesIO
import json
import os
from pathlib import Path
import re
import smtplib
import sqlite3
from threading import Lock, Thread
from uuid import UUID, uuid4

from PIL import Image, ImageOps, UnidentifiedImageError
from xlrd.biffh import XLRDError

if __package__:
    from .import_catalog import parse_catalog, write_catalog
else:
    from import_catalog import parse_catalog, write_catalog


DELIVERY = {
    "cityRubles": 1200,
    "remoteRubles": 1500,
    "baseRubles": 850,
    "perKmRubles": 35,
    "roundTrip": True,
    "maxKm": 100,
}
PROMO_CODES = {
    "SKIDKA5": ("percent", 5),
    "PROMO1000": ("fixed", 100_000),
}
PAYMENT_DISCOUNT_PERCENT = 3
PAYMENT_LABELS = {"sbp": "СБП / QR (−3%)", "cash": "Наличные (−3%)", "card": "Картой на сайте"}
STATES = {"new": ("new", "confirmed", "cancelled"),
          "confirmed": ("confirmed", "completed", "cancelled"),
          "completed": ("completed",), "cancelled": ("cancelled",)}


def format_rubles(kopecks):
    rubles, kop = divmod(int(kopecks), 100)
    text = f"{rubles:,}".replace(",", " ")
    return f"{text},{kop:02d} ₽" if kop else f"{text} ₽"


def send_order_email(number, order, delivery_kopecks):
    host = os.environ.get("MAYAK_SMTP_HOST", "").strip()
    user = os.environ.get("MAYAK_SMTP_USER", "").strip()
    password = os.environ.get("MAYAK_SMTP_PASSWORD", "").strip()
    recipient = os.environ.get("MAYAK_ORDER_EMAIL", "t-expres@mail.ru").strip()
    if not (host and user and password and recipient):
        return
    port = int(os.environ.get("MAYAK_SMTP_PORT", "465"))
    lines = [
        f"Новый заказ № {number} — Techno Express",
        "",
        f"Покупатель: {order['name']}",
        f"Телефон: {order['phone']}",
        f"Получение: {'Доставка' if order['fulfillment'] == 'delivery' else 'Самовывоз'}",
    ]
    if order.get("address"):
        lines.append(f"Адрес / пункт: {order['address']}")
    payment_code = order.get("payment", "card")
    lines.append(f"Оплата: {PAYMENT_LABELS.get(payment_code, payment_code)}")
    if order.get("promoCode"):
        lines.append(f"Промокод: {order['promoCode']}")
    lines.append("")
    lines.append("Товары:")
    for item in order["items"]:
        lines.append(f"  - {item['title']} (SKU {item['id']}) × {item['quantity']} шт. — {format_rubles(item['unitPriceKopecks'])}")
    lines.append("")
    lines.append(f"Товары с учётом скидок: {format_rubles(order['subtotalKopecks'])}")
    if delivery_kopecks is not None:
        lines.append(f"Доставка: {format_rubles(delivery_kopecks)}")
        lines.append(f"Итого: {format_rubles(order['subtotalKopecks'] + delivery_kopecks)}")
    else:
        lines.append("Доставка: уточняется менеджером")

    msg = EmailMessage()
    msg["Subject"] = f"Новый заказ № {number} — Techno Express"
    msg["From"] = user
    msg["To"] = recipient
    msg.set_content("\n".join(lines))

    def _deliver():
        try:
            if port == 465:
                with smtplib.SMTP_SSL(host, port, timeout=15) as smtp:
                    smtp.login(user, password)
                    smtp.send_message(msg)
            else:
                with smtplib.SMTP(host, port, timeout=15) as smtp:
                    smtp.starttls()
                    smtp.login(user, password)
                    smtp.send_message(msg)
        except Exception as exc:
            print(f"[email] failed for order {number}: {exc}", flush=True)

    Thread(target=_deliver, daemon=True).start()


class ShopError(Exception):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


def delivery_price(value, zone="suburb"):
    if zone == "city":
        return {"zone": "city", "distanceKm": None, "priceKopecks": 100 * DELIVERY["cityRubles"]}
    if zone == "remote":
        return {"zone": "remote", "distanceKm": None, "priceKopecks": 100 * DELIVERY["remoteRubles"]}
    try:
        distance = Decimal(str(value).strip().replace(",", "."))
    except InvalidOperation as exc:
        raise ShopError("Введите расстояние в километрах.") from exc
    if not distance.is_finite() or not 0 <= distance <= DELIVERY["maxKm"]:
        raise ShopError(f'Расстояние должно быть от 0 до {DELIVERY["maxKm"]} км.')
    billable_one_way = int(distance.to_integral_value(rounding=ROUND_CEILING))
    multiplier = 2 if DELIVERY.get("roundTrip") else 1
    billable = billable_one_way * multiplier
    return {"zone": "suburb", "distanceKm": float(distance), "billableKm": billable,
            "priceKopecks": 100 * (DELIVERY["baseRubles"] + DELIVERY["perKmRubles"] * billable)}


def field(value, name, limit, *, required=True):
    if not isinstance(value, str) or len(value.strip()) > limit or (required and not value.strip()):
        raise ShopError(f"Проверьте поле «{name}».")
    return value.strip()


def integer(value, name, low, high):
    if type(value) is not int or not low <= value <= high:
        raise ShopError(f"Проверьте поле «{name}».")
    return value


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def json_dump(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def merge_price_list(current, incoming, disable_missing):
    products = {item["id"]: item for item in current["products"]}
    additions, changes = [], []
    for proposed in incoming["products"]:
        code = proposed["id"]
        existing = products.get(code)
        if existing is None:
            additions.append(proposed)
            products[code] = proposed
            continue
        updated = {**proposed, **{key: existing[key] for key in ("title", "details", "oldPriceKopecks") if key in existing}}
        if updated != existing:
            changes.append({"before": existing, "after": updated})
        products[code] = updated
    inbound = {item["id"] for item in incoming["products"]}
    missing = [item for code, item in products.items() if code not in inbound]
    if disable_missing:
        for item in missing:
            products[item["id"]] = {**item, "available": 0, "incoming": 0}
    report = {"additions": additions, "changes": changes, "missing": missing,
              "sourceCount": len(inbound), "asOf": incoming["asOf"]}
    return {"asOf": incoming["asOf"], "products": list(products.values())}, report


class Shop:
    def __init__(self, root, state_dir):
        self.root = Path(root)
        self.catalog_path = self.root / "data" / "catalog.json"
        self.photos_path = self.root / "data" / "photos.json"
        self.catalog_lock = Lock()
        state_dir = Path(state_dir).resolve()
        if state_dir == self.root.resolve() or self.root.resolve() in state_dir.parents:
            raise ValueError("Хранилище заказов должно находиться вне папки сайта.")
        state_dir.mkdir(parents=True, exist_ok=True)
        self.database = state_dir / "orders.sqlite3"
        with closing(self.connection()) as db, db:
            db.execute("""
                CREATE TABLE IF NOT EXISTS orders (
                    number TEXT PRIMARY KEY, request_key TEXT NOT NULL UNIQUE,
                    request_json TEXT NOT NULL, created TEXT NOT NULL, payload TEXT NOT NULL,
                    status TEXT NOT NULL, distance_km REAL, delivery_kopecks INTEGER
                )
            """)

    def connection(self):
        db = sqlite3.connect(self.database, timeout=10)
        db.row_factory = sqlite3.Row
        return db

    def catalog(self):
        raw = self.catalog_path.read_bytes()
        return json.loads(raw), sha256(raw).hexdigest()

    def snapshot(self):
        with self.catalog_lock:
            catalog, revision = self.catalog()
            products = catalog["products"]
            photos = read_json(self.photos_path)
        with closing(self.connection()) as db:
            orders = [self.order_record(row) for row in db.execute("SELECT * FROM orders ORDER BY created DESC")]
        return {"products": products, "asOf": catalog["asOf"], "revision": revision,
                "photos": photos, "orders": orders, "delivery": DELIVERY}

    def import_prices(self, raw, expected_revision=None, disable_missing=False):
        try:
            incoming = parse_catalog(file_contents=raw)
        except (ValueError, XLRDError, IndexError, OverflowError) as exc:
            raise ShopError(f"Не удалось прочитать прайс .xls. {exc}") from exc
        with self.catalog_lock:
            current, revision = self.catalog()
            if expected_revision is not None and expected_revision != revision:
                raise ShopError("Каталог изменился. Проверьте прайс ещё раз.", 409)
            updated, report = merge_price_list(current, incoming, disable_missing)
            if expected_revision is not None:
                write_catalog(updated, self.catalog_path)
        return {**report, "revision": revision}

    def update_product(self, code, data):
        title = field(data.get("title"), "Название", 240)
        details_raw = data.get("details")
        if not isinstance(details_raw, list) or len(details_raw) > 40:
            raise ShopError("Укажите до 40 строк характеристик.")
        details = [field(line, "Характеристика", 240) for line in details_raw]
        price = integer(data.get("priceKopecks"), "Цена", 1, 100_000_000)
        old_price_raw = data.get("oldPriceKopecks")
        old_price = integer(old_price_raw, "Старая цена", 1, 100_000_000) if old_price_raw is not None else None
        available = integer(data.get("available"), "Доступно", 0, 999_999)
        incoming = integer(data.get("incoming"), "Ожидается", 0, 999_999)
        with self.catalog_lock:
            catalog, revision = self.catalog()
            if data.get("revision") != revision:
                raise ShopError("Каталог изменился. Откройте карточку ещё раз.", 409)
            product = next((p for p in catalog["products"] if p["id"] == code), None)
            if product is None:
                raise ShopError("Товар не найден.", 404)
            product.update(title=title, details=details, priceKopecks=price, available=available, incoming=incoming)
            if old_price and old_price > price:
                product["oldPriceKopecks"] = old_price
            else:
                product.pop("oldPriceKopecks", None)
            write_catalog(catalog, self.catalog_path)

    def update_photo(self, code, raw):
        try:
            with Image.open(BytesIO(raw), formats=["JPEG", "PNG", "WEBP"]) as image:
                if image.width * image.height > 20_000_000 or min(image.size) < 50:
                    raise ShopError("Загрузите фото от 50 × 50 и до 20 миллионов пикселей.")
                rendered = ImageOps.exif_transpose(image).convert("RGBA")
                rendered.thumbnail((1000, 1000))
                output = BytesIO()
                rendered.save(output, format="WEBP", quality=88)
        except (UnidentifiedImageError, OSError, Image.DecompressionBombError) as exc:
            raise ShopError("Загрузите корректное фото JPEG, PNG или WebP.") from exc
        content = output.getvalue()
        code_hash = sha256(code.encode()).hexdigest()[:16]
        file = f"assets/products/upload-{code_hash}-{sha256(content).hexdigest()[:12]}.webp"
        with self.catalog_lock:
            catalog, _ = self.catalog()
            if not any(product["id"] == code for product in catalog["products"]):
                raise ShopError("Товар не найден.", 404)
            photos = read_json(self.photos_path)
            (self.root / file).write_bytes(content)
            photos[code] = {"file": file}
            write_catalog(photos, self.photos_path)
        return {"file": file}

    @staticmethod
    def order_record(row):
        order = json.loads(row["payload"])
        delivery = row["delivery_kopecks"]
        return {**order, "number": row["number"], "createdAt": row["created"], "status": row["status"],
                "distanceKm": row["distance_km"], "deliveryKopecks": delivery,
                "totalKopecks": order["subtotalKopecks"] + delivery if delivery is not None else None,
                "nextStatuses": STATES[row["status"]]}

    def create_order(self, data):
        try:
            request_key = str(UUID(str(data.get("requestId"))))
        except ValueError as exc:
            raise ShopError("Обновите форму и отправьте заказ ещё раз.") from exc
        name = field(data.get("name"), "Имя", 70)
        phone = field(data.get("phone"), "Телефон", 22)
        if not re.fullmatch(r"[+0-9() \-]+", phone) or not 7 <= len(re.sub(r"\D", "", phone)) <= 15:
            raise ShopError("Введите телефон для связи.")
        fulfillment = data.get("fulfillment")
        if fulfillment not in ("pickup", "delivery"):
            raise ShopError("Выберите способ получения.")
        address = field(data.get("address"), "Адрес доставки", 180, required=(fulfillment == "delivery"))
        payment = data.get("payment") or "card"
        if payment not in PAYMENT_LABELS:
            raise ShopError("Выберите способ оплаты.")
        promo_code = str(data.get("promoCode") or "").strip().upper()
        if promo_code and promo_code not in PROMO_CODES:
            raise ShopError("Неизвестный промокод.")
        delivery_zone = str(data.get("deliveryZone") or ("city" if fulfillment == "delivery" else "pickup"))
        distance_km = None
        delivery_kopecks = 0
        if fulfillment == "delivery":
            if delivery_zone in ("city", "remote"):
                calc = delivery_price(None, zone=delivery_zone)
                delivery_kopecks = calc["priceKopecks"]
            else:
                raw_km = data.get("distanceKm")
                if raw_km is not None and raw_km != "":
                    calc = delivery_price(raw_km, zone="suburb")
                    distance_km = calc["distanceKm"]
                    delivery_kopecks = calc["priceKopecks"]
                else:
                    delivery_kopecks = None
        requested = data.get("items")
        if not isinstance(requested, list) or not 1 <= len(requested) <= 200:
            raise ShopError("В корзине нет товаров или она превышает 200 позиций.")
        quantities = {}
        for row in requested:
            if not isinstance(row, dict):
                raise ShopError("Обновите корзину и повторите оформление.")
            code = field(row.get("id"), "Код товара", 120)
            if code in quantities:
                raise ShopError("Обновите корзину и повторите оформление.")
            quantities[code] = integer(row.get("quantity"), "Количество", 1, 999_999)
        identifying = sha256(json_dump([name, phone, fulfillment, address, payment, promo_code, sorted(quantities.items())]).encode()).hexdigest()
        with self.catalog_lock, closing(self.connection()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            existing = db.execute("SELECT number, request_json FROM orders WHERE request_key=?", (request_key,)).fetchone()
            if existing:
                if existing["request_json"] != identifying:
                    raise ShopError("Этот заказ уже оформлен. Для нового заказа откройте корзину заново.", 409)
                return {"number": existing["number"], "status": "new"}

            catalog, _ = self.catalog()
            products = {p["id"]: p for p in catalog["products"]}
            lines = []
            for code, quantity in quantities.items():
                product = products.get(code)
                if not product or quantity > product["available"]:
                    title = product["title"] if product else code
                    raise ShopError(f"Изменилось наличие позиции «{title}». Обновите корзину.", 409)
                lines.append({"id": code, "title": product["title"], "unitPriceKopecks": product["priceKopecks"],
                              "quantity": quantity})
            subtotal = sum(line["unitPriceKopecks"] * line["quantity"] for line in lines)
            if data.get("subtotalKopecks") != subtotal:
                raise ShopError("Цены изменились. Обновите страницу и проверьте корзину.", 409)
            promo_discount = 0
            if promo_code:
                kind, value = PROMO_CODES[promo_code]
                promo_discount = round(subtotal * value / 100) if kind == "percent" else min(subtotal, value)
            after_promo = max(0, subtotal - promo_discount)
            payment_discount = round(after_promo * PAYMENT_DISCOUNT_PERCENT / 100) if payment in ("sbp", "cash") else 0
            goods_total = max(0, after_promo - payment_discount)
            order = {
                "name": name,
                "phone": phone,
                "address": address,
                "fulfillment": fulfillment,
                "payment": payment,
                "promoCode": promo_code,
                "items": lines,
                "subtotalKopecks": goods_total,
            }
            number = uuid4().hex[:12].upper()
            created = datetime.now(timezone.utc).isoformat(timespec="seconds")
            db.execute("INSERT INTO orders VALUES (?, ?, ?, ?, ?, 'new', ?, ?)",
                       (number, request_key, identifying, created, json_dump(order), distance_km, delivery_kopecks))
        send_order_email(number, order, delivery_kopecks)
        return {"number": number, "status": "new"}

    def update_order(self, number, data):
        status = data.get("status")
        with closing(self.connection()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            row = db.execute("SELECT * FROM orders WHERE number=?", (number,)).fetchone()
            if row is None:
                raise ShopError("Заказ не найден.", 404)
            order = self.order_record(row)
            if status not in order["nextStatuses"]:
                raise ShopError("Изменение статуса недоступно. Обновите список заказов.", 409)
            if order["status"] in ("cancelled", "completed"):
                return order
            price = {"distanceKm": None, "priceKopecks": 0}
            if order["fulfillment"] == "delivery":
                distance = data.get("distanceKm")
                if distance is None or distance == "":
                    if status in ("confirmed", "completed"):
                        raise ShopError("Укажите расстояние для подтверждения доставки.")
                    price = {"distanceKm": order["distanceKm"], "priceKopecks": order["deliveryKopecks"]}
                else:
                    price = delivery_price(distance)
            db.execute("UPDATE orders SET status=?, distance_km=?, delivery_kopecks=? WHERE number=?",
                       (status, price["distanceKm"], price["priceKopecks"], number))
            return self.order_record(db.execute("SELECT * FROM orders WHERE number=?", (number,)).fetchone())
