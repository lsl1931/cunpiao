(() => {
  "use strict";

  const csrfToken = document.querySelector('meta[name="csrf-token"]').content;
  const numberFormatter = new Intl.NumberFormat("zh-CN");
  const dateFormatter = new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  const MAX_NUMBER = 999999999999n;

  const panel = document.getElementById("ledger-panel");
  const tableWrap = document.getElementById("table-wrap");
  const recordsBody = document.getElementById("records-body");
  const recordsSummary = document.getElementById("records-summary");
  const loadErrorPanel = document.getElementById("load-error-panel");
  const ledgerFooter = document.getElementById("ledger-footer");
  const paginationSummary = document.getElementById("pagination-summary");
  const pageIndicator = document.getElementById("page-indicator");
  const previousPage = document.getElementById("previous-page");
  const nextPage = document.getElementById("next-page");
  const searchForm = document.getElementById("admin-search-form");
  const searchInput = document.getElementById("records-search");
  const searchClear = document.getElementById("search-clear");
  const addButton = document.getElementById("add-record-button");
  const logoutButton = document.getElementById("logout-button");
  const toastRegion = document.getElementById("toast-region");

  const recordDialog = document.getElementById("record-dialog");
  const recordForm = document.getElementById("record-form");
  const recordDialogTitle = document.getElementById("record-dialog-title");
  const recordClose = document.getElementById("record-close");
  const recordCancel = document.getElementById("record-cancel");
  const recordSave = document.getElementById("record-save");
  const recordSaveLabel = recordSave.querySelector(".save-label");
  const recordName = document.getElementById("record-name");
  const recordNumber = document.getElementById("record-number");
  const recordTag = document.getElementById("record-tag");
  const recordDetail = document.getElementById("record-detail");
  const recordLevel = document.getElementById("record-level");
  const recordNameField = document.getElementById("record-name-field");
  const recordNumberField = document.getElementById("record-number-field");
  const recordTagField = document.getElementById("record-tag-field");
  const recordDetailField = document.getElementById("record-detail-field");
  const recordLevelField = document.getElementById("record-level-field");
  const recordNameError = document.getElementById("record-name-error");
  const recordNumberError = document.getElementById("record-number-error");
  const recordTagError = document.getElementById("record-tag-error");
  const recordDetailError = document.getElementById("record-detail-error");
  const recordLevelError = document.getElementById("record-level-error");
  const recordFormError = document.getElementById("record-form-error");

  const deleteDialog = document.getElementById("delete-dialog");
  const deleteClose = document.getElementById("delete-close");
  const deleteCancel = document.getElementById("delete-cancel");
  const deleteConfirm = document.getElementById("delete-confirm");
  const deleteConfirmLabel = deleteConfirm.querySelector(".delete-label");
  const deleteNamePreview = document.getElementById("delete-name-preview");
  const deleteNumberPreview = document.getElementById("delete-number-preview");
  const deleteError = document.getElementById("delete-error");

  const state = {
    items: [],
    total: 0,
    page: 1,
    pageSize: 20,
    totalPages: 1,
    query: "",
  };

  let loadSequence = 0;
  let loadController = null;
  let searchTimer = 0;
  let recordMode = "create";
  let activeRecord = null;
  let recordSubmitting = false;
  let deletingRecord = null;
  let deleteSubmitting = false;

  class ApiError extends Error {
    constructor(message, status = 0, code = "", fields = null, existingId = null) {
      super(message);
      this.name = "ApiError";
      this.status = status;
      this.code = code;
      this.fields = fields;
      this.existingId = existingId;
    }
  }

  function make(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function displayForm(value) {
    return String(value)
      .normalize("NFC")
      .replace(/[\u0000-\u001f\u007f]/gu, " ")
      .trim()
      .replace(/\s+/gu, " ");
  }

  function tagTone(tag) {
    if (tag === "吉") return "gold";
    if (tag === "折") return "violet";
    if (tag === "原") return "crimson";
    return "plain";
  }

  function formatTimestamp(isoString) {
    const date = new Date(isoString);
    return Number.isNaN(date.getTime()) ? isoString : dateFormatter.format(date);
  }

  function showToast(message, tone = "success") {
    const toast = make("div", `toast${tone === "error" ? " toast--error" : ""}`, message);
    toastRegion.append(toast);
    while (toastRegion.children.length > 3) toastRegion.firstElementChild.remove();
    const lifetime = tone === "error" ? 5200 : 3500;
    window.setTimeout(() => {
      toast.classList.add("is-leaving");
      const remove = () => toast.remove();
      toast.addEventListener("animationend", remove, { once: true });
      window.setTimeout(remove, 400);
    }, lifetime);
  }

  async function api(path, { method = "GET", body, signal } = {}) {
    const headers = { Accept: "application/json" };
    const options = { method, headers, cache: "no-store", signal };
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
      options.body = JSON.stringify(body);
    }
    if (method !== "GET" && method !== "HEAD") headers["X-CSRF-Token"] = csrfToken;
    let response;
    try {
      response = await fetch(path, options);
    } catch (error) {
      if (error?.name === "AbortError") throw error;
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
        error?.existingId ?? null,
      );
    }
    return payload;
  }

  function updateSearchClear() {
    searchClear.hidden = searchInput.value.length === 0;
  }

  function showLoadingRow() {
    const row = make("tr", "table-loading-row");
    const cell = make("td");
    cell.colSpan = 5;
    cell.append(make("span", "table-loader"), document.createTextNode("正在翻开记录簿…"));
    row.append(cell);
    recordsBody.replaceChildren(row);
  }

  function showLoadError(message) {
    tableWrap.hidden = true;
    ledgerFooter.hidden = true;
    loadErrorPanel.hidden = false;
    const title = make("h3", "", "夜蝶没能翻开票册…");
    const copy = make("p", "", message || "请稍后再试。");
    const retry = make("button", "btn btn--ghost", "再试一次");
    retry.type = "button";
    retry.dataset.action = "retry-load";
    loadErrorPanel.replaceChildren(title, copy, retry);
    recordsSummary.textContent = "记录加载失败";
  }

  async function loadRecords() {
    if (loadController) loadController.abort();
    const controller = new AbortController();
    loadController = controller;
    const sequence = ++loadSequence;
    const query = displayForm(searchInput.value);
    const hasRows = state.items.length > 0;

    panel.setAttribute("aria-busy", "true");
    if (hasRows) {
      panel.classList.add("is-refreshing");
      recordsSummary.textContent = query ? "正在查找…" : "正在加载…";
    } else {
      tableWrap.hidden = false;
      loadErrorPanel.hidden = true;
      ledgerFooter.hidden = true;
      recordsSummary.textContent = "正在翻开记录簿…";
      showLoadingRow();
    }

    try {
      const params = new URLSearchParams();
      if (query) params.set("q", query);
      params.set("page", String(state.page));
      const data = await api(`/api/admin/records?${params.toString()}`, {
        signal: controller.signal,
      });
      if (sequence !== loadSequence) return;

      if (state.page > data.totalPages) {
        if (data.total === 0) {
          state.page = 1;
        } else {
          state.page = data.totalPages;
          return loadRecords();
        }
      }
      state.items = data.items;
      state.total = data.total;
      state.page = data.total === 0 ? 1 : data.page;
      state.pageSize = data.pageSize;
      state.totalPages = data.totalPages;
      state.query = query;
      renderRecords();
    } catch (error) {
      if (error?.name === "AbortError" || sequence !== loadSequence) return;
      if (error?.status === 401) return;
      state.items = [];
      state.total = 0;
      state.totalPages = 1;
      state.query = query;
      panel.classList.remove("is-refreshing");
      showLoadError(error?.message);
    } finally {
      if (sequence === loadSequence) {
        panel.setAttribute("aria-busy", "false");
        panel.classList.remove("is-refreshing");
      }
    }
  }

  function buildEmptyState() {
    const row = make("tr", "table-empty-row");
    const cell = make("td");
    cell.colSpan = 5;
    const empty = make("div", "table-empty");
    const mark = make("span", "empty-ticket-mark");
    mark.setAttribute("aria-hidden", "true");
    const hasQuery = Boolean(state.query);
    const title = make("p", "empty-title", hasQuery ? "没有找到这个姓名" : "票册还是空的");
    const copy = make(
      "p",
      "empty-copy",
      hasQuery
        ? `没有与「${state.query}」相关的记录。换个名字，或清空搜索再看看。`
        : "点击“新增票签”，为存票小屋添上第一张票吧。",
    );
    const action = make(
      "button",
      "empty-action",
      hasQuery ? "清空搜索，查看全部记录" : "新增第一条记录",
    );
    action.type = "button";
    action.dataset.action = hasQuery ? "clear-search" : "empty-add";
    empty.append(mark, title, copy, action);
    cell.append(empty);
    row.append(cell);
    return row;
  }

  function renderRecords() {
    loadErrorPanel.hidden = true;
    tableWrap.hidden = false;
    recordsBody.replaceChildren();

    if (state.items.length === 0) {
      recordsBody.append(buildEmptyState());
      ledgerFooter.hidden = true;
      recordsSummary.textContent = state.query
        ? `没有找到与“${state.query}”相关的记录`
        : "共 0 条记录";
      return;
    }

    const fragment = document.createDocumentFragment();
    for (const item of state.items) {
      const row = make("tr");
      row.dataset.recordId = String(item.id);

      const nameCell = make("td", "cell-name");
      nameCell.append(make("span", "record-name-text", item.name));
      if (Number(item.level) === 2) {
        const levelBadge = make("span", "level-badge level-badge--2", "2 级");
        levelBadge.title = "查询命中时展示等级特效";
        nameCell.append(levelBadge);
      }
      const hasNumber = item.number !== null && item.number !== undefined;
      const numberCell = make(
        "td",
        `cell-number${hasNumber ? "" : " cell-number--empty"}${hasNumber && item.number < 0 ? " is-negative" : ""}`,
        hasNumber ? numberFormatter.format(item.number) : "—",
      );
      if (!hasNumber) {
        numberCell.setAttribute("aria-label", "无主数字，仅有状态附注");
      }

      const annotationCell = make("td", "cell-annotations");
      if (item.tag) {
        annotationCell.append(make("span", `admin-tag admin-tag--${tagTone(item.tag)}`, item.tag));
      }
      if (item.detail) {
        annotationCell.append(make("span", "cell-detail-text", item.detail));
      }
      if (!item.tag && !item.detail) {
        annotationCell.append(make("span", "cell-annotation-empty", "—"));
      }

      const updatedCell = make("td", "cell-updated");
      updatedCell.append(make("span", "cell-updated-caption", "更新于 "));
      const time = make("time", "", formatTimestamp(item.updatedAt));
      time.dateTime = item.updatedAt;
      updatedCell.append(time);

      const actionsCell = make("td", "cell-actions");
      const edit = make("button", "row-action", "编辑");
      edit.type = "button";
      edit.dataset.action = "edit";
      edit.dataset.id = String(item.id);
      edit.setAttribute("aria-label", `编辑 ${item.name} 的记录`);
      const remove = make("button", "row-action row-action--delete", "删除");
      remove.type = "button";
      remove.dataset.action = "delete";
      remove.dataset.id = String(item.id);
      remove.setAttribute("aria-label", `删除 ${item.name} 的记录`);
      actionsCell.append(edit, remove);

      row.append(nameCell, numberCell, annotationCell, updatedCell, actionsCell);
      fragment.append(row);
    }
    recordsBody.append(fragment);

    recordsSummary.textContent = state.query
      ? `找到 ${state.total} 条与“${state.query}”相关的记录`
      : `共 ${state.total} 条记录`;
    const start = (state.page - 1) * state.pageSize + 1;
    const end = Math.min(state.page * state.pageSize, state.total);
    paginationSummary.textContent = `显示第 ${start}–${end} 条，共 ${state.total} 条`;
    pageIndicator.textContent = `第 ${state.page} / ${state.totalPages} 页`;
    previousPage.disabled = state.page <= 1;
    nextPage.disabled = state.page >= state.totalPages;
    ledgerFooter.hidden = false;
  }

  // ---- Search and pagination -------------------------------------------

  searchInput.addEventListener("input", () => {
    updateSearchClear();
    state.page = 1;
    window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(loadRecords, 240);
  });

  searchForm.addEventListener("submit", (event) => {
    event.preventDefault();
    window.clearTimeout(searchTimer);
    state.page = 1;
    loadRecords();
  });

  searchClear.addEventListener("click", () => {
    window.clearTimeout(searchTimer);
    searchInput.value = "";
    updateSearchClear();
    state.page = 1;
    loadRecords();
    searchInput.focus();
  });

  previousPage.addEventListener("click", () => {
    if (state.page <= 1) return;
    state.page -= 1;
    loadRecords();
  });

  nextPage.addEventListener("click", () => {
    if (state.page >= state.totalPages) return;
    state.page += 1;
    loadRecords();
  });

  recordsBody.addEventListener("click", (event) => {
    if (!(event.target instanceof Element)) return;
    const trigger = event.target.closest("[data-action]");
    if (!trigger) return;
    const action = trigger.dataset.action;
    if (action === "clear-search") {
      window.clearTimeout(searchTimer);
      searchInput.value = "";
      updateSearchClear();
      state.page = 1;
      loadRecords();
      searchInput.focus();
      return;
    }
    if (action === "empty-add") {
      openRecordDialog(null);
      return;
    }
    const id = Number(trigger.dataset.id);
    const record = state.items.find((item) => item.id === id);
    if (!record) return;
    if (action === "edit") openRecordDialog(record);
    if (action === "delete") openDeleteDialog(record);
  });

  loadErrorPanel.addEventListener("click", (event) => {
    if (!(event.target instanceof Element)) return;
    if (event.target.closest('[data-action="retry-load"]')) {
      state.page = 1;
      loadRecords();
    }
  });

  // ---- Add / edit dialog ------------------------------------------------

  function setFieldError(field, input, errorNode, message) {
    field.classList.add("has-error");
    input.setAttribute("aria-invalid", "true");
    errorNode.textContent = message;
    errorNode.hidden = false;
  }

  function clearFieldError(field, input, errorNode) {
    field.classList.remove("has-error");
    input.removeAttribute("aria-invalid");
    errorNode.textContent = "";
    errorNode.hidden = true;
  }

  function clearRecordFormErrors() {
    clearFieldError(recordNameField, recordName, recordNameError);
    clearFieldError(recordNumberField, recordNumber, recordNumberError);
    clearFieldError(recordTagField, recordTag, recordTagError);
    clearFieldError(recordDetailField, recordDetail, recordDetailError);
    clearFieldError(recordLevelField, recordLevel, recordLevelError);
    recordFormError.hidden = true;
    recordFormError.textContent = "";
  }

  function showRecordFormError(message) {
    recordFormError.textContent = message;
    recordFormError.hidden = false;
  }

  function parseNumberText(raw) {
    const text = String(raw)
      .normalize("NFKC")
      .replace(/[−–—]/gu, "-")
      .trim()
      .replace(/[,，\s_]/gu, "");
    if (text === "") return { ok: true, value: null };
    if (!/^-?\d+$/u.test(text)) {
      return { ok: false, error: "存票数字必须是整数，可带负号，不能有小数点或其他文字。" };
    }
    const big = BigInt(text);
    if (big > MAX_NUMBER || big < -MAX_NUMBER) {
      return { ok: false, error: "数字太大，请检查是否输入正确。" };
    }
    const value = Number(big);
    return { ok: true, value: value === 0 ? 0 : value };
  }

  function validateRecordForm() {
    clearRecordFormErrors();
    const name = displayForm(recordName.value);
    const tag = displayForm(recordTag.value);
    const detail = displayForm(recordDetail.value);
    let firstInvalid = null;
    if ([...name].length === 0) {
      setFieldError(recordNameField, recordName, recordNameError, "请输入姓名。");
      firstInvalid = recordName;
    } else if ([...name].length > 40) {
      setFieldError(recordNameField, recordName, recordNameError, "姓名最多 40 个字。");
      firstInvalid = recordName;
    }
    const number = parseNumberText(recordNumber.value);
    if (!number.ok) {
      setFieldError(recordNumberField, recordNumber, recordNumberError, number.error);
      firstInvalid ??= recordNumber;
    }
    if ([...tag].length > 12) {
      setFieldError(recordTagField, recordTag, recordTagError, "标签最多 12 个字。");
      firstInvalid ??= recordTag;
    }
    if ([...detail].length > 160) {
      setFieldError(recordDetailField, recordDetail, recordDetailError, "附注最多 160 个字。");
      firstInvalid ??= recordDetail;
    }
    const levelValue = Number(recordLevel.value);
    if (![1, 2].includes(levelValue)) {
      setFieldError(recordLevelField, recordLevel, recordLevelError, "等级只能是 1 级或 2 级。");
      firstInvalid ??= recordLevel;
    }
    if (number.ok && number.value === null && detail.length === 0) {
      setFieldError(
        recordDetailField,
        recordDetail,
        recordDetailError,
        "没有存票数字时，请填写附注或状态，例如：插/反（1）。",
      );
      firstInvalid ??= recordDetail;
    }
    if (firstInvalid) {
      firstInvalid.focus();
      return null;
    }
    return { name, number: number.value, tag, detail, level: levelValue };
  }

  function setRecordSaving(value) {
    recordSubmitting = value;
    recordName.disabled = value;
    recordNumber.disabled = value;
    recordTag.disabled = value;
    recordDetail.disabled = value;
    recordLevel.disabled = value;
    recordClose.disabled = value;
    recordCancel.disabled = value;
    recordSave.disabled = value;
    recordSave.classList.toggle("is-loading", value);
    recordSave.setAttribute("aria-busy", value ? "true" : "false");
    recordSaveLabel.textContent = value
      ? recordMode === "edit"
        ? "正在保存"
        : "正在新增"
      : recordMode === "edit"
        ? "保存修改"
        : "保存记录";
  }

  function openRecordDialog(record) {
    if (recordDialog.open || deleteDialog.open) return;
    recordMode = record ? "edit" : "create";
    activeRecord = record;
    recordForm.reset();
    clearRecordFormErrors();
    setRecordSaving(false);
    recordDialogTitle.textContent = record ? "编辑记录" : "新增记录";
    recordSaveLabel.textContent = record ? "保存修改" : "保存记录";
    recordClose.setAttribute("aria-label", record ? "关闭编辑记录窗口" : "关闭新增记录窗口");
    if (record) {
      recordName.value = record.name;
      recordNumber.value = record.number === null ? "" : String(record.number);
      recordTag.value = record.tag || "";
      recordDetail.value = record.detail || "";
    }
    recordLevel.value = String(record ? (record.level ?? 1) : 1);
    recordDialog.showModal();
    document.documentElement.classList.add("dialog-open");
    requestAnimationFrame(() => {
      recordName.focus();
      if (record) recordName.select();
    });
  }

  function closeRecordDialog() {
    if (recordSubmitting) return;
    recordDialog.close("cancel");
  }

  recordDialog.addEventListener("cancel", (event) => {
    if (recordSubmitting) event.preventDefault();
  });
  recordDialog.addEventListener("click", (event) => {
    if (event.target === recordDialog && !recordSubmitting) recordDialog.close("backdrop");
  });
  recordDialog.addEventListener("close", () => {
    clearRecordFormErrors();
    recordForm.reset();
    recordName.disabled = false;
    recordNumber.disabled = false;
    recordTag.disabled = false;
    recordDetail.disabled = false;
    recordLevel.disabled = false;
    recordClose.disabled = false;
    recordCancel.disabled = false;
    recordSave.disabled = false;
    recordSave.classList.remove("is-loading");
    recordSave.setAttribute("aria-busy", "false");
    recordSubmitting = false;
    activeRecord = null;
    if (!deleteDialog.open) document.documentElement.classList.remove("dialog-open");
  });

  recordClose.addEventListener("click", closeRecordDialog);
  recordCancel.addEventListener("click", closeRecordDialog);

  recordName.addEventListener("input", () => {
    clearFieldError(recordNameField, recordName, recordNameError);
    recordFormError.hidden = true;
  });
  recordNumber.addEventListener("input", () => {
    clearFieldError(recordNumberField, recordNumber, recordNumberError);
    recordFormError.hidden = true;
  });
  recordTag.addEventListener("input", () => {
    clearFieldError(recordTagField, recordTag, recordTagError);
    recordFormError.hidden = true;
  });
  recordDetail.addEventListener("input", () => {
    clearFieldError(recordDetailField, recordDetail, recordDetailError);
    recordFormError.hidden = true;
  });
  recordLevel.addEventListener("change", () => {
    clearFieldError(recordLevelField, recordLevel, recordLevelError);
    recordFormError.hidden = true;
  });

  recordForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (recordSubmitting) return;
    const checked = validateRecordForm();
    if (!checked) return;
    const mode = recordMode;
    const recordId = activeRecord?.id ?? null;
    setRecordSaving(true);
    try {
      let result;
      if (mode === "create") {
        result = await api("/api/admin/records", { method: "POST", body: checked });
      } else {
        result = await api(`/api/admin/records/${recordId}`, { method: "PUT", body: checked });
      }
      const savedName = result.item.name;
      recordDialog.close("saved");
      showToast(mode === "create" ? `已新增「${savedName}」` : `已保存「${savedName}」的修改`);
      if (mode === "create") {
        window.clearTimeout(searchTimer);
        searchInput.value = "";
        updateSearchClear();
        state.page = 1;
      }
      await loadRecords();
    } catch (error) {
      if (error?.status === 401) return;
      if (error?.code === "DUPLICATE_NAME") {
        setFieldError(
          recordNameField,
          recordName,
          recordNameError,
          "已有相同姓名的记录。请关闭窗口，在列表中找到原记录后直接编辑。",
        );
        recordName.focus();
        recordName.select();
      } else if (error?.status === 422 && error.fields) {
        if (error.fields.name) setFieldError(recordNameField, recordName, recordNameError, error.fields.name);
        if (error.fields.number) {
          setFieldError(recordNumberField, recordNumber, recordNumberError, error.fields.number);
        }
        if (error.fields.tag) {
          setFieldError(recordTagField, recordTag, recordTagError, error.fields.tag);
        }
        if (error.fields.detail) {
          setFieldError(recordDetailField, recordDetail, recordDetailError, error.fields.detail);
        }
        if (error.fields.level) {
          setFieldError(recordLevelField, recordLevel, recordLevelError, error.fields.level);
        }
        recordName.focus();
      } else if (error?.status === 404) {
        recordDialog.close("missing");
        showToast("这条记录已不存在，列表已为你刷新。", "error");
        await loadRecords();
      } else {
        showRecordFormError(error?.message || "没有保存成功，请稍后再试。");
      }
    } finally {
      if (recordDialog.open) setRecordSaving(false);
    }
  });

  // ---- Delete dialog ----------------------------------------------------

  function setDeleteBusy(value) {
    deleteSubmitting = value;
    deleteClose.disabled = value;
    deleteCancel.disabled = value;
    deleteConfirm.disabled = value;
    deleteConfirm.classList.toggle("is-loading", value);
    deleteConfirm.setAttribute("aria-busy", value ? "true" : "false");
    deleteConfirmLabel.textContent = value ? "正在删除" : "确认删除";
  }

  function openDeleteDialog(record) {
    if (recordDialog.open || deleteDialog.open) return;
    deletingRecord = record;
    deleteError.hidden = true;
    deleteError.textContent = "";
    deleteNamePreview.textContent = record.name;
    if (record.number === null) {
      deleteNumberPreview.textContent = record.detail || "仅有状态附注";
    } else {
      deleteNumberPreview.textContent = `${numberFormatter.format(record.number)}${record.tag ? `（${record.tag}）` : ""}${record.detail ? ` · ${record.detail}` : ""}`;
    }
    setDeleteBusy(false);
    deleteDialog.showModal();
    document.documentElement.classList.add("dialog-open");
    requestAnimationFrame(() => deleteCancel.focus());
  }

  function closeDeleteDialog() {
    if (deleteSubmitting) return;
    deleteDialog.close("cancel");
  }

  deleteDialog.addEventListener("cancel", (event) => {
    if (deleteSubmitting) event.preventDefault();
  });
  deleteDialog.addEventListener("click", (event) => {
    if (event.target === deleteDialog && !deleteSubmitting) deleteDialog.close("backdrop");
  });
  deleteDialog.addEventListener("close", () => {
    deleteClose.disabled = false;
    deleteCancel.disabled = false;
    deleteConfirm.disabled = false;
    deleteConfirm.classList.remove("is-loading");
    deleteConfirm.setAttribute("aria-busy", "false");
    deleteSubmitting = false;
    deletingRecord = null;
    if (!recordDialog.open) document.documentElement.classList.remove("dialog-open");
  });

  deleteClose.addEventListener("click", closeDeleteDialog);
  deleteCancel.addEventListener("click", closeDeleteDialog);

  deleteConfirm.addEventListener("click", async () => {
    if (deleteSubmitting || !deletingRecord) return;
    const record = deletingRecord;
    deleteError.hidden = true;
    setDeleteBusy(true);
    try {
      await api(`/api/admin/records/${record.id}`, { method: "DELETE" });
      deleteDialog.close("deleted");
      showToast(`已删除「${record.name}」`);
      await loadRecords();
    } catch (error) {
      if (error?.status === 401) return;
      if (error?.status === 404) {
        deleteDialog.close("missing");
        showToast("这条记录已经不存在，列表已为你刷新。", "error");
        await loadRecords();
      } else {
        deleteError.textContent = error?.message || "没有删除成功，请稍后再试。";
        deleteError.hidden = false;
      }
    } finally {
      if (deleteDialog.open) setDeleteBusy(false);
    }
  });

  // ---- Header actions and startup ---------------------------------------

  addButton.addEventListener("click", () => openRecordDialog(null));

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

  updateSearchClear();
  ledgerFooter.hidden = true;
  loadRecords();
})();
