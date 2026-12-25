# /// script
# requires-python = ">=3.10"
# dependencies = ["xlrd==2.0.2", "pillow>=11,<14"]
# ///

import argparse
from base64 import b64decode
from binascii import Error as Base64Error
from functools import partial
from html import escape
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from hmac import compare_digest
from io import BytesIO
import json
import os
from pathlib import Path
import re
import sqlite3
from string import Template
from urllib.parse import parse_qs, unquote, urlencode, urlsplit

if __package__:
    from .shop import DELIVERY, Shop, ShopError, delivery_price
else:
    from shop import DELIVERY, Shop, ShopError, delivery_price


ROOT = Path(__file__).resolve().parents[1]
PRODUCT_PATH = re.compile(r"/products/sku-([^/]+)/?")
PHOTO_PATH = re.compile(r"assets/products/[\w-]+\.webp", re.ASCII)
STATIC = {"/", "/index.html", "/privacy.html", "/offer.html", "/app.js", "/styles.css", "/admin.js", "/admin.css"}
PUBLIC_DATA = {"/data/catalog.json", "/data/photos.json"}
ASSET_PATH = re.compile(r"/assets/(?:products/)?[\w-]+\.(?:webp|woff2|css)", re.ASCII)
UPLOAD_LIMIT = 10 * 1024 * 1024


def read_data(filename, root):
    return json.loads((root / "data" / filename).read_text(encoding="utf-8"))


def product_content(product, photos, root, base_prefix="/"):
    title = escape(product["title"])
    code = escape(product["id"])
    photo = photos.get(product["id"], {}).get("file", "")
    if PHOTO_PATH.fullmatch(photo) and (root / photo).is_file():
        picture = f'<img src="{base_prefix}{escape(photo)}" alt="{title}" fetchpriority="high">'
    else:
        picture = ('<div class="image-empty"><span class="icon" aria-hidden="true">inventory_2</span>'
                   '<span>Фото готовится</span></div>')

    category = product["subcategory"][0] if product["subcategory"] else "Товары категории"
    category_url = f"{base_prefix}?" + urlencode({"category": product["category"]}) + "#catalog"
    details = ""
    if product["details"]:
        items = "".join(f"<li>{escape(detail)}</li>" for detail in product["details"])
        details = f'<section class="product-specs"><h2>Характеристики</h2><ul>{items}</ul></section>'

    if product["available"] > 2:
        stock = "В наличии"
        stock_badge_class = ""
    elif product["available"] > 0:
        stock = f"Осталось {product['available']}"
        stock_badge_class = " availability-badge--low"
    elif product["incoming"] > 0:
        stock = "Ожидается"
        stock_badge_class = ""
    else:
        stock = "Нет в наличии"
        stock_badge_class = " availability-badge--out"
    rubles, kopecks = divmod(product["priceKopecks"], 100)
    price = f"{rubles:,}".replace(",", "\u00a0")
    if kopecks:
        price += f",{kopecks:02d}"

    old_price_html = ""
    old_kopecks = product.get("oldPriceKopecks")
    if isinstance(old_kopecks, int) and old_kopecks > product["priceKopecks"]:
        old_rub, old_kop = divmod(old_kopecks, 100)
        old_str = f"{old_rub:,}".replace(",", "\u00a0")
        if old_kop:
            old_str += f",{old_kop:02d}"
        pct = round((1 - product["priceKopecks"] / old_kopecks) * 100)
        old_price_html = f'<span class="product-old-price">{old_str}\u00a0₽</span><span class="discount-tag">−{pct}%</span>'

    template = Template((ROOT / "tools" / "product.html").read_text(encoding="utf-8"))
    return template.substitute(
        base=base_prefix,
        title=title, code=code, picture=picture, category=escape(category),
        category_url=escape(category_url), details=details, stock=stock,
        stock_badge_class=stock_badge_class, price=price, old_price_html=old_price_html,
    )


class ShopHandler(SimpleHTTPRequestHandler):
    """Serve the storefront and render product URLs from the current catalog."""

    def require_host(self):
        host = (self.headers.get("Host") or "").strip()
        port = self.server.server_port
        if self.server.bind_host in ("127.0.0.1", "localhost") and not self.server.public_hosts:
            if host in (f"127.0.0.1:{port}", f"localhost:{port}"):
                return True
        elif host and not any(ch.isspace() or ch == "/" for ch in host):
            hostname = host.split(":", 1)[0].lower()
            if not self.server.public_hosts or host.lower() in self.server.public_hosts or hostname in self.server.public_hosts:
                return True
        self.send_error(403)
        return False

    def require_admin(self):
        if self.server.local_admin:
            return True
        password = self.server.admin_password
        if not password:
            self.send_error(403, "Admin access is disabled")
            return False
        try:
            scheme, encoded = self.headers.get("Authorization", "").split(maxsplit=1)
            if scheme.lower() == "basic" and compare_digest(
                b64decode(encoded, validate=True), ("admin:" + password).encode()
            ):
                return True
        except (ValueError, Base64Error):
            pass
        self.send_response(401)
        self.send_header("WWW-Authenticate", 'Basic realm="Mayak2 Admin", charset="UTF-8"')
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", "0")
        self.end_headers()
        return False

    def response_body(self, body, status, content_type):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        return BytesIO(body)

    def json_response(self, data, status=200):
        body = json.dumps(data, ensure_ascii=False).encode()
        with self.response_body(body, status, "application/json; charset=utf-8") as response:
            self.copyfile(response, self.wfile)

    def do_GET(self):
        url = urlsplit(self.path)
        if not url.path.startswith("/api/"):
            return super().do_GET()
        if not self.require_host():
            return
        try:
            if url.path == "/api/delivery":
                qs = parse_qs(url.query, keep_blank_values=True)
                zone = qs.get("zone", [None])[0]
                distance = qs.get("distance", [None])[0]
                if zone or distance is not None:
                    self.json_response({**DELIVERY, **delivery_price(distance, zone=zone or "suburb")})
                else:
                    self.json_response(DELIVERY)
            elif url.path == "/api/admin/snapshot":
                if self.require_admin():
                    self.json_response(self.server.shop.snapshot())
            else:
                self.json_response({"error": "Страница не найдена."}, 404)
        except ShopError as exc:
            self.json_response({"error": str(exc)}, exc.status)
        except (OSError, ValueError, sqlite3.Error):
            self.json_response({"error": "Не удалось загрузить данные магазина."}, 500)

    def request_body(self, max_size):
        try:
            length = int(self.headers.get("Content-Length", ""))
        except ValueError as exc:
            raise ShopError("Не удалось прочитать запрос.") from exc
        if not 0 < length <= max_size:
            raise ShopError("Файл или запрос превышает допустимый размер.", 413)
        body = self.rfile.read(length)
        if len(body) != length:
            raise ShopError("Передача запроса прервалась.")
        return body

    def request_json(self):
        if self.headers.get_content_type() != "application/json":
            raise ShopError("Неверный формат запроса.", 415)
        try:
            data = json.loads(self.request_body(128 * 1024))
        except (ValueError, UnicodeError) as exc:
            raise ShopError("Не удалось прочитать запрос.") from exc
        if not isinstance(data, dict):
            raise ShopError("Неверный формат запроса.")
        return data

    def do_POST(self):
        if not self.require_host():
            return
        host = (self.headers.get("Host") or "").strip()
        origin = (self.headers.get("Origin") or "").strip()
        if origin not in (f"http://{host}", f"https://{host}"):
            self.json_response({"error": "Откройте форму на сайте магазина."}, 403)
            return
        url = urlsplit(self.path)
        if url.path.startswith("/api/admin/") and not self.require_admin():
            return
        try:
            result, status = self.handle_write(url)
            self.json_response(result, status)
        except ShopError as exc:
            self.json_response({"error": str(exc)}, exc.status)
        except (OSError, ValueError, sqlite3.Error):
            self.json_response({"error": "Не удалось сохранить изменения."}, 500)

    def handle_write(self, url):
        shop = self.server.shop
        params = parse_qs(url.query)
        code = params.get("sku", [""])[0]
        if url.path == "/api/orders":
            return shop.create_order(self.request_json()), 201
        if url.path == "/api/admin/import":
            apply = params.get("apply") == ["1"]
            revision = self.headers.get("X-Catalog-Revision") if apply else None
            if apply and not revision:
                raise ShopError("Сначала проверьте прайс.")
            disable_missing = params.get("disableMissing") == ["1"]
            raw = self.request_body(UPLOAD_LIMIT)
            if not raw.startswith(bytes.fromhex("D0CF11E0A1B11AE1")):
                raise ShopError("Выберите прайс Excel в формате .xls.")
            return shop.import_prices(raw, revision, disable_missing), 200
        if url.path == "/api/admin/product":
            shop.update_product(code, self.request_json())
            return {"saved": True}, 200
        if url.path == "/api/admin/photo":
            return shop.update_photo(code, self.request_body(UPLOAD_LIMIT)), 200
        if url.path == "/api/admin/order":
            number = params.get("number", [""])[0]
            return shop.update_order(number, self.request_json()), 200
        raise ShopError("Страница не найдена.", 404)

    def send_head(self):
        if not self.require_host():
            return None
        path = urlsplit(self.path).path
        if path in ("/admin", "/admin/"):
            if not self.require_admin():
                return None
            page = (ROOT / "admin.html").read_bytes()
            return self.response_body(page, 200, "text/html; charset=utf-8")
        if path in PUBLIC_DATA:
            with self.server.shop.catalog_lock:
                body = (Path(self.directory) / path.lstrip("/")).read_bytes()
            return self.response_body(body, 200, "application/json; charset=utf-8")
        if not path.startswith("/products/"):
            if path in STATIC or ASSET_PATH.fullmatch(path):
                return super().send_head()
            self.send_error(404)
            return None

        match = PRODUCT_PATH.fullmatch(path)
        try:
            code = unquote(match[1], errors="strict") if match else None
        except UnicodeDecodeError:
            code = None

        root = Path(self.directory)
        try:
            with self.server.shop.catalog_lock:
                catalog = read_data("catalog.json", root)
                try:
                    photos = read_data("photos.json", root)
                except (OSError, ValueError):
                    photos = {}
        except (OSError, ValueError):
            self.send_error(503, "Catalog unavailable")
            return None
        product = next((entry for entry in catalog["products"] if entry["id"] == code), None)

        if product is None:
            status, title = 404, "Товар не найден"
            main = ('<main class="container product-page" id="main-content"><section class="empty">'
                    '<h1>Товар не найден</h1><p>Проверьте ссылку или найдите технику в каталоге.</p>'
                    '<a class="btn-header" href="/#catalog">К каталогу</a></section></main>')
        else:
            status, title = 200, product["title"]
            main = product_content(product, photos, root)

        shell = (ROOT / "index.html").read_text(encoding="utf-8")
        before, _, body = shell.partition("<!-- page content -->")
        _, _, after = body.partition("<!-- end page content -->")
        before = before.replace("Techno Express — бытовая техника в Красноярске</title>", f"{escape(title)} · Techno Express</title>")
        before = re.sub(r'<meta name="description" content="[^"]*">', lambda _: (
            f'<meta name="description" content="{escape(title)}. Каталог бытовой техники Techno Express.">'
        ), before, count=1)
        for asset in ("assets/fonts.css", "assets/logo.webp", "styles.css", "app.js"):
            before = before.replace(f'href="{asset}', f'href="/{asset}').replace(f'src="{asset}', f'src="/{asset}')
        before = before.replace('href="./"', 'href="/"').replace('href="#', 'href="/#').replace('action="#', 'action="/#')
        after = (
            after.replace('href="#', 'href="/#')
            .replace('href="admin/"', 'href="/admin/"')
            .replace('href="offer.html"', 'href="/offer.html"')
            .replace('href="privacy.html"', 'href="/privacy.html"')
        )
        response = (before + main + after).encode("utf-8")
        return self.response_body(response, status, "text/html; charset=utf-8")


def main():
    parser = argparse.ArgumentParser(description="Запустить демоверсию магазина")
    parser.add_argument("--host", default=os.environ.get("MAYAK_HOST", "127.0.0.1"))
    parser.add_argument("--port", type=int, default=int(os.environ.get("PORT", "4173")))
    default_state = (
        Path(os.environ["MAYAK_STATE_DIR"])
        if os.environ.get("MAYAK_STATE_DIR")
        else Path(os.environ.get("LOCALAPPDATA") or Path.home() / ".local" / "share") / "mayak2-shop"
    )
    parser.add_argument("--state-dir", type=Path, default=default_state)
    parser.add_argument("--local-admin", action="store_true", help="Открыть админку на localhost для демо")
    args = parser.parse_args()
    if args.local_admin and args.host not in ("127.0.0.1", "localhost"):
        parser.error("--local-admin разрешён только при запуске на 127.0.0.1/localhost. Для хостинга задайте MAYAK_ADMIN_PASSWORD.")
    public_hosts_raw = os.environ.get("MAYAK_PUBLIC_HOSTS", "")
    public_hosts = {item.strip().lower() for item in public_hosts_raw.split(",") if item.strip()}
    handler = partial(ShopHandler, directory=str(ROOT))
    with ThreadingHTTPServer((args.host, args.port), handler) as server:
        server.shop = Shop(ROOT, args.state_dir)
        server.bind_host = args.host
        server.public_hosts = public_hosts
        server.admin_password = os.environ.get("MAYAK_ADMIN_PASSWORD")
        server.local_admin = args.local_admin
        print(f"http://{args.host}:{server.server_port}/", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
