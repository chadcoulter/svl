"use strict";

const loginView = document.getElementById("loginView");
const appView = document.getElementById("appView");
const loginForm = document.getElementById("loginForm");
const loginButton = document.getElementById("loginButton");
const loginError = document.getElementById("loginError");
const usernameInput = document.getElementById("username");
const passwordInput = document.getElementById("password");
const whoami = document.getElementById("whoami");
const refreshButton = document.getElementById("refreshButton");
const logoutButton = document.getElementById("logoutButton");
const yourWorkgroups = document.getElementById("yourWorkgroups");
const yourCount = document.getElementById("yourCount");
const approvals = document.getElementById("approvals");
const approvalCount = document.getElementById("approvalCount");
const pending = document.getElementById("pending");
const pendingCount = document.getElementById("pendingCount");
const publicList = document.getElementById("public");
const publicCount = document.getElementById("publicCount");
const createForm = document.getElementById("createForm");
const newSlug = document.getElementById("newSlug");
const newName = document.getElementById("newName");
const createError = document.getElementById("createError");
const membersBackdrop = document.getElementById("membersBackdrop");
const membersTitle = document.getElementById("membersTitle");
const membersBody = document.getElementById("membersBody");
const membersClose = document.getElementById("membersClose");
const toast = document.getElementById("toast");

const state = { me: null, members: null, membersWg: null, membersRole: null };

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[ch]));
}

function badge(text, cls) {
  return `<span class="badge ${esc(cls)}">${esc(text)}</span>`;
}

function empty(message) {
  return `<p class="empty">${esc(message)}</p>`;
}

function toastMessage(message, isError) {
  toast.textContent = message;
  toast.classList.toggle("error", Boolean(isError));
  toast.hidden = false;
  clearTimeout(toastMessage._timer);
  toastMessage._timer = setTimeout(() => { toast.hidden = true; }, 3800);
}

async function api(path, options = {}) {
  const opts = {
    method: options.method || "GET",
    credentials: "same-origin",
    headers: Object.assign({}, options.headers || {}),
  };
  if (options.body !== undefined) {
    opts.headers["Content-Type"] = "application/json";
    opts.body = JSON.stringify(options.body);
  }
  const res = await fetch(path, opts);
  let data = null;
  try { data = await res.json(); } catch (_) { /* non-JSON */ }
  if (!res.ok || (data && data.ok === false)) {
    const message = data && data.error ? data.error : `Request failed (HTTP ${res.status})`;
    const err = new Error(message);
    err.status = res.status;
    throw err;
  }
  return data;
}

function showLogin() {
  closeMembers();
  appView.hidden = true;
  loginView.hidden = false;
  usernameInput.focus();
}

function failureMessage(err) {
  const base = err.message || "Sign in failed";
  if (err.status === 501 || err.status === 502 || err.status === 503) {
    return base + " Workgroups needs the proxy on :8000 (run `make serve`), not a static file server.";
  }
  return base;
}

function showApp(me) {
  state.me = me;
  loginView.hidden = true;
  appView.hidden = false;
  whoami.textContent = me.me && me.me.label ? me.me.label : "signed in";
  render();
}

async function refresh() {
  try {
    const me = await api("/api/wg/me");
    showApp(me);
  } catch (err) {
    if (err.status === 401) showLogin();
    else toastMessage(err.message, true);
  }
}

function roleBadge(role) {
  const r = String(role || "").toLowerCase();
  if (r === "owner") return badge("Owner", "badge owner");
  if (r === "admin") return badge("Admin", "badge admin");
  if (r === "member") return badge("Member", "");
  return badge(String(r || "None"), "");
}

function stateBadge(stateName) {
  const s = String(stateName || "").toLowerCase();
  if (s === "active") return badge("Active", "badge active");
  if (s === "pending") return badge("Pending", "badge pending");
  if (s === "revoked") return badge("Revoked", "badge revoked");
  return badge(String(s || "Unknown"), "");
}

function render() {
  if (!state.me) return;
  const me = state.me;
  const myWgs = Array.isArray(me.workgroups) ? me.workgroups : [];
  const approvalsList = Array.isArray(me.approvals) ? me.approvals : [];
  const pendingList = Array.isArray(me.pending) ? me.pending : [];
  const publicListData = Array.isArray(me.workgroups_public) ? me.workgroups_public : [];

  yourCount.textContent = String(myWgs.length);
  approvalCount.textContent = String(approvalsList.length);
  pendingCount.textContent = String(pendingList.length);
  publicCount.textContent = String(publicListData.length);

  yourWorkgroups.innerHTML = myWgs.length
    ? myWgs.map((wg) => {
        const canManage = wg.my_role === "owner" || wg.my_role === "admin";
        return `<article class="card">
          <div class="cardHead">
            <div>
              <div class="cardTitle">${esc(wg.name)}</div>
              <div class="cardSlug">/${esc(wg.slug)}</div>
            </div>
            ${roleBadge(wg.my_role)}
          </div>
          <div class="cardMeta">${esc(wg.member_count || 0)} members · ${esc(wg.pending_count || 0)} pending</div>
          <div class="cardActions">
            ${canManage ? `<button class="ghost small" type="button" data-members="${esc(wg.id)}">Members</button>` : ""}
          </div>
        </article>`;
      }).join("")
    : empty("You are not a member of any workgroup yet. Join one from Discover.");

  approvals.innerHTML = approvalsList.length
    ? approvalsList.map((item) => {
        const c = item.connection || {};
        const wg = item.workgroup || {};
        return `<article class="card">
          <div class="cardHead">
            <div>
              <div class="cardTitle">${esc(c.user_label || c.user_name || "Unknown user")}</div>
              <div class="cardSlug">wants to join ${esc(wg.name || wg.slug || "workgroup")}</div>
            </div>
            ${stateBadge(c.state_name)}
          </div>
          <div class="cardActions">
            <button class="small" type="button" data-approve="${esc(c.id)}">Approve</button>
            <button class="ghost small danger" type="button" data-reject="${esc(c.id)}">Reject</button>
          </div>
        </article>`;
      }).join("")
    : empty("No requests are waiting for you.");

  pending.innerHTML = pendingList.length
    ? pendingList.map((item) => {
        const c = item.connection || {};
        const wg = item.workgroup || {};
        return `<article class="card">
          <div class="cardHead">
            <div>
              <div class="cardTitle">${esc(wg.name || wg.slug || "Workgroup")}</div>
              <div class="cardSlug">/${esc(wg.slug || "")}</div>
            </div>
            ${stateBadge(c.state_name)}
          </div>
          <div class="cardMeta">Request sent ${new Date(c.created * 1000).toLocaleString()}</div>
        </article>`;
      }).join("")
    : empty("You have no pending join requests.");

  publicList.innerHTML = publicListData.length
    ? publicListData.map((wg) => {
        const mine = myWgs.find((w) => w.id === wg.id);
        const pendingReq = pendingList.some((item) => item.workgroup && item.workgroup.id === wg.id);
        let action = "";
        if (mine) {
          action = `<button class="ghost small" type="button" disabled>Member</button>`;
        } else if (pendingReq) {
          action = `<button class="ghost small" type="button" disabled>Request pending</button>`;
        } else {
          action = `<button class="small" type="button" data-join="${esc(wg.slug)}">Join</button>`;
        }
        return `<article class="card">
          <div class="cardHead">
            <div>
              <div class="cardTitle">${esc(wg.name)}</div>
              <div class="cardSlug">/${esc(wg.slug)}</div>
            </div>
            <div class="cardMeta">${esc(wg.member_count || 0)} members</div>
          </div>
          <div class="cardActions">${action}</div>
        </article>`;
      }).join("")
    : empty("No public workgroups yet. Create the first one.");

  createError.hidden = true;
  createError.textContent = "";
}

loginForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  loginError.hidden = true;
  loginButton.disabled = true;
  const original = loginButton.textContent;
  loginButton.textContent = "Signing in…";
  try {
    await api("/api/wg/login", {
      method: "POST",
      body: { username: usernameInput.value, password: passwordInput.value },
    });
    closeMembers();
    passwordInput.value = "";
    await refresh();
  } catch (err) {
    loginError.textContent = failureMessage(err);
    loginError.hidden = false;
  } finally {
    loginButton.disabled = false;
    loginButton.textContent = original;
  }
});

logoutButton.addEventListener("click", async () => {
  closeMembers();
  try { await api("/api/wg/logout", { method: "POST" }); } catch (_) { /* still show login */ }
  showLogin();
  state.me = null;
});

refreshButton.addEventListener("click", () => {
  refresh();
});

yourWorkgroups.addEventListener("click", (event) => {
  const btn = event.target.closest("[data-members]");
  if (!btn) return;
  const wg = (state.me?.workgroups || []).find((w) => String(w.id) === btn.dataset.members);
  if (wg) openMembers(wg.id, wg.my_role);
});

approvals.addEventListener("click", (event) => {
  const approve = event.target.closest("[data-approve]");
  if (approve) {
    actionConnection(Number(approve.dataset.approve), "approve", "Request approved");
    return;
  }
  const reject = event.target.closest("[data-reject]");
  if (reject) {
    actionConnection(Number(reject.dataset.reject), "reject", "Request rejected");
  }
});

pending.addEventListener("click", (event) => {
  void event;
});

publicList.addEventListener("click", (event) => {
  const btn = event.target.closest("[data-join]");
  if (!btn) return;
  joinWorkgroup(btn.dataset.join);
});

createForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  createError.hidden = true;
  try {
    await api("/api/wg/workgroups", {
      method: "POST",
      body: { slug: newSlug.value, name: newName.value },
    });
    newSlug.value = "";
    newName.value = "";
    toastMessage("Workgroup created");
    await refresh();
  } catch (err) {
    createError.textContent = err.message || "Could not create workgroup";
    createError.hidden = false;
  }
});

async function joinWorkgroup(slug) {
  try {
    const data = await api("/api/wg/join", { method: "POST", body: { slug } });
    if (data.state === "active") toastMessage("You joined the workgroup");
    else toastMessage("Join request sent");
    await refresh();
  } catch (err) {
    toastMessage(err.message || "Could not join", true);
  }
}

async function actionConnection(connId, action, successMessage) {
  try {
    await api(`/api/wg/connections/${encodeURIComponent(connId)}/${action}`, { method: "POST" });
    toastMessage(successMessage);
    await refresh();
  } catch (err) {
    toastMessage(err.message || "Action failed", true);
  }
}

function closeMembers() {
  membersBackdrop.hidden = true;
  state.members = null;
  state.membersWg = null;
  state.membersRole = null;
}

function openMembers(wgId, role) {
  state.membersWg = wgId;
  state.membersRole = role;
  membersTitle.textContent = "Members";
  membersBackdrop.hidden = false;
  membersBody.innerHTML = empty("Loading members…");
  loadMembers();
}

async function loadMembers() {
  if (!state.membersWg) return;
  try {
    const data = await api(`/api/wg/workgroups/${encodeURIComponent(state.membersWg)}/members?pending=1`);
    state.members = data.connections || [];
    renderMembers();
  } catch (err) {
    membersBody.innerHTML = `<p class="empty">${esc(err.message || "Could not load members")}</p>`;
  }
}

function renderMembers() {
  if (!state.members) return;
  const canManageRoles = state.membersRole === "owner";
  const canRevoke = state.membersRole === "owner" || state.membersRole === "admin";
  const rows = state.members.map((c) => {
    const isSelf = Number(c.user) === Number(state.me?.me?.id);
    const actions = [];
    if (canRevoke && c.state_name === "active" && !(isSelf && Number(c.role) === 2)) {
      actions.push(`<button class="ghost small danger" type="button" data-revoke="${esc(c.id)}">Revoke</button>`);
    }
    if (canManageRoles && c.state_name === "active" && !isSelf) {
      actions.push(`<select data-role="${esc(c.id)}" aria-label="Role for ${esc(c.user_label)}">
        <option value="member" ${Number(c.role) === 0 ? "selected" : ""}>Member</option>
        <option value="admin" ${Number(c.role) === 1 ? "selected" : ""}>Admin</option>
        <option value="owner" ${Number(c.role) === 2 ? "selected" : ""}>Owner</option>
      </select>`);
    }
    if (c.state_name === "pending" && canRevoke) {
      actions.push(`<button class="small" type="button" data-approve="${esc(c.id)}">Approve</button>
        <button class="ghost small danger" type="button" data-reject="${esc(c.id)}">Reject</button>`);
    }
    return `<div class="memberRow">
      <div>
        <div class="cardTitle">${esc(c.user_label || c.user_name || "Unknown")} ${isSelf ? badge("you", "") : ""}</div>
        <div class="meta">${esc(c.role_name || "member")} · ${esc(c.device || "unknown device")}</div>
      </div>
      <div class="memberActions">
        ${stateBadge(c.state_name)}
        ${actions.join("")}
      </div>
    </div>`;
  });
  membersBody.innerHTML = rows.length
    ? rows.join("")
    : empty("No members yet.");
}

membersBody.addEventListener("change", (event) => {
  const select = event.target.closest("[data-role]");
  if (!select) return;
  const connId = Number(select.dataset.role);
  const role = select.value;
  api(`/api/wg/connections/${encodeURIComponent(connId)}/role`, { method: "POST", body: { role } })
    .then(async () => {
      toastMessage("Role updated");
      await refresh();
      await loadMembers();
    })
    .catch((err) => {
      toastMessage(err.message || "Could not update role", true);
      loadMembers();
    });
});

membersBody.addEventListener("click", (event) => {
  const revoke = event.target.closest("[data-revoke]");
  if (revoke) {
    const connId = Number(revoke.dataset.revoke);
    if (!window.confirm("Revoke this connection? They will need to request again.")) return;
    api(`/api/wg/connections/${encodeURIComponent(connId)}/revoke`, { method: "POST" })
      .then(async () => {
        toastMessage("Connection revoked");
        await refresh();
        await loadMembers();
      })
      .catch((err) => toastMessage(err.message || "Could not revoke", true));
    return;
  }
  const approve = event.target.closest("[data-approve]");
  if (approve) {
    actionConnection(Number(approve.dataset.approve), "approve", "Request approved");
    loadMembers();
    return;
  }
  const reject = event.target.closest("[data-reject]");
  if (reject) {
    actionConnection(Number(reject.dataset.reject), "reject", "Request rejected");
    loadMembers();
  }
});

membersClose.addEventListener("click", closeMembers);
membersBackdrop.addEventListener("click", (event) => {
  if (event.target === membersBackdrop) closeMembers();
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !membersBackdrop.hidden) closeMembers();
});

(async function init() {
  try {
    const me = await api("/api/wg/me");
    showApp(me);
  } catch (err) {
    if (err.status !== 401) {
      loginError.textContent = failureMessage(err);
      loginError.hidden = false;
    }
    showLogin();
  }
})();
