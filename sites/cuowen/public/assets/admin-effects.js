(() => {
  "use strict";

  const csrfToken = document.querySelector('meta[name="csrf-token"]').content;
  const buddySrc = document.querySelector('meta[name="effects-buddy"]')?.content || "";
  const MAX_EFFECT_BYTES = 10 * 1024 * 1024;
  const EFFECT_LEVEL = 2;
  const dateFormatter = new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });

  const card = document.getElementById("effect-2-card");
  const count = document.getElementById("effect-2-count");
  const fileInput = document.getElementById("effect-file-2");
  const logoutButton = document.getElementById("logout-button");
  const toastRegion = document.getElementById("toast-region");

  const uploadDialog = document.getElementById("effect-upload-dialog");
  const uploadPreview = document.getElementById("effect-upload-preview");
  const uploadFileInfo = document.getElementById("effect-upload-file-info");
  const uploadError = document.getElementById("effect-upload-error");
  const uploadClose = document.getElementById("effect-upload-close");
  const uploadCancel = document.getElementById("effect-upload-cancel");
  const uploadConfirm = document.getElementById("effect-upload-confirm");
  const uploadConfirmLabel = uploadConfirm.querySelector(".upload-label");

  const deleteDialog = document.getElementById("effect-delete-dialog");
  const deleteClose = document.getElementById("effect-delete-close");
  const deleteCancel = document.getElementById("effect-delete-cancel");
  const deleteConfirm = document.getElementById("effect-delete-confirm");
  const deleteConfirmLabel = deleteConfirm.querySelector(".delete-label");
  const deleteError = document.getElementById("effect-delete-error");

  const state = {
    loaded: false,
    effect: emptyEffect(),
    uploading: false,
    deleting: false,
  };
  let pendingUpload = null;
  let uploadTrigger = null;
  let deleteTrigger = null;

  class ApiError extends Error {
    constructor(message, status = 0, code = "", fields = null) {
      super(message);
      this.name = "ApiError";
      this.status = status;
      this.code = code;
      this.fields = fields;
    }
  }

  function emptyEffect() {
    return { available: false, version: null, updatedAt: null, mime: null, byteSize: 0 };
  }

  function normalizeEffect(meta) {
    if (meta?.available === true && typeof meta.version === "string" && meta.version) {
      return {
        available: true,
        version: meta.version,
        updatedAt: typeof meta.updatedAt === "string" ? meta.updatedAt : null,
        mime: typeof meta.mime === "string" ? meta.mime : "image/gif",
        byteSize: Number.isFinite(Number(meta.byteSize)) ? Number(meta.byteSize) : 0,
      };
    }
    return emptyEffect();
  }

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

  function makeBuddy() {
    if (!buddySrc) return null;
    const image = make("img");
    image.src = buddySrc;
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

  function makeContentState({ title, message, loading = false, actionLabel = "", actionId = "", onAction = null }) {
    const box = make("div", `content-state${loading ? " content-state--loading" : ""}`);
    if (loading) box.setAttribute("aria-busy", "true");
    const buddy = makeBuddy();
    if (buddy) box.append(buddy);
    if (title) box.append(make("strong", "", title));
    if (message) box.append(make("p", "", message));
    if (actionLabel && onAction) {
      const button = make("button", "btn btn--primary", actionLabel);
      button.type = "button";
      if (actionId) button.id = actionId;
      button.addEventListener("click", () => onAction(button));
      box.append(button);
    }
    return box;
  }

  function renderLoading() {
    card.setAttribute("aria-busy", "true");
    card.replaceChildren(makeContentState({ title: "正在读取 2 级特效…", loading: true }));
  }

  function renderError(message) {
    card.setAttribute("aria-busy", "false");
    card.replaceChildren(
      makeContentState({
        title: "2 级特效读取失败",
        message: message || "请检查网络后再试一次。",
        actionLabel: "重新读取",
        actionId: "effect-2-retry",
        onAction: loadEffects,
      }),
    );
  }

  function pickFile(trigger) {
    if (!state.loaded) return;
    uploadTrigger = trigger instanceof HTMLElement ? trigger : null;
    fileInput.value = "";
    fileInput.click();
  }

  function renderEffectCard() {
    card.setAttribute("aria-busy", "false");
    if (!state.effect.available) {
      count.textContent = "尚未上传";
      const empty = makeContentState({
        title: "还没有上传 2 级特效",
        message: "上传一张 GIF 动图后，等级为 2 级的人查询命中时就会播放这段动画。",
        actionLabel: "上传 GIF",
        actionId: "effect-2-upload",
        onAction: pickFile,
      });
      empty.id = "effect-2-empty";
      card.replaceChildren(empty);
      return;
    }

    count.textContent = "已上传";
    const current = make("div", "effect-current");
    current.id = "effect-2-current";

    const preview = make("div", "effect-preview");
    const image = make("img", "effect-preview-image");
    image.id = "effect-2-preview";
    image.src = `/api/public/level-effects/${EFFECT_LEVEL}?v=${encodeURIComponent(state.effect.version)}`;
    image.alt = "2 级特效 GIF 动画预览";
    image.decoding = "async";
    image.draggable = false;
    image.addEventListener("error", () => {
      if (!image.isConnected) return;
      preview.replaceChildren(make("p", "effect-preview-fallback", "预览暂时加载失败，请尝试重新上传或刷新页面。"));
    });
    preview.append(image);

    const copy = make("div", "effect-current-copy");
    copy.append(make("strong", "effect-current-title", "当前 2 级特效 GIF"));
    const size = make("p", "effect-meta", `GIF 动图 · ${formatBytes(state.effect.byteSize)}`);
    size.id = "effect-2-size";
    const updated = make("p", "effect-meta effect-meta--time", `更新于 ${formatDate(state.effect.updatedAt)}`);
    updated.id = "effect-2-time";
    copy.append(size, updated);
    copy.append(
      make(
        "p",
        "effect-help-copy",
        "等级为 2 级的人被查询命中并显示主票签时，会在页面背景播放这段动画。1 级与多结果列表不播放。",
      ),
    );
    current.append(preview, copy);

    const actions = make("div", "effect-actions");
    const upload = make("button", "btn btn--primary effect-upload-button", "替换 GIF");
    upload.type = "button";
    upload.id = "effect-2-upload";
    upload.addEventListener("click", () => pickFile(upload));
    const remove = make("button", "btn btn--ghost effect-delete-button", "删除");
    remove.type = "button";
    remove.id = "effect-2-delete";
    remove.addEventListener("click", () => openDeleteDialog(remove));
    actions.append(upload, remove);
    card.replaceChildren(current, actions);
  }

  async function loadEffects() {
    if (!card) return;
    count.textContent = "读取中";
    renderLoading();
    try {
      const payload = await api("/api/admin/level-effects");
      const levels = Array.isArray(payload?.levels) ? payload.levels : [];
      const levelTwo = levels.find((item) => Number(item?.level) === EFFECT_LEVEL);
      state.effect = normalizeEffect(levelTwo?.effect);
      state.loaded = true;
      renderEffectCard();
    } catch (error) {
      if (error?.status === 401) return;
      state.loaded = false;
      count.textContent = "读取失败";
      renderError(error?.message);
    }
  }

  // ---- File selection and upload ------------------------------------------

  function readFileAsDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () => reject(new Error("READ_FAILED"));
      reader.readAsDataURL(file);
    });
  }

  function decodeGif(url) {
    return new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve({ width: image.naturalWidth, height: image.naturalHeight });
      image.onerror = () => reject(new Error("DECODE_FAILED"));
      image.src = url;
    });
  }

  function normalizeGifType(file) {
    let type = String(file.type || "").toLowerCase();
    if (!type) {
      const extension = String(file.name || "").split(".").pop().toLowerCase();
      if (extension === "gif") type = "image/gif";
    }
    return type;
  }

  function setUploadBusy(busy) {
    state.uploading = busy;
    uploadConfirm.disabled = busy;
    uploadConfirm.classList.toggle("is-loading", busy);
    uploadConfirmLabel.textContent = busy ? "上传中" : "确认上传";
    uploadClose.disabled = busy;
    uploadCancel.disabled = busy;
  }

  function closeUploadDialog() {
    if (!state.uploading) uploadDialog.close("cancel");
  }

  function openUploadDialog() {
    if (!pendingUpload) return;
    uploadPreview.src = pendingUpload.dataUrl;
    uploadPreview.alt = "待上传的 2 级特效动画预览";
    uploadFileInfo.textContent = `GIF 动图 · ${formatBytes(pendingUpload.size)} · ${pendingUpload.width} × ${pendingUpload.height} 像素`;
    uploadError.textContent = "";
    uploadError.hidden = true;
    setUploadBusy(false);
    uploadDialog.showModal();
    syncDialogOpenClass();
  }

  async function prepareUpload(file) {
    const mime = normalizeGifType(file);
    if (mime !== "image/gif") {
      showToast("只支持 GIF 动图文件（.gif），请重新选择。", "error");
      return;
    }
    if (file.size === 0) {
      showToast("这个文件是空的，请重新选择 GIF 动图。", "error");
      return;
    }
    if (file.size > MAX_EFFECT_BYTES) {
      showToast("GIF 特效不能超过 10MB，请换一个小一点的动画。", "error");
      return;
    }
    try {
      const rawDataUrl = await readFileAsDataUrl(file);
      const prefix = rawDataUrl.match(/^data:[^,]*;base64,/iu);
      if (!prefix) throw new Error("READ_FAILED");
      const dataUrl = `data:image/gif;base64,${rawDataUrl.slice(prefix[0].length)}`;
      const dimensions = await decodeGif(dataUrl);
      if (!dimensions.width || !dimensions.height) throw new Error("DECODE_FAILED");
      pendingUpload = {
        dataUrl,
        size: file.size,
        width: dimensions.width,
        height: dimensions.height,
      };
      openUploadDialog();
    } catch {
      showToast("这个文件无法正常显示为 GIF 动图，请换一个有效的 GIF 文件。", "error");
    }
  }

  fileInput.addEventListener("change", () => {
    const file = fileInput.files?.[0];
    fileInput.value = "";
    if (file) prepareUpload(file);
  });

  uploadClose.addEventListener("click", closeUploadDialog);
  uploadCancel.addEventListener("click", closeUploadDialog);
  uploadDialog.addEventListener("cancel", (event) => {
    if (state.uploading) event.preventDefault();
  });
  uploadDialog.addEventListener("click", (event) => {
    if (event.target === uploadDialog && !state.uploading) uploadDialog.close("backdrop");
  });
  uploadDialog.addEventListener("close", () => {
    pendingUpload = null;
    uploadPreview.removeAttribute("src");
    syncDialogOpenClass();
    const trigger = uploadTrigger;
    uploadTrigger = null;
    if (trigger?.isConnected && !trigger.disabled) trigger.focus();
  });

  uploadConfirm.addEventListener("click", async () => {
    if (!pendingUpload || state.uploading) return;
    const target = pendingUpload;
    setUploadBusy(true);
    uploadError.textContent = "";
    uploadError.hidden = true;
    try {
      const result = await api(`/api/admin/level-effects/${EFFECT_LEVEL}`, {
        method: "PUT",
        body: { image: target.dataUrl },
      });
      state.effect = normalizeEffect(result?.effect);
      pendingUpload = null;
      setUploadBusy(false);
      uploadDialog.close();
      renderEffectCard();
      showToast("2 级特效已更新");
    } catch (error) {
      if (error?.status === 401) return;
      setUploadBusy(false);
      uploadError.textContent = error?.fields?.image || error?.message || "上传没有成功，请稍后再试。";
      uploadError.hidden = false;
    }
  });

  // ---- Delete effect ------------------------------------------------------

  function setDeleteBusy(busy) {
    state.deleting = busy;
    deleteConfirm.disabled = busy;
    deleteConfirm.classList.toggle("is-loading", busy);
    deleteConfirmLabel.textContent = busy ? "删除中" : "确认删除";
    deleteClose.disabled = busy;
    deleteCancel.disabled = busy;
  }

  function openDeleteDialog(trigger) {
    if (deleteDialog.open || state.uploading) return;
    deleteTrigger = trigger instanceof HTMLElement ? trigger : null;
    deleteError.textContent = "";
    deleteError.hidden = true;
    setDeleteBusy(false);
    deleteDialog.showModal();
    syncDialogOpenClass();
    requestAnimationFrame(() => deleteCancel.focus());
  }

  function closeDeleteDialog() {
    if (!state.deleting) deleteDialog.close("cancel");
  }

  deleteClose.addEventListener("click", closeDeleteDialog);
  deleteCancel.addEventListener("click", closeDeleteDialog);
  deleteDialog.addEventListener("cancel", (event) => {
    if (state.deleting) event.preventDefault();
  });
  deleteDialog.addEventListener("click", (event) => {
    if (event.target === deleteDialog && !state.deleting) deleteDialog.close("backdrop");
  });
  deleteDialog.addEventListener("close", () => {
    deleteClose.disabled = false;
    deleteCancel.disabled = false;
    deleteConfirm.disabled = false;
    deleteConfirm.classList.remove("is-loading");
    deleteConfirmLabel.textContent = "确认删除";
    state.deleting = false;
    syncDialogOpenClass();
    const trigger = deleteTrigger;
    deleteTrigger = null;
    if (trigger?.isConnected) {
      const fallback = document.getElementById("effect-2-upload");
      if (!trigger.disabled) trigger.focus();
      else fallback?.focus();
    }
  });

  deleteConfirm.addEventListener("click", async () => {
    if (state.deleting) return;
    deleteError.textContent = "";
    deleteError.hidden = true;
    setDeleteBusy(true);
    try {
      await api(`/api/admin/level-effects/${EFFECT_LEVEL}`, { method: "DELETE" });
      state.effect = emptyEffect();
      setDeleteBusy(false);
      deleteDialog.close("deleted");
      renderEffectCard();
      showToast("2 级特效已删除");
    } catch (error) {
      if (error?.status === 401) return;
      if (error?.status === 404) {
        state.effect = emptyEffect();
        setDeleteBusy(false);
        deleteDialog.close("missing");
        renderEffectCard();
        showToast("这个特效已经不存在了，列表已为你刷新。", "error");
        return;
      }
      setDeleteBusy(false);
      deleteError.textContent = error?.message || "删除没有成功，请稍后再试。";
      deleteError.hidden = false;
    }
  });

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

  loadEffects();
})();
