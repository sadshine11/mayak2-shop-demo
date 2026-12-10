const $ = (selector) => document.querySelector(selector);
const sections = ["products", "import", "orders"];
const statuses = { new: "Новый", confirmed: "Подтверждён", completed: "Выполнен", cancelled: "Отменён" };
const formatMoney = new Intl.NumberFormat("ru-RU", { style: "currency", currency: "RUB", maximumFractionDigits: 2, minimumFractionDigits: 0 });
const dateTime = new Intl.DateTimeFormat("ru-RU", { dateStyle: "short", timeStyle: "short" });
let snapshot;
let draft;
let editor;

const h = (value) => String(value).replace(/[&<>"']/g, (character) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
})[character]);
const money = (value) => formatMoney.format(value / 100);
const productURL = (code) => "/products/sku-" + encodeURIComponent(code) + "/";

function photoURL(code) {
  const file = snapshot.photos[code]?.file;
  return /^assets\/products\/[\w-]+\.webp$/.test(file ?? "") ? "/" + file : "";
}

function message(target, text, error = false) {
  target.textContent = text;
  target.hidden = !text;
  target.classList.toggle("admin-error", error);
}

async function api(path, options) {
  const response = await fetch(path, { cache: "no-store", ...options });
  if (response.status === 401 || response.status === 403) throw new Error("Проверьте доступ к админке и обновите страницу.");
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
    return '<li><div class="admin-product-label">' +
      (photo ? '<img src="' + photo + '" loading="lazy" alt="">' : '<span class="admin-product-empty"></span>') +
      '<div><a href="' + h(productURL(product.id)) + '">' + h(product.title) + '</a><small>SKU ' + h(product.id) +
      '</small></div></div><span class="admin-price">' + money(product.priceKopecks) + '</span><span>' + stockCell(product) +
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
  return '<details class="admin-order" data-order="' + number + '"' + (isOpen ? ' open' : '') + '><summary><span><strong>№ ' +
    number + '</strong><span class="order-meta">' + dateTime.format(new Date(order.createdAt)) +
    '</span></span><span><span class="order-tag order-tag--' + h(order.status) + '">' + status + '</span><span class="order-meta">' +
    (delivery ? 'Доставка' : 'Самовывоз') + '</span></span></summary><div class="order-body"><div><strong>' +
    h(order.name) + '</strong> · ' + h(order.phone) + (delivery ? '<br>' + h(order.address) : '') +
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
  snapshot = await api("/api/admin/snapshot");
  renderProducts();
  renderOrders();
  const { baseRubles, perKmRubles, maxKm } = snapshot.delivery;
  $("#delivery-admin-tariff").textContent = baseRubles + " ₽ + " + perKmRubles +
    " ₽ за начатый километр от склада, до " + maxKm + " км.";
}

async function refreshWithFeedback() {
  try {
    await refreshData();
    message($("#admin-feedback"), "");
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
  const { title, price, available, incoming, details } = form.elements;
  submit.disabled = true;
  try {
    await postJson("/api/admin/product?" + new URLSearchParams({ sku: current.id }), {
      revision: current.revision, title: title.value, details: details.value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean),
      priceKopecks: Math.round(price.valueAsNumber * 100), available: available.valueAsNumber, incoming: incoming.valueAsNumber,
    });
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
    const result = await api("/api/admin/photo?" + new URLSearchParams({ sku: current.id }), { method: "POST", body: file });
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
    const report = await api("/api/admin/import", { method: "POST", body: file });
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
    await api("/api/admin/import?" + query, { method: "POST", headers: { "X-Catalog-Revision": revision }, body: file });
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
    const updated = await postJson("/api/admin/order?" + new URLSearchParams({ number }), {
      status: form.elements.status.value, distanceKm: form.elements.distance?.value ?? "",
    });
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
