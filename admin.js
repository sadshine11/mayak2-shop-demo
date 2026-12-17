const $ = (selector) => document.querySelector(selector);
const APP_BASE = new URL("./", import.meta.url);
const appUrl = (path) => new URL(String(path).replace(/^\//, ""), APP_BASE).href;
const DELIVERY_TARIFF = {
  cityRubles: 1200,
  remoteRubles: 1500,
  baseRubles: 850,
  perKmRubles: 35,
  roundTrip: true,
  maxKm: 100,
};
const PAYMENT_LABELS = { sbp: "СБП / QR (−3%)", cash: "Наличные (−3%)", card: "Картой на сайте" };
const STATES = {
  new: ["new", "confirmed", "cancelled"],
  confirmed: ["confirmed", "completed", "cancelled"],
  completed: ["completed"],
  cancelled: ["cancelled"],
};
const DEMO_CATALOG_KEY = "mayak2-demo-catalog-overrides";
const DEMO_PHOTO_KEY = "mayak2-demo-photo-overrides";
const DEMO_ORDERS_KEY = "mayak2-demo-orders";

const sections = ["products", "import", "orders"];
const statuses = { new: "Новый", confirmed: "Подтверждён", completed: "Выполнен", cancelled: "Отменён" };
const formatMoney = new Intl.NumberFormat("ru-RU", { style: "currency", currency: "RUB", maximumFractionDigits: 2, minimumFractionDigits: 0 });
const dateTime = new Intl.DateTimeFormat("ru-RU", { dateStyle: "short", timeStyle: "short" });
let snapshot;
let draft;
let editor;
let staticMode = false;

class StaticHostingError extends Error {}

const h = (value) => String(value).replace(/[&<>"']/g, (character) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
})[character]);
const money = (value) => formatMoney.format(value / 100);
const productURL = (code) => appUrl("products/sku-" + encodeURIComponent(code) + "/");

function photoURL(code) {
  const file = snapshot.photos[code]?.file;
  if (typeof file === "string" && file.startsWith("data:image/")) return file;
  return /^assets\/products\/[\w-]+\.webp$/.test(file ?? "") ? appUrl(file) : "";
}

function readLocalJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function seedDemoOrders(products) {
  const existing = readLocalJson(DEMO_ORDERS_KEY, null);
  if (Array.isArray(existing)) return existing;
  const first = products[0] ?? { id: "4724", title: "Холодильник DoorCooling+ LG GC-B459SQSM", priceKopecks: 4300000 };
  const second = products[1] ?? { id: "4799", title: "Холодильник Haier C2F636CXMVU1", priceKopecks: 3980000 };
  const seeded = [
    {
      number: "DEMO84A19F02",
      createdAt: new Date(Date.now() - 35 * 60 * 1000).toISOString(),
      status: "new",
      name: "Иван Петров",
      phone: "+7 905 123-45-67",
      address: "Красноярск, ул. Взлётная, 24",
      fulfillment: "delivery",
      payment: "sbp",
      promoCode: "SKIDKA5",
      items: [{ id: first.id, title: first.title, unitPriceKopecks: first.priceKopecks, quantity: 1 }],
      subtotalKopecks: Math.round(first.priceKopecks * 0.95 * 0.97),
      distanceKm: null,
      deliveryKopecks: 120000,
      totalKopecks: Math.round(first.priceKopecks * 0.95 * 0.97) + 120000,
      nextStatuses: STATES.new,
    },
    {
      number: "DEMO73C05E11",
      createdAt: new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString(),
      status: "confirmed",
      name: "Ольга Смирнова",
      phone: "+7 913 987-65-43",
      address: "Красноярск, ул. Судостроительная, 117/2",
      fulfillment: "pickup",
      payment: "cash",
      promoCode: "",
      items: [{ id: second.id, title: second.title, unitPriceKopecks: second.priceKopecks, quantity: 1 }],
      subtotalKopecks: Math.round(second.priceKopecks * 0.97),
      distanceKm: null,
      deliveryKopecks: 0,
      totalKopecks: Math.round(second.priceKopecks * 0.97),
      nextStatuses: STATES.confirmed,
    },
  ];
  try {
    localStorage.setItem(DEMO_ORDERS_KEY, JSON.stringify(seeded));
  } catch {}
  return seeded;
}

async function loadStaticSnapshot() {
  const [catRes, photoRes] = await Promise.all([
    fetch(appUrl("data/catalog.json"), { cache: "no-store" }),
    fetch(appUrl("data/photos.json"), { cache: "no-store" }),
  ]);
  if (!catRes.ok) throw new Error("Не удалось загрузить каталог.");
  const cat = await catRes.json();
  const basePhotos = photoRes.ok ? await photoRes.json() : {};
  const productOverrides = readLocalJson(DEMO_CATALOG_KEY, {});
  const products = cat.products.map((item) => productOverrides[item.id] ? { ...item, ...productOverrides[item.id] } : item);
  const photoOverrides = readLocalJson(DEMO_PHOTO_KEY, {});
  const photos = { ...basePhotos, ...photoOverrides };
  const orders = seedDemoOrders(products);
  return {
    products,
    asOf: cat.asOf,
    revision: "static-demo",
    photos,
    orders,
    delivery: DELIVERY_TARIFF,
  };
}

function resizePhotoToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Не удалось прочитать файл изображения."));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error("Загрузите корректное фото JPEG, PNG или WebP."));
      img.onload = () => {
        const scale = Math.min(1, 800 / Math.max(img.width, img.height));
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL("image/webp", 0.85));
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

function message(target, text, error = false) {
  target.textContent = text;
  target.hidden = !text;
  target.classList.toggle("admin-error", error);
}

async function api(path, options) {
  const response = await fetch(appUrl(path), { cache: "no-store", ...options });
  if (response.status === 401 || response.status === 403) throw new Error("Проверьте доступ к админке и обновите страницу.");
  const contentType = response.headers.get("content-type") ?? "";
  if (response.status === 404 || response.status === 405 || !contentType.includes("application/json")) {
    throw new StaticHostingError("Статический хостинг");
  }
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? "Не удалось выполнить запрос.");
  return data;
}

function postJson(path, payload) {
  return api(path, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
  });
}

function currentPanel() {
  const candidate = window.location.hash.slice(1);
  return sections.includes(candidate) ? candidate : "products";
}

function showPanel() {
  const selected = currentPanel();
  for (const section of sections) {
    $("#panel-" + section).hidden = section !== selected;
    const link = $('#admin-navigation a[href="#' + section + '"]');
    if (section === selected) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
}

function stockCell(product) {
  if (product.available > 2) {
    return '<span class="availability-badge"><span class="availability-dot" aria-hidden="true"></span><span>' + product.available + ' шт.</span></span>';
  }
  if (product.available > 0) {
    return '<span class="availability-badge availability-badge--low"><span class="availability-dot" aria-hidden="true"></span><span>' + product.available + ' шт.</span></span>';
  }
  if (product.incoming > 0) {
    return '<span class="availability-badge"><span class="availability-dot" aria-hidden="true"></span><span>Ожидается ' + product.incoming + '</span></span>';
  }
  return '<span class="availability-badge availability-badge--out"><span class="availability-dot" aria-hidden="true"></span><span>0 шт.</span></span>';
}

function renderProducts() {
  if (!snapshot) return;
  const raw = $("#admin-search").value.trim().toLocaleLowerCase("ru");
  const products = snapshot.products.filter((product) =>
    (product.id + " " + product.title).toLocaleLowerCase("ru").includes(raw));
  $("#admin-product-count").textContent = products.length + " из " + snapshot.products.length + " позиций";
  $("#admin-products").innerHTML = products.length ? products.map((product) => {
    const photo = photoURL(product.id);
    const hasOld = Number.isInteger(product.oldPriceKopecks) && product.oldPriceKopecks > product.priceKopecks;
    return '<li><div class="admin-product-label">' +
      (photo ? '<img src="' + photo + '" loading="lazy" alt="">' : '<span class="admin-product-empty"></span>') +
      '<div><a href="' + h(productURL(product.id)) + '">' + h(product.title) + '</a><small>SKU ' + h(product.id) +
      '</small></div></div><span class="admin-price">' +
      (hasOld ? '<small class="admin-old-price">' + money(product.oldPriceKopecks) + '</small>' : '') +
      money(product.priceKopecks) + '</span><span>' + stockCell(product) +
      '</span><button class="button outline" type="button" data-edit="' + h(product.id) + '">Изменить</button></li>';
  }).join("") : '<li class="empty-row">Товары не найдены.</li>';
}

function editorPhoto(code) {
  const image = $("#editor-image");
  const source = photoURL(code);
  image.hidden = !source;
  if (source) image.src = source;
  else image.removeAttribute("src");
}

function openEditor(code) {
  const product = snapshot.products.find((item) => item.id === code);
  if (!product) return;
  editor = { id: code, revision: snapshot.revision };
  const { elements } = $("#editor-form");
  elements.title.value = product.title;
  elements.price.value = (product.priceKopecks / 100).toFixed(2);
  elements.oldPrice.value = product.oldPriceKopecks ? (product.oldPriceKopecks / 100).toFixed(2) : "";
  elements.available.value = product.available;
  elements.incoming.value = product.incoming;
  elements.details.value = product.details.join("\n");
  $("#editor-code").textContent = "Код товара " + code;
  $("#photo-form").reset();
  editorPhoto(code);
  message($("#editor-message"), "");
  $("#admin-product-dialog").showModal();
}

function reviewGroup(title, list, render) {
  if (!list.length) return "";
  return '<details class="import-changes"' + (list.length <= 15 ? ' open' : '') + '><summary>' +
    title + ' (' + list.length + ')</summary><ul>' + list.map(render).join("") + '</ul></details>';
}

function renderImport(report) {
  $("#import-summary").innerHTML = '<span>Строк в файле ' + report.sourceCount +
    '</span><span>Новых ' + report.additions.length + '</span><span>Изменений ' + report.changes.length +
    '</span><span>Нет в файле ' + report.missing.length + '</span>';
  const renderProduct = (p) => '<li>' + h(p.title) + ' <small>код ' + h(p.id) + '</small></li>';
  $("#import-changes").innerHTML =
    reviewGroup("Новые товары", report.additions, renderProduct) +
    reviewGroup("Обновляемые товары", report.changes, ({ before, after }) =>
      '<li>' + h(after.title) + ' <small>код ' + h(after.id) + '</small><br><small>Цена ' +
      money(before.priceKopecks) + ' → ' + money(after.priceKopecks) + ', доступно ' +
      before.available + ' → ' + after.available + ', ожидается ' + before.incoming + ' → ' + after.incoming +
      (before.category !== after.category || before.subcategory.join() !== after.subcategory.join() ? ', категория изменится' : '') +
      '</small></li>') +
    reviewGroup("Товары, которых нет в файле", report.missing, renderProduct);
  $("#disable-missing-field").hidden = report.missing.length === 0;
  $("#disable-missing").checked = false;
  $("#import-review").hidden = false;
}

function orderHTML(order, isOpen) {
  const number = h(order.number);
  const delivery = order.fulfillment === "delivery";
  const status = statuses[order.status];
  const terminal = order.nextStatuses.length === 1;
  const lines = order.items.map((item) => '<li><a href="' + h(productURL(item.id)) + '">' + h(item.title) +
    '</a> · ' + item.quantity + ' шт. × ' + money(item.unitPriceKopecks) + '</li>').join("");
  const options = order.nextStatuses.map((value) => '<option value="' + value + '"' +
    (value === order.status ? ' selected' : '') + '>' + statuses[value] + '</option>').join("");
  const summary = '<div class="admin-order-summary"><span>Товары <strong>' + money(order.subtotalKopecks) +
    '</strong></span><span>Доставка <strong>' + (order.deliveryKopecks === null ? 'уточняется' : money(order.deliveryKopecks)) +
    '</strong></span><span>Итого <strong>' + (order.totalKopecks === null ? 'после расчёта' : money(order.totalKopecks)) + '</strong></span></div>';
  const paymentNote = order.payment ? " · " + (PAYMENT_LABELS[order.payment] ?? order.payment) : "";
  const promoNote = order.promoCode ? " · промокод " + h(order.promoCode) : "";
  return '<details class="admin-order" data-order="' + number + '"' + (isOpen ? ' open' : '') + '><summary><span><strong>№ ' +
    number + '</strong><span class="order-meta">' + dateTime.format(new Date(order.createdAt)) +
    '</span></span><span><span class="order-tag order-tag--' + h(order.status) + '">' + status + '</span><span class="order-meta">' +
    (delivery ? 'Доставка' : 'Самовывоз') + '</span></span></summary><div class="order-body"><div><strong>' +
    h(order.name) + '</strong> · ' + h(order.phone) + paymentNote + promoNote + (order.address ? '<br>' + h(order.address) : '') +
    '</div><ul>' + lines + '</ul>' + summary + (terminal ? '' :
    '<form class="admin-order-form" data-order-form="' + number + '">' + (delivery ?
      '<label class="order-field">Расстояние от склада, км<input type="number" name="distance" min="0" max="' +
      snapshot.delivery.maxKm + '" step="any" value="' + (order.distanceKm ?? "") + '"></label>' : '') +
    '<label class="order-field">Статус<select name="status">' + options + '</select></label>' +
    '<button class="button dark" type="submit">Сохранить заказ</button></form>') +
    '<p class="admin-field-message" role="status" hidden></p></div></details>';
}

function renderOrders() {
  const root = $("#admin-orders");
  const open = new Set([...root.querySelectorAll("details[open]")].map((detail) => detail.dataset.order));
  root.innerHTML = snapshot.orders.length
    ? snapshot.orders.map((order) => orderHTML(order, open.has(order.number))).join("")
    : '<p class="admin-surface muted">Заказов пока нет.</p>';
  const counter = $("#new-orders");
  const count = snapshot.orders.filter((order) => order.status === "new").length;
  counter.textContent = count;
  counter.hidden = count === 0;
}

async function refreshData() {
  try {
    snapshot = await api("api/admin/snapshot");
    staticMode = false;
  } catch (error) {
    if (!(error instanceof StaticHostingError)) throw error;
    staticMode = true;
    snapshot = await loadStaticSnapshot();
  }
  renderProducts();
  renderOrders();
  const { cityRubles, remoteRubles, baseRubles, perKmRubles } = snapshot.delivery;
  $("#delivery-admin-tariff").textContent = "Красноярск: " + (cityRubles ?? 1200) + " ₽ (удалённый район " +
    (remoteRubles ?? 1500) + " ₽) · За город: " + baseRubles + " ₽ + " + perKmRubles + " ₽/км в обе стороны.";
}

async function refreshWithFeedback() {
  try {
    await refreshData();
    message(
      $("#admin-feedback"),
      staticMode ? "Демо-режим (GitHub Pages): правки карточек и статусы заказов сохраняются локально в вашем браузере." : "",
      false
    );
  } catch (error) {
    message($("#admin-feedback"), error.message, true);
  }
}

$("#admin-search").addEventListener("input", renderProducts);
$("#admin-products").addEventListener("click", (event) => {
  const button = event.target.closest("[data-edit]");
  if (button) openEditor(button.dataset.edit);
});

$("#editor-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const current = editor;
  const submit = form.querySelector('[type="submit"]');
  if (submit.disabled) return;
  const { title, price, oldPrice, available, incoming, details } = form.elements;
  submit.disabled = true;
  try {
    const priceKopecks = Math.round(price.valueAsNumber * 100);
    const oldPriceVal = oldPrice.value.trim() ? Math.round(oldPrice.valueAsNumber * 100) : null;
    const patch = {
      title: title.value.trim(),
      details: details.value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean),
      priceKopecks,
      oldPriceKopecks: oldPriceVal && oldPriceVal > priceKopecks ? oldPriceVal : null,
      available: available.valueAsNumber,
      incoming: incoming.valueAsNumber,
    };
    if (staticMode) {
      const overrides = readLocalJson(DEMO_CATALOG_KEY, {});
      overrides[current.id] = patch;
      localStorage.setItem(DEMO_CATALOG_KEY, JSON.stringify(overrides));
    } else {
      await postJson("api/admin/product?" + new URLSearchParams({ sku: current.id }), {
        revision: current.revision, ...patch,
      });
    }
    await refreshData();
    if (editor === current) {
      editor.revision = snapshot.revision;
      message($("#editor-message"), "Карточка сохранена.");
    }
  } catch (error) {
    if (editor === current) message($("#editor-message"), error.message, true);
  } finally {
    submit.disabled = false;
  }
});

$("#photo-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const current = editor;
  const button = form.querySelector('[type="submit"]');
  const file = form.elements.photo.files[0];
  if (!file || button.disabled) return;
  button.disabled = true;
  try {
    const result = staticMode
      ? { file: await resizePhotoToDataUrl(file) }
      : await api("api/admin/photo?" + new URLSearchParams({ sku: current.id }), { method: "POST", body: file });
    if (staticMode) {
      const overrides = readLocalJson(DEMO_PHOTO_KEY, {});
      overrides[current.id] = { file: result.file };
      localStorage.setItem(DEMO_PHOTO_KEY, JSON.stringify(overrides));
    }
    snapshot.photos[current.id] = { file: result.file };
    renderProducts();
    if (editor === current) {
      editorPhoto(current.id);
      form.reset();
      message($("#editor-message"), "Фото обновлено.");
    }
  } catch (error) {
    if (editor === current) message($("#editor-message"), error.message, true);
  } finally {
    button.disabled = false;
  }
});

$("#price-file").addEventListener("change", () => {
  draft = undefined;
  $("#import-review").hidden = true;
  message($("#import-message"), "");
});

$("#import-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const file = $("#price-file").files[0];
  const button = event.currentTarget.querySelector('[type="submit"]');
  if (!file || button.disabled) return;
  button.disabled = true;
  message($("#import-message"), "Читаем прайс…");
  try {
    if (staticMode) {
      throw new Error("Импорт .xls доступен в серверной версии (tools/serve.py или облачный Python-хостинг).");
    }
    const report = await api("api/admin/import", { method: "POST", body: file });
    if ($("#price-file").files[0] !== file) return;
    draft = { file, revision: report.revision };
    renderImport(report);
    message($("#import-message"), "Прайс проверен.");
  } catch (error) {
    if ($("#price-file").files[0] === file) message($("#import-message"), error.message, true);
  } finally {
    button.disabled = false;
  }
});

$("#publish-import").addEventListener("click", async (event) => {
  const button = event.currentTarget;
  if (!draft || button.disabled) return;
  button.disabled = true;
  const { file, revision } = draft;
  const query = new URLSearchParams({ apply: "1", disableMissing: $("#disable-missing").checked ? "1" : "0" });
  try {
    await api("api/admin/import?" + query, { method: "POST", headers: { "X-Catalog-Revision": revision }, body: file });
    draft = undefined;
    $("#import-form").reset();
    $("#import-review").hidden = true;
    message($("#import-message"), "Каталог обновлён.");
    await refreshData();
  } catch (error) {
    message($("#import-message"), error.message, true);
  } finally {
    button.disabled = false;
  }
});

$("#admin-orders").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.target;
  const button = form.querySelector('[type="submit"]');
  if (button.disabled) return;
  button.disabled = true;
  const notice = form.nextElementSibling;
  try {
    const number = form.dataset.orderForm;
    const status = form.elements.status.value;
    const rawDistance = form.elements.distance?.value ?? "";
    let updated;
    if (staticMode) {
      const orders = readLocalJson(DEMO_ORDERS_KEY, []);
      const idx = orders.findIndex((o) => o.number === number);
      if (idx === -1) throw new Error("Заказ не найден.");
      const order = { ...orders[idx] };
      if (order.fulfillment === "delivery") {
        if (rawDistance === "" && (status === "confirmed" || status === "completed")) {
          throw new Error("Укажите расстояние для подтверждения доставки.");
        }
        if (rawDistance !== "") {
          const km = Number(String(rawDistance).trim().replace(",", "."));
          if (!Number.isFinite(km) || km < 0 || km > DELIVERY_TARIFF.maxKm) {
            throw new Error("Расстояние должно быть от 0 до " + DELIVERY_TARIFF.maxKm + " км.");
          }
          order.distanceKm = km;
          order.deliveryKopecks = 100 * (DELIVERY_TARIFF.baseRubles + DELIVERY_TARIFF.perKmRubles * Math.ceil(km) * 2);
          order.totalKopecks = order.subtotalKopecks + order.deliveryKopecks;
        }
      }
      order.status = status;
      order.nextStatuses = STATES[status];
      orders[idx] = order;
      localStorage.setItem(DEMO_ORDERS_KEY, JSON.stringify(orders));
      updated = order;
    } else {
      updated = await postJson("api/admin/order?" + new URLSearchParams({ number }), {
        status, distanceKm: rawDistance,
      });
    }
    snapshot.orders = snapshot.orders.map((order) => order.number === number ? updated : order);
    renderOrders();
    const current = [...$("#admin-orders").querySelectorAll("[data-order]")].find((row) => row.dataset.order === number);
    message(current.querySelector('[role="status"]'), "Заказ сохранён.");
  } catch (error) {
    message(notice, error.message, true);
  } finally {
    button.disabled = false;
  }
});

$("#refresh-orders").addEventListener("click", refreshWithFeedback);
window.addEventListener("hashchange", () => {
  showPanel();
  if (currentPanel() === "orders") refreshWithFeedback();
});
showPanel();
refreshWithFeedback();
