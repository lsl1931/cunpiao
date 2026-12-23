(() => {
  "use strict";

  const csrfToken = document.querySelector('meta[name="csrf-token"]').content;
  const BUTTERFLY = "/assets/stickers/butterfly-mark.svg";
  const MAX_PRICE_NAME = 40;
  const MAX_PRICE_TEXT = 30;
  const MAX_PRICE_NOTE = 80;
  const MAX_IMAGE_BYTES = 3 * 1024 * 1024;
  const PAYMENT_PROVIDERS = [
    { id: "wechat", label: "微信支付", short: "微信" },
    { id: "alipay", label: "支付宝", short: "支付宝" },
  ];
  const ALLOWED_IMAGE_TYPES = {
    "image/png": "PNG",
    "image/jpeg": "JPEG",
    "image/webp": "WebP",
  };
  const dateFormatter = new Intl.DateTimeFormat("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });

  const addPriceButton = document.getElementById("add-price-button");
  const priceListRegion = document.getElementById("price-list-region");
  const priceCount = document.getElementById("price-count");
  const logoutButton = document.getElementById("logout-button");
  const toastRegion = document.getElementById("toast-region");

  const priceDialog = document.getElementById("price-dialog");
  const priceForm = document.getElementById("price-form");
  const priceDialogTitle = document.getElementById("price-dialog-title");
  const priceDialogClose = document.getElementById("price-dialog-close");
  const priceCancel = document.getElementById("price-cancel");
  const priceSave = document.getElementById("price-save");
  const priceSaveLabel = priceSave.querySelector(".save-label");
  const priceName = document.getElementById("price-name");
  const priceAmount = document.getElementById("price-amount");
  const priceNote = document.getElementById("price-note");
  const priceFormError = document.getElementById("price-form-error");
  const priceFields = {
    name: {
      field: document.getElementById("price-name-field"),
      input: priceName,
      error: document.getElementById("price-name-error"),
    },
    price: {
      field: document.getElementById("price-amount-field"),
      input: priceAmount,
      error: document.getElementById("price-amount-error"),
    },
    note: {
      field: document.getElementById("price-note-field"),
      input: priceNote,
      error: document.getElementById("price-note-error"),
    },
  };

  const removeDialog = document.getElementById("remove-dialog");
  const removeTitle = document.getElementById("remove-dialog-title");
  const removeCopy = document.getElementById("remove-dialog-copy");
  const removeClose = document.getElementById("remove-dialog-close");
  const removeCancel = document.getElementById("remove-cancel");
  const removeConfirm = document.getElementById("remove-confirm");
  const removeConfirmLabel = removeConfirm.querySelector(".remove-label");
  const removeError = document.getElementById("remove-error");

  const uploadDialog = document.getElementById("qr-upload-dialog");
  const uploadTitle = document.getElementById("qr-upload-dialog-title");
  const uploadClose = document.getElementById("qr-upload-close");
  const uploadCancel = document.getElementById("qr-upload-cancel");
  const uploadConfirm = document.getElementById("qr-upload-confirm");
  const uploadConfirmLabel = uploadConfirm.querySelector(".upload-label");
  const uploadPreview = document.getElementById("qr-upload-preview-image");
  const uploadFileInfo = document.getElementById("qr-upload-file-info");
  const uploadWarning = document.getElementById("qr-upload-warning");
  const uploadError = document.getElementById("qr-upload-error");

  class ApiError extends Error {
    constructor(message, status = 0, code = "", fields = null) {
      super(message);
      this.name = "ApiError";
      this.status = status;
      this.code = code;
      this.fields = fields;
    }
  }

  function emptyPaymentMeta() {
    return { available: false, version: null, updatedAt: null, mime: null, byteSize: 0 };
  }

  function normalizePaymentMeta(meta) {
    if (meta?.available === true && typeof meta.version === "string" && meta.version) {
      return {
        available: true,
        version: meta.version,
        updatedAt: typeof meta.updatedAt === "string" ? meta.updatedAt : null,
        mime: typeof meta.mime === "string" ? meta.mime : null,
        byteSize: Number.isFinite(meta.byteSize) ? meta.byteSize : 0,
      };
    }
    return emptyPaymentMeta();
  }

  const state = {
    loaded: false,
    priceItems: [],
    paymentCodes: {
      wechat: emptyPaymentMeta(),
      alipay: emptyPaymentMeta(),
    },
  };

  let priceDialogTrigger = null;
  let priceEditingId = null;
  let priceSubmitting = false;
  let reorderBusy = false;
  let removeTarget = null;
  let removeDialogTrigger = null;
  let removeSubmitting = false;
  let pendingUpload = null;
  let uploadDialogTrigger = null;
  let uploadSubmitting = false;

  async function api(path, { method = "GET", body } = {}) {
    const headers = { Accept: "application/json" };
    const options = { method, headers, cache: "no-store" };
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
      options.body = JSON.stringify(body);
    }
    if (method !== "GET" && method !== "HEAD") headers["X-CSRF-Token"] = csrfToken;
    let response;
    try {
      response = await fetch(path, options);
    } catch {
      throw new ApiError("网络似乎不太稳，请检查连接后再试。", 0, "NETWORK_ERROR");
    }
    if (response.status === 401) {
      window.location.replace("/admin/login");
      throw new ApiError("登录已过期，请重新登录。", 401, "UNAUTHENTICATED");
    }
    let payload = null;
    if (response.status !== 204) {
      try {
        payload = await response.json();
      } catch {
        payload = null;
      }
    }
    if (!response.ok) {
      const error = payload?.error;
      throw new ApiError(
        error?.message || "操作没有成功，请稍后再试。",
        response.status,
        error?.code || "",
        error?.fields || null,
      );
    }
    return payload;
  }

  function make(tag, className = "", text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function makeButterfly(className = "") {
    const image = make("img", className);
    image.src = BUTTERFLY;
    image.alt = "";
    image.draggable = false;
    return image;
  }

  function showToast(message, kind = "success") {
    const toast = make("div", `toast${kind === "error" ? " toast--error" : ""}`, message);
    toast.setAttribute("role", kind === "error" ? "alert" : "status");
    toastRegion.append(toast);
    const duration = kind === "error" ? 4200 : 2800;
    window.setTimeout(() => {
      toast.classList.add("is-leaving");
      window.setTimeout(() => toast.remove(), 240);
    }, duration);
  }

  function syncDialogOpenClass() {
    document.documentElement.classList.toggle(
      "dialog-open",
      Boolean(document.querySelector("dialog[open]")),
    );
  }

  function formatDate(value) {
    if (!value) return "刚刚";
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? "刚刚" : dateFormatter.format(date);
  }

  function formatBytes(bytes) {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes >= 102400 ? 0 : 1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }

  function makeContentState({ title, message, loading = false, actionLabel = "", onAction = null }) {
    const box = make("div", `content-state${loading ? " content-state--loading" : ""}`);
    box.append(makeButterfly());
    if (title) box.append(make("strong", "", title));
    if (message) box.append(make("p", "", message));
    if (actionLabel && onAction) {
      const button = make("button", "btn btn--ghost", actionLabel);
      button.type = "button";
      button.addEventListener("click", onAction);
      box.append(button);
    }
    return box;
  }

  function renderPriceLoading() {
    priceListRegion.setAttribute("aria-busy", "true");
    priceCount.textContent = "读取中";
    priceListRegion.replaceChildren(
      makeContentState({ title: "正在翻开价目页…", loading: true }),
    );
  }

  function setQrLoading() {
    for (const { id } of PAYMENT_PROVIDERS) {
      const preview = document.getElementById(`qr-preview-${id}`);
      const meta = document.getElementById(`qr-meta-${id}`);
      const upload = document.getElementById(`qr-upload-${id}`);
      const remove = document.getElementById(`qr-delete-${id}`);
      preview.className = "qr-preview is-empty";
      preview.replaceChildren(makeButterfly());
      meta.className = "qr-meta";
      meta.textContent = "读取中…";
      upload.disabled = true;
      remove.hidden = true;
      remove.disabled = true;
    }
  }

  function renderPriceList() {
    priceListRegion.setAttribute("aria-busy", "false");
    priceCount.textContent = `共 ${state.priceItems.length} 项`;
    if (state.priceItems.length === 0) {
      priceListRegion.replaceChildren(
        makeContentState({
          title: "价目表还是空的",
          message: "点击右上角的「新增价目」，先把第一项价格告诉粉丝。",
        }),
      );
      return;
    }
    const list = make("ol", "price-admin-list");
    state.priceItems.forEach((item, index) => {
      const row = make("li", "price-admin-row");
      row.dataset.priceId = String(item.id);
      const main = make("div", "price-admin-main");
      const title = make("div", "price-admin-title");
      title.append(
        make("span", "price-admin-name", item.name),
        make("span", "price-admin-price", item.price),
      );
      main.append(title);
      if (item.note) main.append(make("p", "price-admin-note", item.note));

      const actions = make("div", "price-admin-actions");
      const orderGroup = make("div", "price-order-group");
      const up = makeArrowButton("up", item, index === 0, reorderBusy);
      const down = makeArrowButton("down", item, index === state.priceItems.length - 1, reorderBusy);
      orderGroup.append(up, down);
      const edit = make("button", "price-action", "编辑");
      edit.type = "button";
      edit.dataset.priceAction = "edit";
      edit.setAttribute("aria-label", `编辑 ${item.name}`);
      edit.addEventListener("click", () => openPriceDialog(item, edit));
      const remove = make("button", "price-action price-action--delete", "删除");
      remove.type = "button";
      remove.dataset.priceAction = "delete";
      remove.setAttribute("aria-label", `删除 ${item.name}`);
      remove.addEventListener("click", () =>
        openRemoveDialog({ kind: "price", item }, remove),
      );
      actions.append(orderGroup, edit, remove);
      row.append(main, actions);
      list.append(row);
    });
    priceListRegion.replaceChildren(list);
  }

  function makeArrowButton(direction, item, disabled, busy) {
    const button = make("button", "price-action price-action--order");
    button.type = "button";
    button.dataset.priceAction = direction;
    button.disabled = disabled || busy;
    button.setAttribute("aria-label", `${direction === "up" ? "上移" : "下移"} ${item.name}`);
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute(
      "d",
      direction === "up" ? "M12 18V6m0 0-5 5m5-5 5 5" : "M12 6v12m0 0-5-5m5 5 5-5",
    );
    path.setAttribute("fill", "none");
    path.setAttribute("stroke", "currentColor");
    path.setAttribute("stroke-width", "1.7");
    path.setAttribute("stroke-linecap", "round");
    path.setAttribute("stroke-linejoin", "round");
    svg.append(path);
    button.append(svg);
    button.addEventListener("click", () => reorderPrice(item.id, direction));
    return button;
  }

  function renderPriceError(message) {
    priceCount.textContent = "读取失败";
    priceListRegion.setAttribute("aria-busy", "false");
    priceListRegion.replaceChildren(
      makeContentState({
        title: "价目和收款内容暂时没有取来",
        message: message || "请检查网络后再读取一次。",
        actionLabel: "重新读取",
        onAction: loadContent,
      }),
    );
  }

  function renderQrCard(provider) {
    const config = PAYMENT_PROVIDERS.find((entry) => entry.id === provider);
    if (!config) return;
    const meta = state.paymentCodes[provider] || emptyPaymentMeta();
    const preview = document.getElementById(`qr-preview-${provider}`);
    const metaText = document.getElementById(`qr-meta-${provider}`);
    const upload = document.getElementById(`qr-upload-${provider}`);
    const remove = document.getElementById(`qr-delete-${provider}`);
    const uploadLabel = upload.querySelector("span");
    if (meta.available) {
      preview.className = "qr-preview";
      const image = make("img");
      image.src = `/api/public/payment-codes/${provider}?v=${encodeURIComponent(meta.version)}`;
      image.alt = `${config.label}收款码预览`;
      image.draggable = false;
      image.addEventListener("error", () => {
        if (!image.isConnected) return;
        preview.className = "qr-preview is-empty";
        preview.replaceChildren(makeButterfly());
      });
      preview.replaceChildren(image);
      metaText.className = "qr-meta is-ready";
      metaText.textContent = `已上传 · 更新于 ${formatDate(meta.updatedAt)}`;
      uploadLabel.textContent = "更换收款码";
      upload.disabled = false;
      remove.hidden = false;
      remove.disabled = false;
    } else {
      preview.className = "qr-preview is-empty";
      preview.replaceChildren(makeButterfly());
      metaText.className = "qr-meta";
      metaText.textContent = "尚未上传";
      uploadLabel.textContent = "上传收款码";
      upload.disabled = false;
      remove.hidden = true;
      remove.disabled = true;
    }
  }

  async function loadContent() {
    addPriceButton.disabled = true;
    renderPriceLoading();
    setQrLoading();
    try {
      const payload = await api("/api/admin/content");
      state.priceItems = Array.isArray(payload?.priceItems) ? payload.priceItems : [];
      state.priceItems.sort(
        (left, right) => Number(left.sortOrder) - Number(right.sortOrder) || Number(left.id) - Number(right.id),
      );
      for (const { id } of PAYMENT_PROVIDERS) {
        state.paymentCodes[id] = normalizePaymentMeta(payload?.paymentCodes?.[id]);
      }
      state.loaded = true;
      addPriceButton.disabled = false;
      renderPriceList();
      for (const { id } of PAYMENT_PROVIDERS) renderQrCard(id);
    } catch (error) {
      if (error?.status === 401) return;
      state.loaded = false;
      renderPriceError(error?.message);
      for (const { id } of PAYMENT_PROVIDERS) {
        const meta = document.getElementById(`qr-meta-${id}`);
        meta.className = "qr-meta";
        meta.textContent = "读取失败，请重新读取";
      }
    }
  }

  async function reorderPrice(id, direction) {
    if (reorderBusy) return;
    const index = state.priceItems.findIndex((item) => item.id === id);
    const target = direction === "up" ? index - 1 : index + 1;
    if (index < 0 || target < 0 || target >= state.priceItems.length) return;
    const reordered = [...state.priceItems];
    [reordered[index], reordered[target]] = [reordered[target], reordered[index]];
    const ids = reordered.map((item) => item.id);
    reorderBusy = true;
    priceListRegion.querySelectorAll('[data-price-action="up"], [data-price-action="down"]').forEach((button) => {
      button.disabled = true;
    });
    try {
      const result = await api("/api/admin/price-items/order", { method: "PUT", body: { ids } });
      state.priceItems = Array.isArray(result?.priceItems) ? result.priceItems : reordered;
      reorderBusy = false;
      renderPriceList();
      showToast("价目顺序已调整");
      const row = priceListRegion.querySelector(`[data-price-id="${id}"]`);
      const focusTarget =
        row?.querySelector(`[data-price-action="${direction}"]:not(:disabled)`) ||
        row?.querySelector(`[data-price-action="${direction === "up" ? "down" : "up"}"]:not(:disabled)`) ||
        row?.querySelector('[data-price-action="edit"]');
      focusTarget?.focus();
    } catch (error) {
      reorderBusy = false;
      if (error?.status === 401) return;
      renderPriceList();
      showToast(error?.message || "顺序没有保存成功", "error");
    }
  }

  function clearPriceErrors() {
    for (const entry of Object.values(priceFields)) {
      entry.field.classList.remove("has-error");
      entry.input.removeAttribute("aria-invalid");
      entry.error.textContent = "";
      entry.error.hidden = true;
    }
    priceFormError.textContent = "";
    priceFormError.hidden = true;
  }

  function setPriceFieldError(key, message) {
    const entry = priceFields[key];
    if (!entry) return;
    entry.field.classList.toggle("has-error", Boolean(message));
    entry.input.setAttribute("aria-invalid", message ? "true" : "false");
    entry.error.textContent = message || "";
    entry.error.hidden = !message;
  }

  function setPriceSaving(busy, label = "保存项目") {
    priceSubmitting = busy;
    priceSave.disabled = busy;
    priceSave.classList.toggle("is-loading", busy);
    priceSaveLabel.textContent = busy ? "保存中" : label;
    priceDialogClose.disabled = busy;
    priceCancel.disabled = busy;
  }

  function openPriceDialog(item = null, trigger = document.activeElement) {
    priceEditingId = item?.id ?? null;
    priceDialogTrigger = trigger instanceof HTMLElement ? trigger : addPriceButton;
    priceForm.reset();
    clearPriceErrors();
    priceName.value = item?.name || "";
    priceAmount.value = item?.price || "";
    priceNote.value = item?.note || "";
    const label = item ? "保存修改" : "保存项目";
    priceDialogTitle.textContent = item ? "编辑价目项目" : "新增价目项目";
    setPriceSaving(false, label);
    priceDialog.dataset.saveLabel = label;
    priceDialog.showModal();
    syncDialogOpenClass();
    priceName.focus();
  }

  function normalizeShortText(value) {
    if (typeof value !== "string") return "";
    return value
      .normalize("NFC")
      .replace(/[\u0000-\u001f\u007f]/gu, " ")
      .trim()
      .replace(/\s+/gu, " ");
  }

  function validatePrice(values) {
    const fields = {};
    const name = normalizeShortText(values.name);
    const price = normalizeShortText(values.price);
    const note = normalizeShortText(values.note);
    if (!name) fields.name = "请输入项目名称。";
    else if ([...name].length > MAX_PRICE_NAME) fields.name = `项目名称最多 ${MAX_PRICE_NAME} 个字。`;
    if (!price) fields.price = "请输入价格。";
    else if ([...price].length > MAX_PRICE_TEXT) fields.price = `价格最多 ${MAX_PRICE_TEXT} 个字。`;
    if ([...note].length > MAX_PRICE_NOTE) fields.note = `补充说明最多 ${MAX_PRICE_NOTE} 个字。`;
    return { fields, value: { name, price, note } };
  }

  function applyPriceErrors(fields) {
    for (const key of Object.keys(priceFields)) {
      setPriceFieldError(key, fields?.[key] || "");
    }
    for (const key of ["name", "price", "note"]) {
      if (fields?.[key]) {
        priceFields[key].input.focus();
        break;
      }
    }
  }

  priceForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (priceSubmitting) return;
    clearPriceErrors();
    const checked = validatePrice({
      name: priceName.value,
      price: priceAmount.value,
      note: priceNote.value,
    });
    if (Object.keys(checked.fields).length > 0) {
      applyPriceErrors(checked.fields);
      return;
    }
    priceName.value = checked.value.name;
    priceAmount.value = checked.value.price;
    priceNote.value = checked.value.note;
    const editedId = priceEditingId;
    const label = priceDialog.dataset.saveLabel || "保存修改";
    setPriceSaving(true, label);
    try {
      const result = editedId
        ? await api(`/api/admin/price-items/${editedId}`, { method: "PUT", body: checked.value })
        : await api("/api/admin/price-items", { method: "POST", body: checked.value });
      if (!result?.item) throw new ApiError("没有收到保存后的价目项目，请刷新后再试。");
      if (editedId) {
        state.priceItems = state.priceItems.map((item) =>
          item.id === editedId ? result.item : item,
        );
      } else {
        state.priceItems = [...state.priceItems, result.item];
      }
      state.priceItems.sort(
        (left, right) => Number(left.sortOrder) - Number(right.sortOrder) || Number(left.id) - Number(right.id),
      );
      renderPriceList();
      priceDialogTrigger = priceListRegion.querySelector(
        `[data-price-id="${result.item.id}"] [data-price-action="edit"]`,
      ) || addPriceButton;
      setPriceSaving(false, label);
      priceDialog.close();
      showToast(editedId ? "价目项目已更新" : "价目项目已添加");
    } catch (error) {
      if (error?.status === 401) return;
      setPriceSaving(false, label);
      if (error?.fields) {
        applyPriceErrors(error.fields);
      } else {
        priceFormError.textContent = error?.message || "保存没有成功，请稍后再试。";
        priceFormError.hidden = false;
      }
    }
  });

  addPriceButton.addEventListener("click", () => openPriceDialog(null, addPriceButton));
  priceDialogClose.addEventListener("click", () => {
    if (!priceSubmitting) priceDialog.close();
  });
  priceCancel.addEventListener("click", () => {
    if (!priceSubmitting) priceDialog.close();
  });
  priceDialog.addEventListener("cancel", (event) => {
    if (priceSubmitting) event.preventDefault();
  });
  priceDialog.addEventListener("close", () => {
    syncDialogOpenClass();
    const trigger = priceDialogTrigger;
    priceDialogTrigger = null;
    if (trigger?.isConnected && !trigger.disabled) trigger.focus();
  });

  function setRemoveBusy(busy) {
    removeSubmitting = busy;
    removeConfirm.disabled = busy;
    removeConfirm.classList.toggle("is-loading", busy);
    removeConfirmLabel.textContent = busy ? "删除中" : "确认删除";
    removeClose.disabled = busy;
    removeCancel.disabled = busy;
  }

  function openRemoveDialog(target, trigger) {
    removeTarget = target;
    removeDialogTrigger = trigger instanceof HTMLElement ? trigger : null;
    removeError.textContent = "";
    removeError.hidden = true;
    if (target.kind === "price") {
      removeTitle.textContent = "删除这个价目项目？";
      removeCopy.textContent = `删除后，粉丝在价目表里将看不到「${target.item.name}」。这个操作无法撤销。`;
    } else {
      const config = PAYMENT_PROVIDERS.find((entry) => entry.id === target.provider);
      removeTitle.textContent = `删除${config.label}收款码？`;
      removeCopy.textContent = `删除后，粉丝打开收款码时会看到「尚未上传」。你可以之后重新上传。`;
    }
    setRemoveBusy(false);
    removeDialog.showModal();
    syncDialogOpenClass();
  }

  removeConfirm.addEventListener("click", async () => {
    if (!removeTarget || removeSubmitting) return;
    const target = removeTarget;
    setRemoveBusy(true);
    try {
      if (target.kind === "price") {
        await api(`/api/admin/price-items/${target.item.id}`, { method: "DELETE" });
        state.priceItems = state.priceItems.filter((item) => item.id !== target.item.id);
        renderPriceList();
        removeDialogTrigger =
          priceListRegion.querySelector('[data-price-action="edit"]') || addPriceButton;
        removeTarget = null;
        setRemoveBusy(false);
        removeDialog.close();
        showToast("价目项目已删除");
      } else {
        const provider = target.provider;
        const config = PAYMENT_PROVIDERS.find((entry) => entry.id === provider);
        await api(`/api/admin/payment-codes/${provider}`, { method: "DELETE" });
        state.paymentCodes[provider] = emptyPaymentMeta();
        renderQrCard(provider);
        removeDialogTrigger = document.getElementById(`qr-upload-${provider}`);
        removeTarget = null;
        setRemoveBusy(false);
        removeDialog.close();
        showToast(`${config.label}收款码已删除`);
      }
    } catch (error) {
      if (error?.status === 401) return;
      setRemoveBusy(false);
      removeError.textContent = error?.message || "删除没有成功，请稍后再试。";
      removeError.hidden = false;
    }
  });

  removeClose.addEventListener("click", () => {
    if (!removeSubmitting) removeDialog.close();
  });
  removeCancel.addEventListener("click", () => {
    if (!removeSubmitting) removeDialog.close();
  });
  removeDialog.addEventListener("cancel", (event) => {
    if (removeSubmitting) event.preventDefault();
  });
  removeDialog.addEventListener("close", () => {
    removeTarget = null;
    syncDialogOpenClass();
    const trigger = removeDialogTrigger;
    removeDialogTrigger = null;
    if (trigger?.isConnected && !trigger.disabled) trigger.focus();
  });

  function readFileAsDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () => reject(new Error("READ_FAILED"));
      reader.readAsDataURL(file);
    });
  }

  function decodeImage(url) {
    return new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve({ width: image.naturalWidth, height: image.naturalHeight });
      image.onerror = () => reject(new Error("DECODE_FAILED"));
      image.src = url;
    });
  }

  function normalizeImageType(file) {
    let type = String(file.type || "").toLowerCase();
    if (type === "image/jpg") type = "image/jpeg";
    if (!type) {
      const extension = String(file.name || "").split(".").pop().toLowerCase();
      if (extension === "png") type = "image/png";
      if (["jpg", "jpeg"].includes(extension)) type = "image/jpeg";
      if (extension === "webp") type = "image/webp";
    }
    return type;
  }

  function setUploadBusy(busy) {
    uploadSubmitting = busy;
    uploadConfirm.disabled = busy;
    uploadConfirm.classList.toggle("is-loading", busy);
    uploadConfirmLabel.textContent = busy ? "上传中" : "确认上传";
    uploadClose.disabled = busy;
    uploadCancel.disabled = busy;
  }

  function openUploadDialog() {
    if (!pendingUpload) return;
    const config = PAYMENT_PROVIDERS.find((entry) => entry.id === pendingUpload.provider);
    uploadTitle.textContent = `使用这张${config.label}收款码？`;
    uploadPreview.src = pendingUpload.dataUrl;
    uploadPreview.alt = `待上传的${config.label}收款码预览`;
    uploadFileInfo.textContent = `${ALLOWED_IMAGE_TYPES[pendingUpload.mime]} · ${formatBytes(pendingUpload.size)} · ${pendingUpload.width} × ${pendingUpload.height} 像素`;
    uploadWarning.hidden = Math.min(pendingUpload.width, pendingUpload.height) >= 300;
    uploadError.textContent = "";
    uploadError.hidden = true;
    setUploadBusy(false);
    uploadDialog.showModal();
    syncDialogOpenClass();
  }

  async function prepareUpload(provider, file) {
    const mime = normalizeImageType(file);
    if (!ALLOWED_IMAGE_TYPES[mime]) {
      showToast("只支持 PNG、JPEG 或 WebP 图片，请换一张。", "error");
      return;
    }
    if (file.size === 0) {
      showToast("这个文件是空的，请重新选择收款码图片。", "error");
      return;
    }
    if (file.size > MAX_IMAGE_BYTES) {
      showToast("收款码图片不能超过 3MB，请换一张小一点的图片。", "error");
      return;
    }
    try {
      const rawDataUrl = await readFileAsDataUrl(file);
      const prefix = rawDataUrl.match(/^data:[^,]*;base64,/iu);
      if (!prefix) throw new Error("READ_FAILED");
      const dataUrl = `data:${mime};base64,${rawDataUrl.slice(prefix[0].length)}`;
      const dimensions = await decodeImage(dataUrl);
      if (!dimensions.width || !dimensions.height) throw new Error("DECODE_FAILED");
      pendingUpload = {
        provider,
        dataUrl,
        mime,
        size: file.size,
        width: dimensions.width,
        height: dimensions.height,
      };
      uploadDialogTrigger = document.getElementById(`qr-upload-${provider}`);
      openUploadDialog();
    } catch {
      showToast("这个文件无法正常显示为图片，请换一张有效的收款码原图。", "error");
    }
  }

  uploadConfirm.addEventListener("click", async () => {
    if (!pendingUpload || uploadSubmitting) return;
    const target = pendingUpload;
    setUploadBusy(true);
    uploadError.textContent = "";
    uploadError.hidden = true;
    try {
      const result = await api(`/api/admin/payment-codes/${target.provider}`, {
        method: "PUT",
        body: { image: target.dataUrl },
      });
      state.paymentCodes[target.provider] = normalizePaymentMeta(result?.paymentCode);
      renderQrCard(target.provider);
      pendingUpload = null;
      setUploadBusy(false);
      uploadDialog.close();
      const config = PAYMENT_PROVIDERS.find((entry) => entry.id === target.provider);
      showToast(`${config.label}收款码已更新`);
    } catch (error) {
      if (error?.status === 401) return;
      setUploadBusy(false);
      uploadError.textContent =
        error?.fields?.image || error?.message || "上传没有成功，请稍后再试。";
      uploadError.hidden = false;
    }
  });

  uploadClose.addEventListener("click", () => {
    if (!uploadSubmitting) uploadDialog.close();
  });
  uploadCancel.addEventListener("click", () => {
    if (!uploadSubmitting) uploadDialog.close();
  });
  uploadDialog.addEventListener("cancel", (event) => {
    if (uploadSubmitting) event.preventDefault();
  });
  uploadDialog.addEventListener("close", () => {
    pendingUpload = null;
    uploadPreview.removeAttribute("src");
    syncDialogOpenClass();
    const trigger = uploadDialogTrigger;
    uploadDialogTrigger = null;
    if (trigger?.isConnected && !trigger.disabled) trigger.focus();
  });

  for (const { id } of PAYMENT_PROVIDERS) {
    const input = document.getElementById(`qr-file-${id}`);
    const upload = document.getElementById(`qr-upload-${id}`);
    const remove = document.getElementById(`qr-delete-${id}`);
    upload.addEventListener("click", () => {
      if (!state.loaded || upload.disabled) return;
      input.value = "";
      input.click();
    });
    input.addEventListener("change", () => {
      const file = input.files?.[0];
      input.value = "";
      if (file) prepareUpload(id, file);
    });
    remove.addEventListener("click", () => {
      if (!state.loaded || remove.hidden || remove.disabled) return;
      openRemoveDialog({ kind: "payment", provider: id }, remove);
    });
  }

  for (const dialog of [priceDialog, removeDialog, uploadDialog]) {
    dialog.addEventListener("click", (event) => {
      if (event.target !== dialog) return;
      if (
        (dialog === priceDialog && priceSubmitting) ||
        (dialog === removeDialog && removeSubmitting) ||
        (dialog === uploadDialog && uploadSubmitting)
      ) {
        return;
      }
      dialog.close();
    });
  }

  logoutButton.addEventListener("click", async () => {
    if (logoutButton.disabled) return;
    const original = logoutButton.textContent;
    logoutButton.disabled = true;
    logoutButton.textContent = "正在退出…";
    try {
      await api("/api/admin/logout", { method: "POST", body: {} });
      window.location.replace("/admin/login");
    } catch (error) {
      if (error?.status === 401) return;
      logoutButton.disabled = false;
      logoutButton.textContent = original;
      showToast(error?.message || "退出没有成功，请稍后再试。", "error");
    }
  });

  loadContent();
})();
