(() => {
  "use strict";

  const form = document.getElementById("login-form");
  const username = document.getElementById("login-username");
  const password = document.getElementById("login-password");
  const error = document.getElementById("login-error");
  const submit = document.getElementById("login-submit");
  const submitLabel = submit.querySelector(".login-submit-label");
  const toggle = document.getElementById("password-toggle");

  let submitting = false;

  function showError(message) {
    error.textContent = message;
    error.hidden = false;
  }

  function clearError() {
    error.hidden = true;
    error.textContent = "";
  }

  function setSubmitting(value) {
    submitting = value;
    submit.disabled = value;
    submit.classList.toggle("is-loading", value);
    submit.setAttribute("aria-busy", value ? "true" : "false");
    submitLabel.textContent = value ? "正在登录…" : "进入管理后台";
  }

  toggle.addEventListener("click", () => {
    const showing = password.type === "text";
    password.type = showing ? "password" : "text";
    toggle.textContent = showing ? "显示" : "隐藏";
    toggle.setAttribute("aria-pressed", showing ? "false" : "true");
    toggle.setAttribute("aria-label", showing ? "显示密码" : "隐藏密码");
    password.focus();
    const length = password.value.length;
    password.setSelectionRange(length, length);
  });

  username.addEventListener("input", clearError);
  password.addEventListener("input", clearError);

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (submitting) return;
    const account = username.value.trim();
    const secret = password.value;
    if (!account || !secret) {
      showError("请输入账号和密码。");
      if (!account) username.focus();
      else password.focus();
      return;
    }

    clearError();
    setSubmitting(true);
    let succeeded = false;
    try {
      const response = await fetch("/api/admin/login", {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
        },
        cache: "no-store",
        body: JSON.stringify({ username: account, password: secret }),
      });
      let payload = null;
      try {
        payload = await response.json();
      } catch {
        payload = null;
      }
      if (response.ok) {
        succeeded = true;
        window.location.replace("/admin");
        return;
      }
      showError(payload?.error?.message || "登录没有成功，请稍后再试。");
      if (response.status === 401) {
        password.focus();
        password.select();
      }
    } catch {
      showError("网络似乎不太稳，请检查连接后再试。");
    } finally {
      if (!succeeded) setSubmitting(false);
    }
  });
})();
