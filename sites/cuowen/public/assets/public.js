(() => {
  "use strict";

  const form = document.getElementById("search-form");
  const input = document.getElementById("name-input");
  const hint = document.getElementById("search-hint");
  const button = document.getElementById("search-button");
  const buttonLabel = button.querySelector(".search-button-label");
  const region = document.getElementById("result-region");
  const field = form.querySelector(".search-field");
  const levelEffectStage = document.getElementById("level-effect-stage");
  const levelEffectImage = document.getElementById("level-effect-image");

  const defaultHint = hint.textContent;
  const idleMarkup = region.innerHTML;
  const numberFormatter = new Intl.NumberFormat("zh-CN");
  const canAnimate = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const mobileViewport = window.matchMedia("(max-width: 900px)");
  const BUTTERFLY = "/assets/stickers/butterfly-mark.svg";
  const ETHEREAL = "/assets/stickers/butterfly-ethereal.webp";
  const INK = "/assets/stickers/butterfly-ink.webp";
  const PORTRAIT = "/assets/stickers/butterfly-avatar.webp";

  let requestSequence = 0;
  let currentController = null;
  let numberFrame = 0;
  let levelEffectSequence = 0;
  let levelEffectObjectUrl = null;
  let levelEffectTimers = [];

  function displayForm(value) {
    return String(value)
      .normalize("NFC")
      .replace(/[\u0000-\u001f\u007f]/gu, " ")
      .trim()
      .replace(/\s+/gu, " ");
  }

  function make(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function makeSticker(source, className, alt = "") {
    const image = make("img", className);
    image.src = source;
    image.alt = alt;
    image.draggable = false;
    return image;
  }

  function clearLevelEffectTimers() {
    for (const timer of levelEffectTimers) window.clearTimeout(timer);
    levelEffectTimers = [];
  }

  function clearLevelEffect() {
    levelEffectSequence += 1;
    clearLevelEffectTimers();
    if (levelEffectObjectUrl) {
      URL.revokeObjectURL(levelEffectObjectUrl);
      levelEffectObjectUrl = null;
    }
    if (!levelEffectStage || !levelEffectImage) return;
    levelEffectStage.classList.remove("is-active");
    levelEffectStage.hidden = true;
    levelEffectImage.onload = null;
    levelEffectImage.onerror = null;
    levelEffectImage.removeAttribute("src");
  }

  /**
   * 计算 GIF 完整播放一遍的时长（毫秒）：逐个读取图像帧并累加 Graphic Control Extension
   * 的帧延迟；0/1 厘秒按浏览器惯例按 100ms 处理。解析失败返回 0。
   */
  function gifCycleDurationMs(buffer) {
    const bytes = new Uint8Array(buffer);
    if (bytes.length < 14) return 0;
    const signature = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3], bytes[4], bytes[5]);
    if (signature !== "GIF87a" && signature !== "GIF89a") return 0;
    const packed = bytes[10];
    let position = 13;
    if (packed & 0x80) position += 3 * (1 << ((packed & 0x07) + 1));
    const skipSubBlocks = () => {
      while (position < bytes.length) {
        const size = bytes[position];
        position += 1;
        if (size === 0) break;
        position += size;
      }
    };
    let totalCentiseconds = 0;
    let pendingDelay = 0;
    let frames = 0;
    while (position < bytes.length) {
      const marker = bytes[position];
      position += 1;
      if (marker === 0x3b) break;
      if (marker === 0x21) {
        if (position >= bytes.length) break;
        const label = bytes[position];
        position += 1;
        if (label === 0xf9 && bytes[position] === 4 && position + 4 <= bytes.length) {
          pendingDelay = bytes[position + 2] | (bytes[position + 3] << 8);
        }
        skipSubBlocks();
      } else if (marker === 0x2c) {
        if (position + 9 > bytes.length) break;
        const imagePacked = bytes[position + 8];
        position += 9;
        if (imagePacked & 0x80) position += 3 * (1 << ((imagePacked & 0x07) + 1));
        if (position >= bytes.length) break;
        position += 1; // LZW minimum code size
        skipSubBlocks();
        totalCentiseconds += pendingDelay <= 1 ? 10 : pendingDelay;
        pendingDelay = 0;
        frames += 1;
      } else {
        return 0;
      }
    }
    return frames > 0 ? totalCentiseconds * 10 : 0;
  }

  async function applyLevelEffect(level) {
    clearLevelEffect();
    const numericLevel = Number(level);
    if (!canAnimate || !Number.isFinite(numericLevel) || numericLevel < 2) return;
    if (!levelEffectStage || !levelEffectImage) return;
    const sequence = levelEffectSequence;
    try {
      const response = await fetch(`/api/public/level-effects/${encodeURIComponent(String(numericLevel))}`, {
        cache: "no-cache",
        headers: { Accept: "image/gif" },
      });
      if (sequence !== levelEffectSequence || !response.ok) {
        try { await response.body?.cancel(); } catch { /* 忽略取消失败 */ }
        return;
      }
      const buffer = await response.arrayBuffer();
      if (sequence !== levelEffectSequence) return;
      const durationMs = gifCycleDurationMs(buffer) || 6000;
      const objectUrl = URL.createObjectURL(new Blob([buffer], { type: "image/gif" }));
      if (sequence !== levelEffectSequence) {
        URL.revokeObjectURL(objectUrl);
        return;
      }
      levelEffectObjectUrl = objectUrl;
      levelEffectImage.onload = () => {
        if (sequence !== levelEffectSequence) return;
        levelEffectStage.hidden = false;
        requestAnimationFrame(() => {
          if (sequence === levelEffectSequence) levelEffectStage.classList.add("is-active");
        });
        const hideTimer = window.setTimeout(() => {
          if (sequence === levelEffectSequence) clearLevelEffect();
        }, durationMs + 40);
        levelEffectTimers.push(hideTimer);
      };
      levelEffectImage.onerror = () => {
        if (sequence === levelEffectSequence) clearLevelEffect();
      };
      levelEffectImage.src = objectUrl;
    } catch {
      if (sequence === levelEffectSequence) clearLevelEffect();
    }
  }

  function cancelNumberFrame() {
    if (numberFrame) {
      cancelAnimationFrame(numberFrame);
      numberFrame = 0;
    }
  }

  function setInputError(message) {
    field.classList.add("is-invalid");
    input.setAttribute("aria-invalid", "true");
    hint.textContent = message;
    hint.classList.add("is-error");
  }

  function clearInputError() {
    if (!field.classList.contains("is-invalid")) return;
    field.classList.remove("is-invalid");
    input.removeAttribute("aria-invalid");
    hint.textContent = defaultHint;
    hint.classList.remove("is-error");
  }

  function setLoading(nextLoading) {
    form.classList.toggle("is-loading", nextLoading);
    button.disabled = nextLoading;
    buttonLabel.textContent = nextLoading ? "寻票中" : "寻票";
    input.setAttribute("aria-busy", nextLoading ? "true" : "false");
  }

  function updateAddress(displayQuery) {
    const url = new URL(window.location.href);
    if (displayQuery) url.searchParams.set("q", displayQuery);
    else url.searchParams.delete("q");
    window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
  }

  function renderIdle() {
    cancelNumberFrame();
    clearLevelEffect();
    region.innerHTML = idleMarkup;
    region.setAttribute("aria-busy", "false");
  }

  function renderLoading() {
    cancelNumberFrame();
    clearLevelEffect();
    region.setAttribute("aria-busy", "true");
    const wrapper = make("div", "loading-result");
    wrapper.setAttribute("aria-hidden", "true");
    const orbit = make("div", "loading-orbit");
    orbit.append(make("span", "loading-ring"));
    orbit.append(makeSticker(ETHEREAL, "loading-butterfly"));
    wrapper.append(orbit, make("p", "loading-copy", "夜蝶正在票册里寻找你的名字…"));
    region.replaceChildren(wrapper);
  }

  function tagTone(tag) {
    switch (tag) {
      case "吉":
        return "gold";
      case "折":
        return "violet";
      case "原":
        return "crimson";
      default:
        return "plain";
    }
  }

  function makeTag(tag) {
    if (!tag) return null;
    return make("span", `ticket-tag ticket-tag--${tagTone(tag)}`, tag);
  }

  function numberSizeClass(formatted) {
    if (formatted.length <= 6) return "";
    if (formatted.length <= 9) return "ticket-number--medium";
    if (formatted.length <= 12) return "ticket-number--long";
    return "ticket-number--xlong";
  }

  function startNumberReveal(node, target, formatted) {
    if (!canAnimate || target === 0) {
      node.textContent = formatted;
      return;
    }
    node.textContent = numberFormatter.format(0);
    let startedAt = null;
    const duration = 720;
    const tick = (now) => {
      if (startedAt === null) startedAt = now;
      const progress = Math.min((now - startedAt) / duration, 1);
      const eased = 1 - Math.pow(1 - progress, 3);
      node.textContent = numberFormatter.format(Math.round(target * eased));
      if (progress < 1) numberFrame = requestAnimationFrame(tick);
      else {
        numberFrame = 0;
        node.textContent = formatted;
      }
    };
    numberFrame = requestAnimationFrame(tick);
  }

  function detailPieces(detail) {
    return String(detail || "")
      .split(/\s*·\s*/u)
      .map((piece) => piece.trim())
      .filter(Boolean);
  }

  function makeDetailList(detail, className) {
    const list = make("div", className);
    for (const piece of detailPieces(detail)) list.append(make("span", "detail-chip", piece));
    return list;
  }

  function buildTicket(result) {
    const hasNumber = result.number !== null && result.number !== undefined;
    const formatted = hasNumber ? numberFormatter.format(result.number) : "";
    const ticket = make("article", "ticket ticket--result");

    const mascot = makeSticker(PORTRAIT, "ticket-mascot");
    mascot.setAttribute("aria-hidden", "true");

    const head = make("div", "ticket-head");
    const eyebrow = make("span", "ticket-eyebrow", "夜蝶寻到");
    const nameRow = make("div", "ticket-title-row");
    nameRow.append(make("strong", "ticket-name", result.name));
    const tag = makeTag(result.tag);
    if (tag) nameRow.append(tag);
    head.append(eyebrow, make("span", "ticket-label", "姓名"), nameRow);

    const details = make("div", "ticket-number-wrap");
    let numberNode = null;
    if (hasNumber) {
      const numberClass = `ticket-number ${numberSizeClass(formatted)}`.trim();
      numberNode = make("span", `${numberClass}${result.number < 0 ? " is-negative" : ""}`, formatted);
      numberNode.setAttribute("aria-hidden", "true");
      const spoken = make("span", "sr-only", `存票数字是 ${formatted}。`);
      details.append(make("span", "ticket-number-label", "存票数字"), numberNode, spoken);
    } else {
      const spoken = make("span", "sr-only", `存票状态：${result.detail}。`);
      details.append(make("span", "ticket-number-label", "存票状态"), make("strong", "ticket-status", result.detail), spoken);
    }

    if (hasNumber && result.detail) {
      const note = make("div", "ticket-detail");
      note.append(make("span", "ticket-detail-label", "附注"), makeDetailList(result.detail, "ticket-detail-list"));
      details.append(note);
    }

    const wish = make("p", "ticket-wish", "夜蝶已为你落印，愿好运与星光都属于你。");
    ticket.append(mascot, head, details, wish);
    return { ticket, numberNode, target: hasNumber ? result.number : 0, formatted };
  }

  function makeEmptyState(displayQuery) {
    const empty = make("div", "empty-result");
    const art = make("div", "empty-art");
    art.setAttribute("aria-hidden", "true");
    const halo = make("span", "empty-halo");
    const mascot = makeSticker(PORTRAIT, "empty-mascot");
    art.append(halo, mascot, make("span", "empty-q empty-q--one", "?"), make("span", "empty-q empty-q--two", "?"));
    const title = make("h3");
    title.append(
      document.createTextNode("夜蝶没有找到「"),
      make("span", "empty-query", displayQuery),
      document.createTextNode("」"),
    );
    empty.append(
      art,
      title,
      make("p", "", "名字是不是写错啦？检查一下，或只输入其中几个字再试试。"),
    );
    return empty;
  }

  function buildRelated(results, total, limited, followsTicket) {
    const related = make(
      "section",
      `related-results${followsTicket ? "" : " related-results--first"}`,
    );
    const head = make("div", "related-head");
    const emblem = makeSticker(ETHEREAL, "related-emblem");
    emblem.setAttribute("aria-hidden", "true");
    const copy = make("div");
    copy.append(
      make("h3", "", followsTicket ? `还有 ${total} 条相关记录` : `找到 ${total} 条相关记录`),
      make(
        "p",
        "",
        followsTicket
          ? "若夜蝶引错了方向，点一下下面的名字就能查看他的票签。"
          : "点一下名字，看看哪一个才是你要找的那张夜蝶票签。",
      ),
    );
    head.append(emblem, copy);

    const ledger = make("ol", "result-ledger");
    for (const item of results) {
      const listItem = make("li", "ledger-item");
      const row = make("button", "ledger-row");
      row.type = "button";
      row.dataset.searchName = item.name;
      row.setAttribute("aria-label", `查看 ${item.name} 的存票票签`);
      const top = make("span", "ledger-top");
      const person = make("span", "ledger-person");
      const firstCharacter = Array.from(displayForm(item.name))[0] || "蝶";
      const avatar = make("span", "ledger-avatar", firstCharacter.toUpperCase());
      avatar.setAttribute("aria-hidden", "true");
      person.append(avatar, make("span", "ledger-name", item.name));
      const tag = makeTag(item.tag);
      if (tag) person.append(tag);
      const hasNumber = item.number !== null && item.number !== undefined;
      top.append(
        person,
        hasNumber
          ? make("span", `ledger-number${item.number < 0 ? " is-negative" : ""}`, numberFormatter.format(item.number))
          : make("span", "ledger-status", item.detail),
      );
      row.append(top);
      if (hasNumber && item.detail) {
        row.append(make("span", "ledger-detail", item.detail));
      }
      listItem.append(row);
      ledger.append(listItem);
    }
    related.append(head, ledger);
    if (limited) {
      related.append(
        make("p", "result-limit", "匹配太多啦，先展示前 20 条，请输入更完整的姓名。"),
      );
    }
    return related;
  }

  function renderResults(data, displayQuery) {
    cancelNumberFrame();
    clearLevelEffect();
    const results = Array.isArray(data.results) ? data.results : [];
    const total = Number.isFinite(data.total) ? data.total : results.length;
    const normalizedQuery = displayQuery.toLowerCase();

    if (results.length === 0) {
      region.replaceChildren(makeEmptyState(displayQuery));
      region.setAttribute("aria-busy", "false");
      bringResultIntoView();
      return;
    }

    const exactIndex = results.findIndex(
      (item) => displayForm(item.name).toLowerCase() === normalizedQuery,
    );
    const fragment = document.createDocumentFragment();

    if (results.length === 1 || exactIndex !== -1) {
      const mainResult = exactIndex !== -1 ? results[exactIndex] : results[0];
      const built = buildTicket(mainResult);
      fragment.append(built.ticket);
      const others = results.filter((item) => item !== mainResult);
      if (others.length > 0) {
        fragment.append(buildRelated(others, Math.max(0, total - 1), Boolean(data.limited), true));
      } else if (data.limited) {
        fragment.append(make("p", "result-limit", "匹配太多啦，先展示前 20 条，请输入更完整的姓名。"));
      }
      region.replaceChildren(fragment);
      region.setAttribute("aria-busy", "false");
      if (built.numberNode) startNumberReveal(built.numberNode, built.target, built.formatted);
      applyLevelEffect(mainResult.level);
    } else {
      region.replaceChildren(buildRelated(results, total, Boolean(data.limited), false));
      region.setAttribute("aria-busy", "false");
    }
    bringResultIntoView();
  }

  function renderError(message) {
    cancelNumberFrame();
    clearLevelEffect();
    const box = make("div", "load-error");
    const butterfly = makeSticker(INK, "error-butterfly");
    butterfly.setAttribute("aria-hidden", "true");
    box.append(
      butterfly,
      make("h3", "", "夜风太急，这次没有查成功"),
      make("p", "", message || "请检查网络后再试一次。"),
    );
    const retry = make("button", "retry-button", "再试一次");
    retry.type = "button";
    retry.dataset.retry = "";
    box.append(retry);
    region.replaceChildren(box);
    region.setAttribute("aria-busy", "false");
    bringResultIntoView();
  }

  function bringResultIntoView() {
    requestAnimationFrame(() => {
      const rectangle = region.getBoundingClientRect();
      if (rectangle.bottom > window.innerHeight - 8) {
        region.scrollIntoView({
          behavior: canAnimate ? "smooth" : "auto",
          block: "nearest",
        });
      }
    });
  }

  async function runSearch(displayQuery, { updateUrl = true, blurOnMobile = false } = {}) {
    const query = displayForm(displayQuery);
    if (!query) {
      setInputError("请先输入姓名。");
      input.focus();
      return;
    }
    clearInputError();
    const normalizedQuery = query.toLowerCase();
    if (updateUrl) updateAddress(query);
    if (blurOnMobile && mobileViewport.matches) input.blur();

    if (currentController) currentController.abort();
    const controller = new AbortController();
    currentController = controller;
    const sequence = ++requestSequence;
    setLoading(true);
    renderLoading();

    try {
      const response = await fetch(`/api/search?q=${encodeURIComponent(query)}`, {
        method: "GET",
        headers: { Accept: "application/json" },
        cache: "no-store",
        signal: controller.signal,
      });
      let payload = null;
      try {
        payload = await response.json();
      } catch {
        payload = null;
      }
      if (sequence !== requestSequence) return;
      if (!response.ok) {
        setLoading(false);
        renderError(payload?.error?.message || "查询没有成功，请稍后再试。");
        return;
      }
      setLoading(false);
      if (displayForm(input.value).toLowerCase() !== normalizedQuery) {
        renderIdle();
        return;
      }
      renderResults(payload, query);
    } catch (error) {
      if (error?.name === "AbortError") return;
      if (sequence !== requestSequence) return;
      setLoading(false);
      renderError("网络似乎不太稳，请检查连接后再试一次。");
    }
  }

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const query = displayForm(input.value);
    if (!query) {
      setInputError("请先输入姓名。");
      input.focus();
      return;
    }
    if ([...query].length > 40) {
      setInputError("姓名最多 40 个字。");
      input.focus();
      return;
    }
    input.value = query;
    runSearch(query, { blurOnMobile: true });
  });

  input.addEventListener("input", clearInputError);

  region.addEventListener("click", (event) => {
    if (!(event.target instanceof Element)) return;
    const pick = event.target.closest("[data-search-name]");
    if (pick) {
      const name = displayForm(pick.dataset.searchName || "");
      if (!name) return;
      input.value = name;
      runSearch(name, { blurOnMobile: true });
      return;
    }
    if (!event.target.closest("[data-retry]")) return;
    const query = displayForm(input.value);
    if (query) runSearch(query, { blurOnMobile: false });
  });

  // ---- Price list and payment QR dialogs --------------------------------

  const serviceDialogs = {
    price: document.getElementById("price-dialog"),
    payment: document.getElementById("payment-dialog"),
  };
  const priceBody = document.getElementById("price-dialog-body");
  const paymentBody = document.getElementById("payment-dialog-body");
  const serviceRequests = {
    price: { sequence: 0, controller: null },
    payment: { sequence: 0, controller: null },
  };
  const paymentProviders = [
    { id: "wechat", label: "微信支付" },
    { id: "alipay", label: "支付宝" },
  ];

  function makeSvgIcon() {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", "M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h2.5v2.5H14zM17.5 17.5H20V20h-2.5z");
    path.setAttribute("fill", "none");
    path.setAttribute("stroke", "currentColor");
    path.setAttribute("stroke-width", "1.5");
    path.setAttribute("stroke-linejoin", "round");
    svg.append(path);
    return svg;
  }

  function makeDialogState({ title, message, action = "", actionAttribute = "", loading = false }) {
    const box = make("div", `fan-dialog-state${loading ? " fan-dialog-state--loading" : ""}`);
    const butterfly = makeSticker(BUTTERFLY, "");
    butterfly.alt = "";
    box.append(butterfly);
    if (title) box.append(make("h3", "", title));
    if (message) box.append(make("p", "", message));
    if (action && actionAttribute) {
      const button = make("button", "fan-dialog-action", action);
      button.type = "button";
      button.setAttribute(actionAttribute, "");
      box.append(button);
    }
    return box;
  }

  function setServiceDialogBusy(dialog, busy) {
    dialog.querySelector(".fan-dialog-body")?.setAttribute("aria-busy", busy ? "true" : "false");
  }

  function showPriceLoading() {
    setServiceDialogBusy(serviceDialogs.price, true);
    priceBody.replaceChildren(
      makeDialogState({ title: "夜蝶正在展开票单…", loading: true }),
    );
  }

  function showPaymentLoading() {
    setServiceDialogBusy(serviceDialogs.payment, true);
    paymentBody.replaceChildren(
      makeDialogState({ title: "正在取来收款码…", loading: true }),
    );
  }

  function renderPriceContent(data) {
    const items = Array.isArray(data?.priceItems) ? data.priceItems : [];
    setServiceDialogBusy(serviceDialogs.price, false);
    if (items.length === 0) {
      priceBody.replaceChildren(
        makeDialogState({
          title: "价目表正在整理中",
          message: "项目和新价格还在准备，稍后再来看看。",
        }),
      );
      return;
    }
    const list = make("ol", "price-list");
    for (const item of items) {
      const name = typeof item?.name === "string" ? item.name : "";
      const price = typeof item?.price === "string" ? item.price : "";
      const note = typeof item?.note === "string" ? item.note : "";
      if (!name || !price) continue;
      const row = make("li", "price-row");
      const copy = make("div", "price-row-copy");
      copy.append(make("span", "price-name", name));
      if (note) copy.append(make("span", "price-note", note));
      row.append(copy, make("span", "price-value", price));
      list.append(row);
    }
    if (list.childElementCount === 0) {
      priceBody.replaceChildren(
        makeDialogState({
          title: "价目表正在整理中",
          message: "项目和新价格还在准备，稍后再来看看。",
        }),
      );
      return;
    }
    priceBody.replaceChildren(list);
  }

  function renderPriceError() {
    setServiceDialogBusy(serviceDialogs.price, false);
    priceBody.replaceChildren(
      makeDialogState({
        title: "价目表暂时没有展开",
        message: "可能是网络不太稳，请稍后再试一次。",
        action: "再试一次",
        actionAttribute: "data-price-retry",
      }),
    );
  }

  function normalizePaymentMeta(data, provider) {
    const meta = data?.paymentCodes?.[provider];
    if (meta?.available === true && typeof meta.version === "string" && meta.version) {
      return { available: true, version: meta.version };
    }
    return { available: false, version: null };
  }

  function paintPaymentPanel(provider, meta) {
    const config = paymentProviders.find((item) => item.id === provider);
    const panel = paymentBody.querySelector(`#payment-panel-${provider}`);
    if (!panel || !config) return;
    panel.replaceChildren();
    if (!meta.available) {
      const empty = make("div", "payment-empty");
      const icon = makeSticker(BUTTERFLY, "");
      icon.alt = "";
      empty.append(
        icon,
        make("strong", "", `${config.label}收款码尚未上传`),
        make("span", "", "站长上传后会在这里显示。"),
      );
      panel.append(empty);
      return;
    }
    const frame = make("div", "payment-code-frame");
    const image = make("img", "");
    image.src = `/api/public/payment-codes/${provider}?v=${encodeURIComponent(meta.version)}`;
    image.alt = `${config.label}收款码`;
    image.width = 290;
    image.height = 290;
    image.decoding = "async";
    image.draggable = false;
    image.addEventListener("error", () => {
      if (!image.isConnected) return;
      panel.replaceChildren(
        makeDialogState({
          title: "这张收款码没有加载成功",
          message: "请检查网络后再试一次。",
          action: "重新加载",
          actionAttribute: "data-payment-retry",
        }),
      );
    });
    frame.append(image);
    panel.append(
      frame,
      make("p", "payment-caption", "请核对收款方后扫码"),
      make(
        "p",
        "payment-instruction",
        "请用对应 App 的「扫一扫」付款；微信内长按若无识别选项，可截图后在微信「扫一扫 → 相册」识别。",
      ),
    );
  }

  function renderPaymentContent(data) {
    const metas = Object.fromEntries(
      paymentProviders.map(({ id }) => [id, normalizePaymentMeta(data, id)]),
    );
    setServiceDialogBusy(serviceDialogs.payment, false);
    const tabs = make("div", "payment-tabs");
    tabs.setAttribute("role", "tablist");
    tabs.setAttribute("aria-label", "选择收款方式");
    const panelsHost = make("div", "payment-panels");
    const tabButtons = new Map();
    const panels = new Map();
    let activeProvider = metas.wechat.available
      ? "wechat"
      : metas.alipay.available
        ? "alipay"
        : "wechat";

    function activatePayment(provider, moveFocus = false) {
      activeProvider = provider;
      for (const { id } of paymentProviders) {
        const selected = id === provider;
        const tab = tabButtons.get(id);
        const panel = panels.get(id);
        tab.setAttribute("aria-selected", selected ? "true" : "false");
        tab.tabIndex = selected ? 0 : -1;
        panel.hidden = !selected;
      }
      if (moveFocus) tabButtons.get(provider)?.focus();
    }

    for (const { id, label } of paymentProviders) {
      const tab = make("button", "payment-tab");
      tab.type = "button";
      tab.id = `payment-tab-${id}`;
      tab.dataset.provider = id;
      tab.setAttribute("role", "tab");
      tab.setAttribute("aria-controls", `payment-panel-${id}`);
      tab.setAttribute("aria-selected", "false");
      tab.textContent = label;
      if (!metas[id].available) tab.setAttribute("aria-label", `${label}（尚未上传）`);
      tab.addEventListener("click", () => activatePayment(id));
      tabButtons.set(id, tab);
      tabs.append(tab);

      const panel = make("div", "payment-panel");
      panel.id = `payment-panel-${id}`;
      panel.dataset.provider = id;
      panel.setAttribute("role", "tabpanel");
      panel.setAttribute("aria-labelledby", `payment-tab-${id}`);
      panel.tabIndex = 0;
      panels.set(id, panel);
      panelsHost.append(panel);
    }
    tabs.addEventListener("keydown", (event) => {
      if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
      event.preventDefault();
      const index = paymentProviders.findIndex(({ id }) => id === activeProvider);
      let nextIndex = index;
      if (event.key === "ArrowRight") nextIndex = (index + 1) % paymentProviders.length;
      if (event.key === "ArrowLeft") nextIndex = (index - 1 + paymentProviders.length) % paymentProviders.length;
      if (event.key === "Home") nextIndex = 0;
      if (event.key === "End") nextIndex = paymentProviders.length - 1;
      activatePayment(paymentProviders[nextIndex].id, true);
    });

    const notice = make(
      "p",
      "payment-notice",
      "本站只展示收款码，付款以微信或支付宝实际到账为准；错吻不会自动确认到账，付款后请保留凭证。",
    );
    paymentBody.replaceChildren(tabs, panelsHost, notice);
    for (const { id } of paymentProviders) paintPaymentPanel(id, metas[id]);
    activatePayment(activeProvider);
  }

  function renderPaymentError() {
    setServiceDialogBusy(serviceDialogs.payment, false);
    paymentBody.replaceChildren(
      makeDialogState({
        title: "收款码暂时没有取来",
        message: "可能是网络不太稳，请稍后再试一次。",
        action: "再试一次",
        actionAttribute: "data-payment-retry",
      }),
    );
  }

  async function loadServiceContent(kind) {
    const request = serviceRequests[kind];
    const sequence = ++request.sequence;
    request.controller?.abort();
    const controller = new AbortController();
    request.controller = controller;
    if (kind === "price") showPriceLoading();
    else showPaymentLoading();
    try {
      const response = await fetch("/api/public/content", {
        method: "GET",
        headers: { Accept: "application/json" },
        cache: "no-store",
        signal: controller.signal,
      });
      let payload = null;
      try {
        payload = await response.json();
      } catch {
        payload = null;
      }
      if (sequence !== request.sequence || !response.ok) {
        if (sequence === request.sequence && response.ok === false) {
          if (kind === "price") renderPriceError();
          else renderPaymentError();
        }
        return;
      }
      if (kind === "price") renderPriceContent(payload);
      else renderPaymentContent(payload);
    } catch (error) {
      if (error?.name === "AbortError" || sequence !== request.sequence) return;
      if (kind === "price") renderPriceError();
      else renderPaymentError();
    }
  }

  function openServiceDialog(kind, trigger) {
    const dialog = serviceDialogs[kind];
    if (!dialog || dialog.open) return;
    dialog._serviceTrigger = trigger;
    document.documentElement.classList.add("service-dialog-open");
    dialog.showModal();
    loadServiceContent(kind);
  }

  for (const button of document.querySelectorAll("[data-open-service]")) {
    button.addEventListener("click", () => {
      openServiceDialog(button.dataset.openService, button);
    });
  }

  for (const dialog of Object.values(serviceDialogs)) {
    if (!dialog) continue;
    dialog.addEventListener("click", (event) => {
      if (event.target === dialog) dialog.close();
      if (event.target instanceof Element) {
        const kind = dialog === serviceDialogs.price ? "price" : "payment";
        const retryAttribute = kind === "price" ? "data-price-retry" : "data-payment-retry";
        if (event.target.closest(`[${retryAttribute}]`)) loadServiceContent(kind);
      }
    });
    dialog.addEventListener("close", () => {
      const kind = dialog === serviceDialogs.price ? "price" : "payment";
      serviceRequests[kind].sequence += 1;
      serviceRequests[kind].controller?.abort();
      serviceRequests[kind].controller = null;
      if (![...Object.values(serviceDialogs)].some((item) => item?.open)) {
        document.documentElement.classList.remove("service-dialog-open");
      }
      const trigger = dialog._serviceTrigger;
      dialog._serviceTrigger = null;
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus();
    });
  }
  for (const button of document.querySelectorAll("[data-close-service-dialog]")) {
    button.addEventListener("click", () => button.closest("dialog")?.close());
  }

  const initialQuery = new URLSearchParams(window.location.search).get("q");
  if (initialQuery) {
    const displayQuery = displayForm(initialQuery);
    if (displayQuery) {
      input.value = displayQuery;
      runSearch(displayQuery, { updateUrl: false });
    }
  }
})();
