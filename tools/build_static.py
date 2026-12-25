# /// script
# requires-python = ">=3.10"
# dependencies = ["xlrd==2.0.2", "pillow>=11,<14"]
# ///

from html import escape
import json
from pathlib import Path
import re
import shutil

from serve import ROOT, product_content, read_data


def rewrite_shell_for_depth(shell: str, prefix: str, title: str) -> tuple[str, str]:
    before, _, body = shell.partition("<!-- page content -->")
    _, _, after = body.partition("<!-- end page content -->")
    before = before.replace("Techno Express — бытовая техника в Красноярске</title>", f"{escape(title)} · Techno Express</title>")
    before = re.sub(
        r'<meta name="description" content="[^"]*">',
        lambda _: f'<meta name="description" content="{escape(title)}. Каталог бытовой техники Techno Express.">',
        before,
        count=1,
    )
    for asset in ("assets/fonts.css", "assets/logo.webp", "styles.css", "app.js"):
        before = before.replace(f'href="{asset}', f'href="{prefix}{asset}').replace(f'src="{asset}', f'src="{prefix}{asset}')
    before = before.replace('href="./"', f'href="{prefix}"').replace('href="#', f'href="{prefix}#').replace('action="#', f'action="{prefix}#')
    after = (
        after.replace('href="#', f'href="{prefix}#')
        .replace('href="admin/"', f'href="{prefix}admin/"')
        .replace('href="offer.html"', f'href="{prefix}offer.html"')
        .replace('href="privacy.html"', f'href="{prefix}privacy.html"')
    )
    return before, after


def build(output_dir: Path, base_path: str = "/mayak2-shop-demo/") -> None:
    if output_dir.exists():
        shutil.rmtree(output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)
    (output_dir / ".nojekyll").write_text("", encoding="utf-8")

    for filename in ("index.html", "privacy.html", "offer.html", "styles.css", "app.js", "admin.css", "admin.js"):
        shutil.copy2(ROOT / filename, output_dir / filename)
    shutil.copytree(ROOT / "assets", output_dir / "assets")
    shutil.copytree(ROOT / "data", output_dir / "data")

    admin_dir = output_dir / "admin"
    admin_dir.mkdir()
    admin_html = (ROOT / "admin.html").read_text(encoding="utf-8")
    admin_html = (
        admin_html.replace('href="/assets/fonts.css"', 'href="../assets/fonts.css"')
        .replace('src="/assets/logo.webp', 'src="../assets/logo.webp')
        .replace('href="/styles.css', 'href="../styles.css')
        .replace('href="/admin.css', 'href="../admin.css')
        .replace('src="/admin.js', 'src="../admin.js')
        .replace('href="/"', 'href="../"')
        .replace('href="/admin/"', 'href="./"')
    )
    (admin_dir / "index.html").write_text(admin_html, encoding="utf-8")

    shell = (ROOT / "index.html").read_text(encoding="utf-8")
    catalog = read_data("catalog.json", ROOT)
    photos = read_data("photos.json", ROOT)

    for product in catalog["products"]:
        sku_dir = output_dir / "products" / f"sku-{product['id']}"
        sku_dir.mkdir(parents=True, exist_ok=True)
        before, after = rewrite_shell_for_depth(shell, "../../", product["title"])
        main = product_content(product, photos, ROOT, base_prefix="../../")
        (sku_dir / "index.html").write_text(before + main + after, encoding="utf-8")

    before_404, after_404 = rewrite_shell_for_depth(shell, base_path, "Страница не найдена")
    main_404 = (
        f'<main class="container product-page" id="main-content"><section class="empty">'
        f'<h1>Страница не найдена</h1><p>Проверьте ссылку или найдите технику в каталоге.</p>'
        f'<a class="btn-header" href="{base_path}#catalog">К каталогу</a></section></main>'
    )
    (output_dir / "404.html").write_text(before_404 + main_404 + after_404, encoding="utf-8")
    print(f"Built static site ({len(catalog['products'])} product pages) at {output_dir}")


if __name__ == "__main__":
    import argparse
    parser = argparse.ArgumentParser()
    parser.add_argument("output", type=Path)
    parser.add_argument("--base-path", default="/mayak2-shop-demo/")
    args = parser.parse_args()
    build(args.output, args.base_path)
