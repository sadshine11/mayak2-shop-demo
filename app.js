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
const PROMO_CODES = {
  SKIDKA5: { type: "percent", value: 5, label: "−5%" },
  PROMO1000: { type: "fixed", value: 100000, label: "−1 000 ₽" },
};
const PAYMENT_DISCOUNT_PERCENT = 3;
const PICKUP_POINTS = [
  "Красноярск, ул. Судостроительная, 117/2",
  "Красноярск, ул. Пограничников, 44, стр. 37",
];
const DEMO_CATALOG_KEY = "mayak2-demo-catalog-overrides";
const DEMO_PHOTO_KEY = "mayak2-demo-photo-overrides";
const DEMO_ORDERS_KEY = "mayak2-demo-orders";
let activePromoCode = "";

const categories = [
  { id: "large", name: "Крупная техника", thumb: "assets/cat-large.webp" },
  { id: "built-in", name: "Встраиваемая техника", thumb: "assets/cat-built-in.webp" },
  { id: "small", name: "Мелкая техника", thumb: "assets/cat-small.webp" },
  { id: "tv", name: "Телевизоры", thumb: "assets/cat-tv.webp" },
  { id: "climate", name: "Климатическая техника", thumb: "assets/cat-climate.webp" },
  { id: "coffee", name: "Кофемашины", thumb: "assets/cat-coffee.webp" },
  { id: "care", name: "Красота и здоровье" },
  { id: "computers", name: "Компьютерная техника" },
  { id: "accessories", name: "Аксессуары" },
];
const featured = ["4799", "4776", "3827", "4818", "4447", "4789", "4555", "4708"];
const pageSize = 12;
const cartKey = "mayak2-demo-cart";
const reducedMotionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
const formatMoney = new Intl.NumberFormat("ru-RU", {
  style: "currency",
  currency: "RUB",
  minimumFractionDigits: 0,
  maximumFractionDigits: 2,
});
const plural = new Intl.PluralRules("ru-RU");
const productWord = { one: "товар", few: "товара", many: "товаров", other: "товара" };
const view = { category: "", subcategory: "", limit: pageSize };
const browserCart = new Map();
let catalog = [];
let byId = new Map();
let photos = {};
let toastTimer;

const money = (kopecks) => formatMoney.format(kopecks / 100);
const clean = (value) => value.toLocaleLowerCase("ru").replaceAll("ё", "е");
const compact = (value) => clean(value).replace(/[^\p{L}\p{N}]/gu, "");
const escapeHTML = (value) => String(value).replace(/[&<>"']/g, (c) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
})[c]);
const icon = (name) => '<span class="icon" aria-hidden="true">' + name + "</span>";

// Apple Design physics helpers (damping + response spring, exponential momentum projection, rubber-banding)
function project(initialVelocity, decelerationRate = 0.992) {
  return (initialVelocity / 1000) * decelerationRate / (1 - decelerationRate);
}

function rubberband(overshoot, dimension, constant = 0.55) {
  return (overshoot * dimension * constant) / (dimension + constant * Math.abs(overshoot));
}

function animateSpring({ from, to, velocity = 0, damping = 1.0, response = 0.34, onUpdate, onComplete }) {
  if (reducedMotionQuery.matches || response <= 0) {
    onUpdate(to, 0);
    onComplete?.();
    return { cancel() {}, state: () => ({ value: to, velocity: 0 }) };
  }
  const omega = (2 * Math.PI) / response;
  const stiffness = omega * omega;
  const dampingCoeff = 2 * damping * omega;
  let value = from;
  let vel = velocity;
  let lastTime = performance.now();
  let rafId = 0;
  let cancelled = false;

  function step(now) {
    if (cancelled) return;
    const frameDt = Math.min(0.032, (now - lastTime) / 1000);
    lastTime = now;
    const substeps = 4;
    const dt = frameDt / substeps;
    for (let i = 0; i < substeps; i++) {
      const accel = -stiffness * (value - to) - dampingCoeff * vel;
      vel += accel * dt;
      value += vel * dt;
    }
    onUpdate(value, vel);
    if (Math.abs(to - value) < 0.35 && Math.abs(vel) < 4) {
      onUpdate(to, 0);
      onComplete?.();
      return;
    }
    rafId = requestAnimationFrame(step);
  }
  rafId = requestAnimationFrame(step);
  return {
    cancel() {
      cancelled = true;
      cancelAnimationFrame(rafId);
    },
    state() {
      return { value, velocity: vel };
    },
  };
}

function photoFor(productId) {
  const file = photos[productId]?.file ?? "";
  if (file.startsWith("data:image/")) return file;
  return /^assets\/products\/[\w-]+\.webp$/.test(file) ? appUrl(file) : "";
}

function productPhoto(product, eager = false) {
  const file = photoFor(product.id);
  if (!file) {
    return '<span class="image-empty">' + icon("inventory_2") + "<span>Фото готовится</span></span>";
  }
  return '<img src="' + file + '" alt="' + escapeHTML(product.title) + '" loading="' + (eager ? "eager" : "lazy") + '">';
}

function subcategoryOf(product) {
  return product.subcategory.at(-1) ?? "";
}

function stockBadge(product) {
  if (product.available > 2) {
    return { cls: "", label: "В наличии" };
  }
  if (product.available > 0) {
    return { cls: " availability-badge--low", label: "Осталось " + product.available };
  }
  if (product.incoming > 0) {
    return { cls: "", label: "Ожидается" };
  }
  return { cls: " availability-badge--out", label: "Нет в наличии" };
}

function renderCategories() {
  const counts = new Map();
  for (const product of catalog) {
    counts.set(product.category, (counts.get(product.category) ?? 0) + 1);
  }

  const heroTabsEl = $("#hero-tabs");
  if (heroTabsEl) {
    const heroCats = [{ id: "", name: "Все" }, ...categories.slice(0, 4).filter(({ id }) => counts.has(id))];
    heroTabsEl.innerHTML = heroCats.map(({ id, name }) =>
      '<button type="button" class="hero__tab' + (id === view.category ? " is-active" : "") + '" data-category="' + id + '">' +
      escapeHTML(name) + "</button>"
    ).join("");
  }

  const categoryButtons = [{ id: "", name: "Все товары" }, ...categories.filter((entry) => counts.has(entry.id))];
  $("#category-filters").innerHTML = categoryButtons.map(({ id, name }) =>
    '<button class="category-filter" type="button" data-category="' + id + '" aria-pressed="' + (id === view.category) + '">' +
    "<span>" + escapeHTML(name) + "</span><small>" + (id ? counts.get(id) : catalog.length) + "</small></button>"
  ).join("");

  const stripEl = $("#category-strip");
  const alreadyVisible = stripEl.dataset.revealed === "1";
  stripEl.innerHTML = categories.slice(0, 6).filter(({ id }) => counts.has(id)).map(({ id, name, thumb }) => {
    const count = counts.get(id) ?? 0;
    const countLabel = count + " " + productWord[plural.select(count)];
    const symbol = thumb
      ? '<img class="category-tile__thumb" src="' + appUrl(thumb) + '" alt="" width="56" height="56">'
      : icon("inventory_2");
    return '<button class="category-tile' + (alreadyVisible || reducedMotionQuery.matches ? " is-visible" : "") + '" type="button" data-category="' + id + '" aria-pressed="' + (id === view.category) + '">' +
      '<span class="category-tile__copy"><span class="category-tile__label">' + escapeHTML(name) + '</span>' +
      '<span class="category-tile__count">' + countLabel + "</span></span>" +
      symbol + "</button>";
  }).join("");

  const subcategories = [...new Set(catalog.filter((p) => !view.category || p.category === view.category).map(subcategoryOf).filter(Boolean))];
  const showSubs = Boolean(view.category) && subcategories.length >= 2;
  $("#subcategory-field").hidden = !showSubs;
  if (showSubs) {
    const chips = ['<button type="button" class="filter-chip' + (!view.subcategory ? " is-active" : "") + '" data-subcategory="">Все типы</button>']
      .concat(subcategories.map((label) =>
        '<button type="button" class="filter-chip' + (view.subcategory === label ? " is-active" : "") + '" data-subcategory="' + escapeHTML(label) + '">' +
        escapeHTML(label) + "</button>"
      ));
    $("#subcategory").innerHTML = chips.join("");
  } else {
    $("#subcategory").innerHTML = "";
  }
}

function renderProduct(product, index) {
  const { id, title, details, priceKopecks, oldPriceKopecks, available } = product;
  const safeId = escapeHTML(id);
  const safeTitle = escapeHTML(title);
  const url = escapeHTML(appUrl("products/sku-" + encodeURIComponent(id) + "/"));
  const specs = details.slice(0, 2).map(escapeHTML).join(" · ");
  const badge = stockBadge(product);
  const hasOldPrice = Number.isInteger(oldPriceKopecks) && oldPriceKopecks > priceKopecks;
  const priceBlock = hasOldPrice
    ? '<span class="product-card__price-stack"><span class="product-card__old-price">' + money(oldPriceKopecks) +
      '</span><span class="product-card__price">' + money(priceKopecks) + "</span></span>"
    : '<span class="product-card__price">' + money(priceKopecks) + "</span>";

  return '<article class="product-card is-visible">' +
    '<a class="product-card__img-wrap" href="' + url + '" aria-label="Открыть ' + safeTitle + '">' +
    productPhoto(product, index < 4) + "</a>" +
    '<h3 class="product-card__title"><a href="' + url + '">' + safeTitle + "</a></h3>" +
    '<p class="product-card__desc">' + (specs || "&nbsp;") + "</p>" +
    '<div class="availability-badge' + badge.cls + '">' +
    '<span class="availability-dot" aria-hidden="true"></span>' +
    "<span>" + badge.label + "</span></div>" +
    '<button type="button" class="product-card__btn' + (available ? "" : " product-card__btn--out") + '" data-add="' + safeId + '" aria-label="' +
    (available ? "В корзину: " + safeTitle : "Нет в наличии: " + safeTitle) + '"' + (available ? "" : " disabled") + ">" +
    priceBlock +
    '<span class="product-card__action">' + (available ? "В корзину" : "Нет в наличии") + "</span>" +
    "</button></article>";
}

function renderResults() {
  const raw = clean($("#search").value.trim());
  const words = raw.split(/\s+/).filter(Boolean);
  const min = $("#price-min").valueAsNumber;
  const max = $("#price-max").valueAsNumber;
  const invalidPrice = Number.isFinite(min) && Number.isFinite(max) && min > max;
  $("#price-error").hidden = !invalidPrice;
  $("#price-max").setAttribute("aria-invalid", String(invalidPrice));

  const results = invalidPrice ? [] : catalog.filter((p) => {
    if (view.category && p.category !== view.category) return false;
    if (view.subcategory && subcategoryOf(p) !== view.subcategory) return false;
    if ($("#in-stock").checked && p.available === 0) return false;
    if (Number.isFinite(min) && p.priceKopecks < min * 100) return false;
    if (Number.isFinite(max) && p.priceKopecks > max * 100) return false;
    const searchable = clean([p.id, p.title, ...p.details, ...p.subcategory].join(" "));
    return words.every((word) => searchable.includes(word)) || (raw && compact(raw) && compact(searchable).includes(compact(raw)));
  });

  const sort = $("#sort").value;
  if (sort === "price-asc") results.sort((a, b) => a.priceKopecks - b.priceKopecks);
  if (sort === "price-desc") results.sort((a, b) => b.priceKopecks - a.priceKopecks);
  if (sort === "name") results.sort((a, b) => a.title.localeCompare(b.title, "ru"));

  const shown = Math.min(view.limit, results.length);
  $("#results-count").textContent = results.length
    ? "Показано: 1–" + shown + " из " + results.length + " " + productWord[plural.select(results.length)]
    : "0 товаров";
  $("#products").innerHTML = results.slice(0, view.limit).map(renderProduct).join("");
  $("#empty").hidden = results.length !== 0;
  $("#load-more").hidden = view.limit >= results.length;
}

function refresh() {
  view.limit = pageSize;
  renderResults();
}

function setCategory(id) {
  view.category = id;
  view.subcategory = "";
  renderCategories();
  refresh();
}

function reset() {
  $("#search").value = "";
  $("#price-min").value = "";
  $("#price-max").value = "";
  $("#in-stock").checked = false;
  $("#sort").value = "default";
  setCategory("");
}

function revealCatalog() {
  const section = $("#catalog");
  if (section) section.scrollIntoView({ block: "start" });
  else window.location.assign(appUrl("#catalog"));
}

function notify(text) {
  const toast = $("#toast");
  clearTimeout(toastTimer);
  toast.hidden = false;
  toast.textContent = text;
  toastTimer = setTimeout(() => {
    toast.hidden = true;
  }, 2600);
}

function loadCart() {
  try {
    const items = JSON.parse(localStorage.getItem(cartKey) ?? "[]");
    for (const [id, amount] of items) {
      const product = byId.get(id);
      if (product && product.available && Number.isInteger(amount) && amount > 0) {
        browserCart.set(id, Math.min(amount, product.available));
      }
    }
  } catch {
    browserCart.clear();
  }
  updateCartBadge();
}

function updateCartBadge() {
  const count = [...browserCart.values()].reduce((total, current) => total + current, 0);
  const badge = $("#cart-count");
  badge.textContent = count;
  badge.hidden = count === 0;
  $("#open-cart").setAttribute("aria-label", count ? "Корзина, " + count + " " + productWord[plural.select(count)] : "Корзина");
}

function persistCart() {
  try {
    localStorage.setItem(cartKey, JSON.stringify([...browserCart]));
  } catch {
    // The cart still works for the current visit when storage is unavailable.
  }
  updateCartBadge();
}

function nudgeElement(el) {
  if (!el || reducedMotionQuery.matches) return;
  animateSpring({
    from: 6,
    to: 0,
    velocity: -120,
    damping: 0.55,
    response: 0.25,
    onUpdate: (x) => {
      el.style.transform = `translate3d(${x.toFixed(2)}px, 0, 0)`;
    },
    onComplete: () => {
      el.style.transform = "";
    },
  });
}

function changeQuantity(id, delta, sourceBtn) {
  const product = byId.get(id);
  if (!product) return false;
  const quantity = (browserCart.get(id) ?? 0) + delta;
  if (quantity > product.available) {
    notify("Больше товара сейчас нет в наличии");
    nudgeElement(sourceBtn?.closest(".quantity"));
    return false;
  }
  if (quantity <= 0) browserCart.delete(id);
  else browserCart.set(id, quantity);
  persistCart();
  return true;
}

function calculateCartTotals(subtotalKopecks, { promoCode = activePromoCode, payment = "card", deliveryKopecks = null } = {}) {
  let promoDiscount = 0;
  const promo = PROMO_CODES[promoCode];
  if (promo) {
    promoDiscount = promo.type === "percent"
      ? Math.round((subtotalKopecks * promo.value) / 100)
      : Math.min(subtotalKopecks, promo.value);
  }
  const afterPromo = Math.max(0, subtotalKopecks - promoDiscount);
  const paymentDiscount = (payment === "sbp" || payment === "cash")
    ? Math.round((afterPromo * PAYMENT_DISCOUNT_PERCENT) / 100)
    : 0;
  const goodsTotal = Math.max(0, afterPromo - paymentDiscount);
  const grandTotal = deliveryKopecks !== null ? goodsTotal + deliveryKopecks : goodsTotal;
  return { subtotalKopecks, promoDiscount, paymentDiscount, goodsTotal, deliveryKopecks, grandTotal };
}

function renderBreakdownHTML(totals, { payment = "card", deliveryLabel = "" } = {}) {
  const rows = ['<div class="cart-breakdown__row"><span>Товары</span><span>' + money(totals.subtotalKopecks) + "</span></div>"];
  if (totals.promoDiscount > 0) {
    rows.push('<div class="cart-breakdown__row cart-breakdown__row--discount"><span>Промокод ' + escapeHTML(activePromoCode) +
      "</span><span>−" + money(totals.promoDiscount) + "</span></div>");
  }
  if (totals.paymentDiscount > 0) {
    const label = payment === "sbp" ? "Скидка за оплату по СБП (−3%)" : "Скидка за наличный расчёт (−3%)";
    rows.push('<div class="cart-breakdown__row cart-breakdown__row--discount"><span>' + label +
      "</span><span>−" + money(totals.paymentDiscount) + "</span></div>");
  }
  if (deliveryLabel) {
    rows.push('<div class="cart-breakdown__row"><span>Доставка</span><span>' + deliveryLabel + "</span></div>");
  }
  rows.push('<div class="cart-breakdown__row cart-breakdown__row--total"><span>Итого</span><strong class="amount">' +
    money(totals.grandTotal) + "</strong></div>");
  return '<div class="cart-breakdown" id="cart-breakdown">' + rows.join("") + "</div>";
}

function renderCart(focusSelector) {
  const target = $("#cart-content");
  const lines = [...browserCart].map(([id, quantity]) => ({ product: byId.get(id), quantity }));
  if (!lines.length) {
    activePromoCode = "";
    target.innerHTML = '<p class="checkout-note">В корзине пока нет товаров.</p>';
    if (focusSelector) $("#cart-dialog .icon-button").focus();
    return;
  }
  const rows = lines.map(({ product, quantity }) => {
    const id = escapeHTML(product.id);
    const name = escapeHTML(product.title);
    return '<li class="cart-row"><div><p class="cart-item">' + name + '</p><p class="checkout-note">' +
      money(product.priceKopecks) + " за шт.</p></div>" +
      '<div class="quantity"><button type="button" class="icon-button" aria-label="Уменьшить количество: ' + name +
      '" data-minus="' + id + '">' + icon("remove") + '</button><span aria-label="Количество">' + quantity + "</span>" +
      '<button type="button" class="icon-button" aria-label="Увеличить количество: ' + name + '" data-plus="' + id + '"' +
      (quantity >= product.available ? " disabled" : "") + ">" + icon("add") + "</button></div></li>";
  }).join("");
  const subtotal = lines.reduce((total, row) => total + row.product.priceKopecks * row.quantity, 0);
  const totals = calculateCartTotals(subtotal, { promoCode: activePromoCode, payment: "card" });
  const promoApplied = Boolean(PROMO_CODES[activePromoCode]);
  const promoHTML = '<div class="promo-box"><div class="promo-row">' +
    '<input type="text" id="promo-input" placeholder="Промокод (например, SKIDKA5)" value="' + escapeHTML(activePromoCode) + '" maxlength="24">' +
    '<button type="button" class="button outline" id="apply-promo">' + (promoApplied ? "Сбросить" : "Применить") + "</button></div>" +
    '<p class="promo-status" id="promo-status"' + (promoApplied ? "" : " hidden") + '>' +
    (promoApplied ? "Промокод " + escapeHTML(activePromoCode) + " применён (" + PROMO_CODES[activePromoCode].label + ")." : "") + "</p>" +
    '<p class="promo-hint">Демо-промокоды: SKIDKA5 (−5%), PROMO1000 (−1 000 ₽)</p></div>';
  target.innerHTML = '<ul class="cart-lines">' + rows + "</ul>" + promoHTML +
    renderBreakdownHTML(totals) +
    '<button class="button dark" type="button" id="start-checkout">Оформить заказ</button>';
  $("#apply-promo")?.addEventListener("click", () => {
    const input = $("#promo-input");
    const status = $("#promo-status");
    if (PROMO_CODES[activePromoCode]) {
      activePromoCode = "";
      renderCart("#promo-input");
      return;
    }
    const candidate = input.value.trim().toUpperCase();
    if (!candidate) return;
    if (PROMO_CODES[candidate]) {
      activePromoCode = candidate;
      renderCart("#start-checkout");
    } else {
      status.hidden = false;
      status.classList.add("promo-status--error");
      status.textContent = "Промокод не найден. Попробуйте SKIDKA5 или PROMO1000.";
    }
  });
  if (focusSelector) (target.querySelector(focusSelector + ":not(:disabled)") ?? $("#start-checkout")).focus();
}

function computeDelivery(zone, rawDistance = "") {
  if (zone === "city") {
    return { zone: "city", distanceKm: null, priceKopecks: DELIVERY_TARIFF.cityRubles * 100 };
  }
  if (zone === "remote") {
    return { zone: "remote", distanceKm: null, priceKopecks: DELIVERY_TARIFF.remoteRubles * 100 };
  }
  const normalized = String(rawDistance ?? "").trim().replace(",", ".");
  const distance = Number(normalized);
  if (!normalized || !Number.isFinite(distance) || distance < 0 || distance > DELIVERY_TARIFF.maxKm) {
    throw new Error("Укажите расстояние в одну сторону от 0 до " + DELIVERY_TARIFF.maxKm + " км.");
  }
  const billableOneWay = Math.ceil(distance);
  const multiplier = DELIVERY_TARIFF.roundTrip ? 2 : 1;
  return {
    zone: "suburb",
    distanceKm: distance,
    billableKm: billableOneWay * multiplier,
    priceKopecks: 100 * (DELIVERY_TARIFF.baseRubles + DELIVERY_TARIFF.perKmRubles * billableOneWay * multiplier),
  };
}

function readLocalJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function createLocalDemoOrder(payload) {
  const lines = payload.items.map(({ id, quantity }) => {
    const product = byId.get(id);
    if (!product || quantity > product.available) {
      throw new Error("Изменилось наличие позиции «" + (product?.title ?? id) + "». Обновите корзину.");
    }
    return { id, title: product.title, unitPriceKopecks: product.priceKopecks, quantity };
  });
  const subtotal = lines.reduce((sum, line) => sum + line.unitPriceKopecks * line.quantity, 0);
  const deliveryKopecks = payload.fulfillment === "pickup" ? 0 : (payload.deliveryKopecks ?? null);
  const totals = calculateCartTotals(subtotal, {
    promoCode: payload.promoCode ?? "",
    payment: payload.payment ?? "card",
    deliveryKopecks,
  });
  const number = crypto.randomUUID().replaceAll("-", "").slice(0, 12).toUpperCase();
  const order = {
    number,
    createdAt: new Date().toISOString(),
    status: "new",
    name: payload.name,
    phone: payload.phone,
    address: payload.address,
    fulfillment: payload.fulfillment,
    payment: payload.payment ?? "card",
    promoCode: payload.promoCode ?? "",
    items: lines,
    subtotalKopecks: totals.goodsTotal,
    distanceKm: payload.distanceKm ?? null,
    deliveryKopecks,
    totalKopecks: deliveryKopecks !== null ? totals.grandTotal : null,
    nextStatuses: ["new", "confirmed", "cancelled"],
  };
  const existing = readLocalJson(DEMO_ORDERS_KEY, []);
  localStorage.setItem(DEMO_ORDERS_KEY, JSON.stringify([order, ...existing]));
  return { number, status: "new" };
}

async function submitOrder(payload) {
  const response = await fetch(appUrl("api/orders"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const contentType = response.headers.get("content-type") ?? "";
  if (response.status === 404 || response.status === 405 || !contentType.includes("application/json")) {
    return createLocalDemoOrder(payload);
  }
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Не удалось отправить заказ.");
  return result;
}

function startCheckout() {
  $("#start-checkout").hidden = true;
  const promoBox = $(".promo-box");
  if (promoBox) promoBox.hidden = true;
  for (const controls of document.querySelectorAll(".cart-row .quantity")) controls.hidden = true;
  const pickupOptions = PICKUP_POINTS.map((addr) =>
    '<option value="' + escapeHTML(addr) + '">' + escapeHTML(addr) + "</option>"
  ).join("");
  $("#cart-content").insertAdjacentHTML("beforeend",
    '<form id="checkout" class="checkout-form">' +
    '<fieldset><legend>Как получить заказ</legend>' +
    '<div class="choices"><label class="choice"><input type="radio" name="fulfillment" value="pickup" checked> Самовывоз (бесплатно)</label>' +
    '<label class="choice"><input type="radio" name="fulfillment" value="delivery"> Доставка</label></div></fieldset>' +
    '<label class="order-field" id="pickup-field">Пункт самовывоза<select name="pickupPoint">' + pickupOptions + "</select></label>" +
    '<label class="order-field" id="zone-field" hidden>Зона доставки<select name="zone">' +
    '<option value="city">По Красноярску до подъезда — 1 200 ₽</option>' +
    '<option value="remote">Удалённый район — 1 500 ₽</option>' +
    '<option value="suburb">За город — 850 ₽ + 35 ₽/км (в обе стороны)</option>' +
    "</select></label>" +
    '<label class="order-field" id="suburb-km-field" hidden>Расстояние за город, км (в одну сторону)<input name="distanceKm" type="number" min="0" max="100" step="0.1" placeholder="Например, 15"></label>' +
    '<label class="order-field" id="address-field" hidden>Адрес доставки<input name="address" autocomplete="street-address" maxlength="180" placeholder="Красноярск, улица, дом"></label>' +
    '<fieldset><legend>Способ оплаты</legend>' +
    '<div class="choices">' +
    '<label class="choice"><input type="radio" name="payment" value="sbp" checked> По СБП / QR <span class="choice-badge">−3%</span></label>' +
    '<label class="choice"><input type="radio" name="payment" value="cash"> Наличными <span class="choice-badge">−3%</span></label>' +
    '<label class="choice"><input type="radio" name="payment" value="card"> Картой на сайте</label>' +
    "</div></fieldset>" +
    '<label class="order-field">Имя<input name="name" autocomplete="given-name" required maxlength="70"></label>' +
    '<label class="order-field">Телефон<input name="phone" type="tel" autocomplete="tel" required minlength="7" maxlength="22" placeholder="+7 900 000-00-00"></label>' +
    '<label class="consent-row"><input type="checkbox" name="consent" required checked><span>Согласен с <a href="' + appUrl("offer.html") + '" target="_blank" rel="noopener">офертой</a> и <a href="' + appUrl("privacy.html") + '" target="_blank" rel="noopener">политикой конфиденциальности</a></span></label>' +
    '<p class="checkout-note" id="checkout-delivery" hidden>Доставка до подъезда. Подъём на этаж и грузчики оплачиваются отдельно. Итоговую сумму подтвердит менеджер по звонку.</p>' +
    '<p class="field-error" id="checkout-error" role="alert" hidden></p>' +
    '<div class="checkout-actions"><button class="button outline" type="button" id="back-to-cart">К корзине</button>' +
    '<button class="button dark" type="submit">Отправить заказ</button></div></form>');
  const form = $("#checkout");
  const requestId = crypto.randomUUID();
  const submit = form.querySelector('[type="submit"]');
  form.querySelector('input[name="fulfillment"]').focus();

  function syncCheckoutSummary() {
    const lines = [...browserCart].map(([id, quantity]) => ({ id, quantity }));
    const subtotal = lines.reduce((total, { id, quantity }) => total + byId.get(id).priceKopecks * quantity, 0);
    const delivery = form.elements.fulfillment.value === "delivery";
    const zone = form.elements.zone.value;
    const payment = form.elements.payment.value;
    $("#pickup-field").hidden = delivery;
    $("#zone-field").hidden = !delivery;
    $("#suburb-km-field").hidden = !delivery || zone !== "suburb";
    $("#address-field").hidden = !delivery;
    $("#checkout-delivery").hidden = !delivery;
    form.elements.address.required = delivery;

    let deliveryKopecks = 0;
    let deliveryLabel = "Бесплатно (самовывоз)";
    if (delivery) {
      if (zone === "city") {
        deliveryKopecks = DELIVERY_TARIFF.cityRubles * 100;
        deliveryLabel = money(deliveryKopecks) + " (до подъезда)";
      } else if (zone === "remote") {
        deliveryKopecks = DELIVERY_TARIFF.remoteRubles * 100;
        deliveryLabel = money(deliveryKopecks) + " (удалённый район)";
      } else {
        const rawKm = form.elements.distanceKm.value;
        if (rawKm !== "") {
          try {
            const est = computeDelivery("suburb", rawKm);
            deliveryKopecks = est.priceKopecks;
            deliveryLabel = money(deliveryKopecks) + " (ориентир)";
          } catch {
            deliveryKopecks = null;
            deliveryLabel = "уточнит менеджер";
          }
        } else {
          deliveryKopecks = null;
          deliveryLabel = "от 850 ₽ + 35 ₽/км (туда и обратно)";
        }
      }
    }
    const totals = calculateCartTotals(subtotal, { promoCode: activePromoCode, payment, deliveryKopecks });
    const oldBreakdown = $("#cart-breakdown");
    if (oldBreakdown) oldBreakdown.outerHTML = renderBreakdownHTML(totals, { payment, deliveryLabel });
    return { subtotal, deliveryKopecks, payment, zone, delivery };
  }

  form.addEventListener("change", syncCheckoutSummary);
  form.addEventListener("input", syncCheckoutSummary);
  syncCheckoutSummary();

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!browserCart.size || submit.disabled) return;
    const name = form.elements.name;
    const address = form.elements.address;
    const phone = form.elements.phone;
    if (!name.value.trim() || (address.required && !address.value.trim()) || phone.value.replace(/\D/g, "").length < 7) {
      const targetField = !name.value.trim() ? name : (address.required && !address.value.trim() ? address : phone);
      targetField.setCustomValidity(targetField === phone ? "Введите номер телефона." : "Заполните поле.");
      targetField.reportValidity();
      targetField.addEventListener("input", () => targetField.setCustomValidity(""), { once: true });
      return;
    }
    const error = $("#checkout-error");
    const state = syncCheckoutSummary();
    const lines = [...browserCart].map(([id, quantity]) => ({ id, quantity }));
    const addressValue = state.delivery
      ? address.value.trim()
      : form.elements.pickupPoint.value;
    const payload = {
      requestId,
      items: lines,
      subtotalKopecks: state.subtotal,
      name: name.value.trim(),
      phone: phone.value.trim(),
      fulfillment: form.elements.fulfillment.value,
      address: addressValue,
      payment: state.payment,
      promoCode: activePromoCode,
      deliveryZone: state.delivery ? state.zone : "pickup",
      distanceKm: state.delivery && state.zone === "suburb" && form.elements.distanceKm.value !== ""
        ? Number(form.elements.distanceKm.value.replace(",", "."))
        : null,
      deliveryKopecks: state.deliveryKopecks,
    };
    error.hidden = true;
    for (const control of form.elements) control.disabled = true;
    submit.textContent = "Отправляем…";
    try {
      const result = await submitOrder(payload);
      browserCart.clear();
      activePromoCode = "";
      persistCart();
      $("#cart-content").innerHTML = '<p class="order-result" role="status"><strong>Заказ № ' + escapeHTML(result.number) +
        " принят.</strong><br>Менеджер свяжется с вами по телефону для подтверждения наличия и итоговой суммы.</p>" +
        '<button type="button" class="button dark" id="finish-order">Вернуться в каталог</button>';
      if ($("#cart-dialog").open) $("#finish-order").focus();
    } catch (failure) {
      error.hidden = false;
      error.textContent = failure instanceof TypeError ? "Нет связи с магазином. Попробуйте ещё раз." : failure.message;
      for (const control of form.elements) control.disabled = false;
      submit.textContent = "Отправить заказ";
    }
  });
}

// Interruptible spring-animated & 1:1 draggable cart sheet (Apple Design §2-§6, §9)
function setupCartSheet() {
  const dialog = $("#cart-dialog");
  const grabber = $("#cart-grabber");
  if (!dialog) return null;

  let activeSpring = null;
  let currentY = 0;
  let drag = null;

  function applyOffset(y) {
    currentY = y;
    const progress = Math.max(0, Math.min(1, y / 280));
    dialog.style.transform = y === 0 ? "" : `translate3d(0, ${y.toFixed(1)}px, 0)`;
    dialog.style.opacity = y > 0 ? String(Math.max(0.2, 1 - progress * 0.6)) : "";
  }

  function openSheet() {
    if (activeSpring) {
      activeSpring.cancel();
      activeSpring = null;
    }
    if (!dialog.open) dialog.showModal();
    const startY = reducedMotionQuery.matches ? 0 : 36;
    applyOffset(startY);
    activeSpring = animateSpring({
      from: startY,
      to: 0,
      damping: 1.0,
      response: 0.34,
      onUpdate: (y) => applyOffset(y),
      onComplete: () => {
        activeSpring = null;
        applyOffset(0);
      },
    });
  }

  function closeWithSpring(velocity = 0) {
    if (activeSpring) activeSpring.cancel();
    if (reducedMotionQuery.matches) {
      applyOffset(0);
      dialog.close();
      return;
    }
    const target = Math.max(240, dialog.getBoundingClientRect().height * 0.6);
    activeSpring = animateSpring({
      from: currentY,
      to: target,
      velocity,
      damping: 1.0,
      response: 0.28,
      onUpdate: (y) => applyOffset(y),
      onComplete: () => {
        activeSpring = null;
        applyOffset(0);
        if (dialog.open) dialog.close();
      },
    });
  }

  if (grabber) {
    grabber.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 && e.pointerType === "mouse") return;
      grabber.setPointerCapture(e.pointerId);
      const startVel = activeSpring ? activeSpring.state().velocity : 0;
      if (activeSpring) {
        activeSpring.cancel();
        activeSpring = null;
      }
      drag = {
        pointerId: e.pointerId,
        startClientY: e.clientY,
        baseOffset: currentY,
        samples: [{ y: currentY, t: performance.now() }],
        initialVel: startVel,
      };
    });

    grabber.addEventListener("pointermove", (e) => {
      if (!drag || e.pointerId !== drag.pointerId) return;
      const rawY = drag.baseOffset + (e.clientY - drag.startClientY);
      const mapped = rawY < 0 ? rubberband(rawY, 260, 0.55) : rawY;
      const now = performance.now();
      drag.samples.push({ y: mapped, t: now });
      while (drag.samples.length > 2 && now - drag.samples[0].t > 90) {
        drag.samples.shift();
      }
      applyOffset(mapped);
    });

    function endDrag(e) {
      if (!drag || e.pointerId !== drag.pointerId) return;
      const samples = drag.samples;
      let releaseVelocity = 0;
      if (samples.length >= 2) {
        const first = samples[0];
        const last = samples[samples.length - 1];
        const dt = (last.t - first.t) / 1000;
        if (dt > 0.005) releaseVelocity = (last.y - first.y) / dt;
      }
      drag = null;
      const projected = currentY + project(releaseVelocity, 0.992);
      if (projected > 110 || releaseVelocity > 700) {
        closeWithSpring(releaseVelocity);
      } else {
        activeSpring = animateSpring({
          from: currentY,
          to: 0,
          velocity: releaseVelocity,
          damping: 0.84,
          response: 0.32,
          onUpdate: (y) => applyOffset(y),
          onComplete: () => {
            activeSpring = null;
            applyOffset(0);
          },
        });
      }
    }

    grabber.addEventListener("pointerup", endDrag);
    grabber.addEventListener("pointercancel", endDrag);
  }

  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) closeWithSpring(0);
  });

  return { open: openSheet, close: () => closeWithSpring(0) };
}

function setupMotion() {
  const header = $("#site-header");
  if (header) {
    const syncHeader = () => header.setAttribute("data-scrolled", String(window.scrollY > 8));
    window.addEventListener("scroll", syncHeader, { passive: true });
    syncHeader();
  }

  const line1 = document.querySelector('[data-hero-line="1"]');
  const line2 = document.querySelector('[data-hero-line="2"]');
  const photo1 = document.querySelector('[data-hero-photo="1"]');
  const photo2 = document.querySelector('[data-hero-photo="2"]');

  if (reducedMotionQuery.matches) {
    for (const el of [line1, line2, photo1, photo2]) el?.classList.add("is-visible");
  } else {
    requestAnimationFrame(() => {
      line1?.classList.add("is-visible");
      photo1?.classList.add("is-visible");
      setTimeout(() => line2?.classList.add("is-visible"), 80);
      setTimeout(() => photo2?.classList.add("is-visible"), 140);
    });
  }

  const stripEl = $("#category-strip");
  const revealTargets = [stripEl, $("#filter-rail"), $("#delivery"), $("#callBlock")].filter(Boolean);
  if (!reducedMotionQuery.matches && "IntersectionObserver" in window) {
    const observer = new IntersectionObserver((entries, obs) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const target = entry.target;
        if (target === stripEl) {
          stripEl.dataset.revealed = "1";
          target.querySelectorAll(".category-tile").forEach((tile, index) => {
            setTimeout(() => tile.classList.add("is-visible"), index * 50);
          });
        } else {
          target.classList.add("is-visible");
        }
        obs.unobserve(target);
      }
    }, { threshold: 0.08 });
    for (const el of revealTargets) observer.observe(el);
  } else {
    if (stripEl) stripEl.dataset.revealed = "1";
    for (const el of revealTargets) el.classList.add("is-visible");
    document.querySelectorAll(".category-tile").forEach((tile) => tile.classList.add("is-visible"));
  }
}

let cartSheet;

document.addEventListener("click", (event) => {
  const button = event.target.closest("button");
  if (!button) return;
  const { category, subcategory, add, plus, minus } = button.dataset;
  if (category !== undefined) {
    setCategory(category);
    if (button.classList.contains("category-tile") || button.classList.contains("hero__tab")) {
      revealCatalog();
    } else {
      $("#category-filters")?.querySelector('[data-category="' + category + '"]')?.focus({ preventScroll: true });
    }
  }
  if (subcategory !== undefined) {
    view.subcategory = subcategory;
    renderCategories();
    refresh();
  }
  if (add && changeQuantity(add, 1, button)) notify("Товар добавлен в корзину");
  if (plus && changeQuantity(plus, 1, button)) renderCart('[data-plus="' + CSS.escape(plus) + '"]');
  if (minus && changeQuantity(minus, -1, button)) renderCart('[data-minus="' + CSS.escape(minus) + '"]');
  if (button.id === "start-checkout") startCheckout();
  if (button.id === "back-to-cart") { renderCart(); $("#start-checkout").focus(); }
  if (button.id === "finish-order") {
    cartSheet ? cartSheet.close() : $("#cart-dialog").close();
    revealCatalog();
  }
});

function openCartModal() {
  if (!$("#checkout button[type='submit']:disabled")) renderCart();
  cartSheet ? cartSheet.open() : $("#cart-dialog").showModal();
}

$("#open-cart")?.addEventListener("click", openCartModal);
$("#cta-open-cart")?.addEventListener("click", openCartModal);

function setupDeliveryEstimate() {
  const form = $("#delivery-estimate");
  const result = $("#delivery-result");
  const zoneSelect = $("#delivery-zone");
  const distField = $("#delivery-distance-field");
  if (!form || !result || !zoneSelect) return;

  function syncZone() {
    const isSuburb = zoneSelect.value === "suburb";
    if (distField) distField.hidden = !isSuburb;
    if (form.elements.distance) form.elements.distance.required = isSuburb;
    result.hidden = true;
  }
  zoneSelect.addEventListener("change", syncZone);
  syncZone();

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = form.querySelector('[type="submit"]');
    button.disabled = true;
    result.hidden = false;
    result.textContent = "Рассчитываем…";
    try {
      const zone = zoneSelect.value;
      const distance = form.elements.distance?.value ?? "";
      const query = new URLSearchParams(zone === "suburb" ? { zone, distance } : { zone });
      const response = await fetch(appUrl("api/delivery?" + query));
      const contentType = response.headers.get("content-type") ?? "";
      let estimate;
      if (response.status === 404 || response.status === 405 || !contentType.includes("application/json")) {
        estimate = computeDelivery(zone, distance);
      } else {
        estimate = await response.json();
        if (!response.ok) throw new Error(estimate.error);
      }
      result.textContent = "Ориентир до подъезда: " + money(estimate.priceKopecks) +
        ". Подъём и грузчики оплачиваются отдельно, подтверждение звонком менеджера.";
    } catch (error) {
      result.textContent = error.message || "Расчёт недоступен. Попробуйте ещё раз.";
    } finally {
      button.disabled = false;
    }
  });
}

function setupCatalog() {
  const parameters = new URLSearchParams(window.location.search);
  const category = parameters.get("category");
  if (categories.some(({ id }) => id === category)) view.category = category;
  $("#search").value = parameters.get("q") ?? "";
  $("#search-form").addEventListener("submit", (event) => { event.preventDefault(); refresh(); revealCatalog(); });
  $("#search").addEventListener("input", refresh);
  for (const selector of ["#sort", "#in-stock"]) $(selector).addEventListener("change", refresh);
  for (const selector of ["#price-min", "#price-max"]) $(selector).addEventListener("input", refresh);
  for (const selector of ["#reset-filters", "#empty-reset"]) $(selector).addEventListener("click", reset);
  $("#load-more").addEventListener("click", () => { view.limit += pageSize; renderResults(); });
  $("#filter-toggle")?.addEventListener("click", (event) => {
    const open = $("#filters").classList.toggle("open");
    event.currentTarget.setAttribute("aria-expanded", String(open));
  });
  $("#filter-close")?.addEventListener("click", () => {
    $("#filters").classList.remove("open");
    $("#filter-toggle")?.setAttribute("aria-expanded", "false");
  });
  renderCategories();
  renderResults();
  if (window.location.hash === "#catalog" && parameters.size) revealCatalog();
}

async function initialize() {
  cartSheet = setupCartSheet();
  setupMotion();
  const [catalogResponse, photoResponse, deliveryProbe] = await Promise.all([
    fetch(appUrl("data/catalog.json"), { cache: "no-store" }),
    fetch(appUrl("data/photos.json"), { cache: "no-store" }),
    fetch(appUrl("api/delivery")).catch(() => null),
  ]);
  if (!catalogResponse.ok) throw new Error("Catalog HTTP " + catalogResponse.status);
  const payload = await catalogResponse.json();
  if (photoResponse.ok) photos = await photoResponse.json();
  const isStaticHost = !deliveryProbe || deliveryProbe.status === 404 || deliveryProbe.status === 405 ||
    !(deliveryProbe.headers.get("content-type") ?? "").includes("application/json");
  if (isStaticHost) {
    const productOverrides = readLocalJson(DEMO_CATALOG_KEY, {});
    for (const item of payload.products) {
      if (productOverrides[item.id]) Object.assign(item, productOverrides[item.id]);
    }
    const photoOverrides = readLocalJson(DEMO_PHOTO_KEY, {});
    for (const [id, value] of Object.entries(photoOverrides)) photos[id] = value;
  }
  const featuredRanks = new Map(featured.map((id, rank) => [id, rank]));
  catalog = payload.products.sort((a, b) => (featuredRanks.get(a.id) ?? 100) - (featuredRanks.get(b.id) ?? 100));
  byId = new Map(catalog.map((p) => [p.id, p]));
  const date = new Intl.DateTimeFormat("ru-RU", { timeZone: "UTC" }).format(new Date(payload.asOf));
  $("#snapshot").textContent = "Techno Express · прайс от " + date;
  loadCart();
  if ($("#catalog")) {
    setupCatalog();
    setupDeliveryEstimate();
  }
  const purchase = $("#product-buy");
  if (purchase) purchase.disabled = !byId.get(purchase.dataset.add)?.available;
}

initialize().catch((error) => {
  console.error(error);
  const results = $("#results-count");
  if (results) results.textContent = "Каталог не загрузился. Обновите страницу.";
  else $("#cart-content").textContent = "Корзина недоступна. Обновите страницу.";
});
