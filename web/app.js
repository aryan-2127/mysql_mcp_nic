"use strict";
(() => {
  const state = { page: "overview", data: null, chat: [], busy: false, requestId: "", lastRequest: null, canRetry: false, dialog: null, dialogSequence: 0, user: null, reportId: null };
  const $ = (s, root = document) => root.querySelector(s);
  const $$ = (s, root = document) => Array.from(root.querySelectorAll(s));
  const fmt = (v) => new Intl.NumberFormat().format(Number(v || 0));
  const valueText = (v) => v == null || v === "" ? "—" : String(v);
  const sensitive = (name) => /^(mobile|mobile_number|phone|phone_number|pan|pan_number)$/i.test(name);
  const icon = (name) => window.iconSvg(name);

  function installIcons(root = document) {
    $$('[data-icon]', root).forEach((node) => { node.innerHTML = icon(node.dataset.icon); });
  }
  async function api(path, options = {}) {
    const response = await fetch(path, Object.assign({}, options, { headers: Object.assign({ "Content-Type": "application/json" }, options.headers || {}) }));
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      if (response.status === 401 && path !== "/api/login" && path !== "/api/connect") {
        const dialog = $("#login-dialog");
        if (dialog && !dialog.open) dialog.showModal();
        setAlert("#login-error", "Your sign-in session ended. Sign in again to continue.");
      }
      const error = new Error(payload.error || `Request failed (${response.status}).`); error.payload = payload; throw error;
    }
    return payload;
  }
  function setAlert(target, message, warning = false) {
    const node = typeof target === "string" ? $(target) : target;
    node.textContent = message;
    node.classList.toggle("hidden", !message);
    node.classList.toggle("warning-alert", warning);
  }
  function selectPage(name) {
    state.page = name;
    $$(".page-view").forEach((node) => node.classList.toggle("active", node.id === `page-${name}`));
    $$(".nav-button").forEach((node) => node.classList.toggle("active", node.dataset.page === name));
    $("#current-page-label").textContent = ({ overview: "Overview", chat: "Ask records", architecture: "Table architecture" })[name];
    history.replaceState(null, "", `#${name}`);
    if (name === "chat") setTimeout(() => $("#chat-input").focus(), 0);
  }
  function setConnection(connected, host, database) {
    $("#connection-label").textContent = connected ? "MySQL connected" : "Connect to MySQL";
    $("#connection-description").textContent = connected ? `${database} · ${host}` : "Connection required";
  }
  function loadingWorkspace() {
    $("#school-chart").innerHTML = '<div class="loading-state"><span class="spinner"></span>Loading school totals</div>';
    $("#coverage-list").innerHTML = '<div class="loading-state"><span class="spinner"></span>Checking coverage</div>';
    $("#table-counts").innerHTML = '<div class="loading-state"><span class="spinner"></span>Loading table counts</div>';
    $("#schema-cards").innerHTML = '<div class="loading-state"><span class="spinner"></span>Loading columns</div>';
    $("#data-updated").textContent = "Loading database";
  }
  async function loadWorkspace() {
    if (!state.user || state.user.must_change) {
      const dialog = $("#login-dialog");
      if (!state.user && dialog && !dialog.open) dialog.showModal();
      if (state.user?.must_change && !$("#password-dialog").open) $("#password-dialog").showModal();
      return;
    }
    const refresh = $("#refresh-data"); refresh.disabled = true; refresh.classList.add("is-spinning"); loadingWorkspace();
    $("#overview-error").classList.add("hidden"); $("#architecture-error").classList.add("hidden");
    try {
      state.data = await api("/api/dashboard");
      renderOverview(state.data.summary, state.data.admin_accounts); renderArchitecture(state.data.architecture);
      $("#data-updated").textContent = "Updated " + new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(new Date());
    } catch (error) {
      setAlert("#overview-error", "Dashboard unavailable: " + error.message);
      setAlert("#architecture-error", "Table structure unavailable: " + error.message);
      $("#data-updated").textContent = "Database unavailable";
      $("#school-chart").innerHTML = '<p class="empty-state">Connect to MySQL to view school totals.</p>';
      $("#coverage-list").innerHTML = '<p class="empty-state">Connect to MySQL to view coverage.</p>';
      $("#table-counts").innerHTML = '<p class="empty-state">Connect to MySQL to view table counts.</p>';
      $("#schema-cards").innerHTML = '<p class="empty-state">Connect to MySQL to view columns.</p>';
    } finally { refresh.disabled = false; refresh.classList.remove("is-spinning"); }
  }
  function renderAdminInsights(summary, adminAccounts) {
    const section = $("#admin-overview-section");
    const grid = $("#admin-insight-grid");
    const badge = $("#overview-role-badge");
    const subtitle = $("#overview-subtitle");
    const isAdmin = state.user?.role === "admin" && Boolean(summary.admin_insights);
    badge.classList.remove("hidden", "is-admin", "is-employee");
    if (isAdmin) {
      badge.textContent = "Admin console";
      badge.classList.add("is-admin");
      subtitle.textContent = "Full governance view with account status, sensitive-field checks, and academic insights.";
    } else {
      badge.textContent = "Employee · Read-only";
      badge.classList.add("is-employee");
      subtitle.textContent = "A read-only view of enrolment and non-sensitive student record coverage.";
    }
    if (!isAdmin) {
      section.classList.add("hidden");
      grid.replaceChildren();
      return;
    }
    section.classList.remove("hidden");
    grid.replaceChildren();
    const insights = summary.admin_insights;
    const accounts = adminAccounts || {};
    const academics = insights.academics || {};
    const missingSensitive = Number(insights.missing_mobile || 0) + Number(insights.missing_pan || 0);

    const makeCard = (label, glyph, value, meta, extra) => {
      const card = document.createElement("article"); card.className = "admin-insight-card";
      const head = document.createElement("div"); head.className = "admin-insight-head";
      const title = document.createElement("span"); title.textContent = label;
      const iconBox = document.createElement("span"); iconBox.className = "admin-insight-icon"; iconBox.innerHTML = icon(glyph);
      head.append(title, iconBox);
      const val = document.createElement("strong"); val.className = "admin-insight-value"; val.textContent = value;
      const sub = document.createElement("span"); sub.className = "admin-insight-meta"; sub.textContent = meta;
      card.append(head, val, sub);
      if (extra) card.append(extra);
      return card;
    };

    grid.append(
      makeCard(
        "Workspace accounts",
        "users-round",
        fmt(accounts.total_users || 0),
        `${fmt(accounts.active_employees || 0)} active emp · ${fmt(accounts.pending_password_changes || 0)} pending reset`
      ),
      makeCard(
        "Sensitive gaps",
        "shield-check",
        fmt(missingSensitive),
        `Missing mobile: ${fmt(insights.missing_mobile || 0)} · Missing PAN: ${fmt(insights.missing_pan || 0)}`
      ),
      makeCard(
        "Academic risk",
        "book-open-check",
        fmt(academics.students_with_failures || 0),
        `With failures > 0 · Avg study: ${academics.average_studytime == null ? "—" : academics.average_studytime}`
      )
    );

    const guardianCard = document.createElement("article"); guardianCard.className = "admin-insight-card";
    const gHead = document.createElement("div"); gHead.className = "admin-insight-head";
    const gTitle = document.createElement("span"); gTitle.textContent = "Guardian mix";
    const gIcon = document.createElement("span"); gIcon.className = "admin-insight-icon"; gIcon.innerHTML = icon("chart-no-axes-column-increasing");
    gHead.append(gTitle, gIcon);
    const gRows = document.createElement("div"); gRows.className = "admin-guardian-list";
    const guardians = insights.guardian_counts || [];
    const gTotal = Math.max(1, guardians.reduce((sum, row) => sum + Number(row.total || 0), 0));
    guardians.forEach((row) => {
      const pct = Math.round((Number(row.total || 0) / gTotal) * 100);
      const line = document.createElement("div"); line.className = "admin-guardian-row";
      const name = document.createElement("span"); name.textContent = String(row.category || "unknown");
      const track = document.createElement("span"); track.className = "admin-guardian-track";
      const fill = document.createElement("span"); fill.className = "admin-guardian-fill"; fill.style.width = `${pct}%`; track.append(fill);
      const count = document.createElement("strong"); count.textContent = fmt(row.total || 0);
      line.append(name, track, count); gRows.append(line);
    });
    guardianCard.append(gHead, gRows);
    grid.append(guardianCard);
  }
  function renderOverview(summary, adminAccounts = null) {
    renderAdminInsights(summary, adminAccounts);
    const student = summary.students || {};
    const isAdmin = state.user?.role === "admin" && Boolean(summary.admin_insights);
    const gender = new Map((summary.gender_counts || []).map((row) => [String(row.category || "").trim().toUpperCase(), Number(row.total)]));
    $("#total-students").textContent = fmt(student.total_students);
    $("#female-students").textContent = fmt((gender.get("F") || 0) + (gender.get("FEMALE") || 0));
    $("#male-students").textContent = fmt((gender.get("M") || 0) + (gender.get("MALE") || 0));
    $("#average-age").textContent = student.average_age == null ? "—" : Number(student.average_age).toFixed(1);
    const totalStudents = Number(student.total_students || 0);
    const missingChecks = [
      ...(isAdmin ? [["Missing mobile numbers", Number(student.missing_mobile || 0)], ["Missing PAN numbers", Number(student.missing_pan || 0)]] : []),
      ["Missing age", Number(student.missing_age || 0)],
      ["Missing school", Number(student.missing_school || 0)],
      ["Duplicate roll numbers", Number(student.duplicate_roll_numbers || 0)],
    ];
    const totalIssues = missingChecks.reduce((sum, [, count]) => sum + count, 0);
    const totalChecks = Math.max(1, totalStudents * missingChecks.length);
    const completenessPct = totalStudents > 0 ? Math.max(0, Math.min(100, Math.round((1 - totalIssues / totalChecks) * 1000) / 10)) : 0;
    const linkedMeasures = [
      ["Family records linked", Number(summary.linked_roll_numbers?.student_family || 0)],
      ["Academic records linked", Number(summary.linked_roll_numbers?.student_academics || 0)],
    ];
    const coverage = $("#coverage-list"); coverage.replaceChildren();
    const health = document.createElement("div"); health.className = "coverage-health" + (totalIssues > 0 ? " has-warning" : "");
    const healthTop = document.createElement("div"); healthTop.className = "coverage-health-top";
    const healthTitle = document.createElement("span"); healthTitle.className = "coverage-health-label";
    healthTitle.textContent = totalIssues > 0 ? `${fmt(totalIssues)} issue(s) found` : "All checks clean";
    const healthScore = document.createElement("strong"); healthScore.className = "coverage-health-score";
    healthScore.textContent = `${completenessPct}%`;
    healthTop.append(healthTitle, healthScore);
    const healthTrack = document.createElement("div"); healthTrack.className = "coverage-health-track";
    const healthFill = document.createElement("div"); healthFill.className = "coverage-health-fill";
    healthFill.style.width = `${completenessPct}%`;
    healthTrack.append(healthFill);
    health.append(healthTop, healthTrack);
    coverage.append(health);

    const checksLabel = document.createElement("div"); checksLabel.className = "coverage-group-label"; checksLabel.textContent = "Integrity checks";
    coverage.append(checksLabel);
    missingChecks.forEach(([label, amount]) => {
      const row = document.createElement("div"); row.className = "coverage-row";
      const title = document.createElement("span"); title.className = "coverage-state";
      const hasIssue = amount > 0; title.classList.toggle("warning", hasIssue);
      const mark = document.createElement("span"); mark.className = "status-icon"; mark.innerHTML = icon(hasIssue ? "triangle-alert" : "circle-check");
      const labelNode = document.createElement("span"); labelNode.textContent = label; title.append(mark, labelNode);
      const badge = document.createElement("strong"); badge.className = "coverage-badge" + (hasIssue ? " is-warning" : " is-ok"); badge.textContent = fmt(amount);
      row.append(title, badge); coverage.append(row);
    });

    const linkedLabel = document.createElement("div"); linkedLabel.className = "coverage-group-label"; linkedLabel.textContent = "Linked records";
    coverage.append(linkedLabel);
    linkedMeasures.forEach(([label, amount]) => {
      const pct = totalStudents > 0 ? Math.min(100, Math.round(amount / totalStudents * 100)) : 0;
      const item = document.createElement("div"); item.className = "coverage-linked-item";
      const top = document.createElement("div"); top.className = "coverage-linked-top";
      const title = document.createElement("span"); title.className = "coverage-state";
      const mark = document.createElement("span"); mark.className = "status-icon"; mark.innerHTML = icon(pct === 100 ? "circle-check" : "triangle-alert");
      const labelNode = document.createElement("span"); labelNode.textContent = label; title.append(mark, labelNode);
      if (pct < 100) title.classList.add("warning");
      const number = document.createElement("strong"); number.textContent = totalStudents > 0 ? `${fmt(amount)} / ${fmt(totalStudents)}` : fmt(amount);
      top.append(title, number);
      const track = document.createElement("div"); track.className = "coverage-mini-track";
      const fill = document.createElement("div"); fill.className = "coverage-mini-fill" + (pct < 100 ? " is-warning" : "");
      fill.style.width = `${pct}%`; track.append(fill);
      item.append(top, track); coverage.append(item);
    });
    $("#school-count-label").textContent = `${fmt((summary.school_counts || []).length)} schools · ${fmt(totalStudents)} students · select one to browse`;
    renderSchools();
    const definitions = [["students", "table", "Student contact and identity records"], ["student_family", "users-round", "Family and guardian records"], ["student_academics", "book-open-check", "Academic records"]];
    const root = $("#table-counts"); root.replaceChildren();
    definitions.forEach(([name, glyph, description]) => {
      const button = document.createElement("button"); button.type = "button"; button.className = "table-count-card";
      const glyphBox = document.createElement("span"); glyphBox.className = "table-count-icon"; glyphBox.innerHTML = icon(glyph);
      const copy = document.createElement("span"); copy.className = "table-count-copy";
      const title = document.createElement("strong"); title.textContent = name;
      const meta = document.createElement("span"); meta.textContent = `${fmt(summary.table_counts?.[name])} rows · ${description}`;
      copy.append(title, meta); button.append(glyphBox, copy, document.createRange().createContextualFragment(icon("arrow-right")));
      button.addEventListener("click", () => openRows({ table: name })); root.append(button);
    });
  }
  function renderSchools() {
    if (!state.data) return;
    const root = $("#school-chart"); root.replaceChildren();
    const rows = (state.data.summary.school_counts || []).slice();
    const mode = $("#school-sort").value;
    const byName = (a, b) => String(a.school).localeCompare(String(b.school), undefined, { sensitivity: "base" });
    rows.sort((a, b) => mode === "count-asc" ? Number(a.total) - Number(b.total) || byName(a, b) : mode === "name-asc" ? byName(a, b) : mode === "name-desc" ? byName(b, a) : Number(b.total) - Number(a.total) || byName(a, b));
    if (!rows.length) { root.innerHTML = '<p class="empty-state">No school names were found.</p>'; return; }
    const max = Math.max(1, ...rows.map((row) => Number(row.total)));
    const totalAll = Math.max(1, rows.reduce((sum, row) => sum + Number(row.total || 0), 0));
    rows.forEach((item, index) => {
      const count = Number(item.total || 0);
      const share = ((count / totalAll) * 100).toFixed(1);
      const button = document.createElement("button"); button.type = "button"; button.className = "school-row"; button.title = `Browse ${item.school} (${fmt(count)} students, ${share}%)`;
      const rank = document.createElement("span"); rank.className = "school-rank"; rank.textContent = String(index + 1).padStart(2, "0");
      const name = document.createElement("span"); name.className = "school-name"; name.textContent = item.school;
      const track = document.createElement("span"); track.className = "school-track";
      const fill = document.createElement("span"); fill.className = "school-fill"; fill.style.width = Math.max(2, count / max * 100) + "%"; track.append(fill);
      const metrics = document.createElement("span"); metrics.className = "school-metrics";
      const amount = document.createElement("span"); amount.className = "school-total"; amount.textContent = fmt(count);
      const pct = document.createElement("span"); pct.className = "school-share"; pct.textContent = `${share}%`;
      metrics.append(amount, pct);
      const arrow = document.createElement("span"); arrow.className = "school-arrow"; arrow.innerHTML = icon("chevron-right");
      button.append(rank, name, track, metrics, arrow); button.addEventListener("click", () => openRows({ table: "students", school: item.school })); root.append(button);
    });
  }
  function renderArchitecture(architecture) {
    const root = $("#schema-cards"); root.replaceChildren();
    const query = $("#column-search").value.trim().toLowerCase(); let matches = 0;
    ["students", "student_family", "student_academics"].forEach((name) => {
      const info = architecture.tables?.[name]; if (!info) return;
      const columns = (info.columns || []).filter((column) => !query || (column.name + " " + column.type).toLowerCase().includes(query));
      if (query && !columns.length) return; matches += columns.length;
      const card = document.createElement("article"); card.className = "schema-card";
      const open = document.createElement("button"); open.type = "button"; open.className = "schema-card-button";
      const iconBox = document.createElement("span"); iconBox.className = "table-count-icon"; iconBox.innerHTML = icon("table");
      const title = document.createElement("span"); title.className = "schema-card-title";
      const tableName = document.createElement("strong"); tableName.textContent = name;
      const meta = document.createElement("small"); meta.textContent = `${fmt(info.row_count)} rows · ${columns.length} columns`;
      title.append(tableName, meta); open.append(iconBox, title, document.createRange().createContextualFragment(icon("arrow-right")));
      open.addEventListener("click", () => openRows({ table: name }));
      const list = document.createElement("div"); list.className = "schema-column-list";
      columns.forEach((column) => { const row = document.createElement("div"); row.className = "schema-column"; const field = document.createElement("code"); field.textContent = column.name; const type = document.createElement("span"); type.textContent = column.type; if (column.collation) type.title = "Collation: " + column.collation; row.append(field, type); list.append(row); });
      card.append(open, list); root.append(card);
    });
    $("#schema-empty").classList.toggle("hidden", !query || matches > 0);
  }
  function renderTable(rows, emptyText) {
    if (!rows?.length) { const empty = document.createElement("p"); empty.className = "empty-state"; empty.textContent = emptyText || "No rows found."; return empty; }
    const wrap = document.createElement("div"); wrap.className = "result-table-wrap";
    const table = document.createElement("table"); table.className = "data-table";
    const columns = Object.keys(rows[0]); const sort = { key: "", direction: 1 };
    const head = document.createElement("thead"); const headRow = document.createElement("tr"); const body = document.createElement("tbody");
    const draw = () => {
      body.replaceChildren(); const data = rows.slice();
      if (sort.key) data.sort((a, b) => { const x = a[sort.key], y = b[sort.key]; if (x == null || y == null) return (x == null ? -1 : 1) * sort.direction; const nx = Number(x), ny = Number(y); const numeric = x !== "" && y !== "" && Number.isFinite(nx) && Number.isFinite(ny) && !String(x).includes("•") && !String(y).includes("•"); return (numeric ? nx - ny : String(x).localeCompare(String(y), undefined, { numeric: true, sensitivity: "base" })) * sort.direction; });
      data.forEach((row) => { const tr = document.createElement("tr"); columns.forEach((column) => { const td = document.createElement("td"), v = row[column]; if ((typeof v === "number" || (v != null && /^-?\d+(\.\d+)?$/.test(String(v)))) && !sensitive(column)) td.className = "number-cell"; renderValue(td, row, column, v); tr.append(td); }); body.append(tr); });
    };
    columns.forEach((column) => { const th = document.createElement("th"), button = document.createElement("button"); button.type = "button"; const label = document.createElement("span"); label.textContent = column; button.append(label, document.createRange().createContextualFragment(icon("chevrons-up-down"))); button.setAttribute("aria-label", "Sort by " + column); button.addEventListener("click", () => { sort.direction = sort.key === column ? -sort.direction : 1; sort.key = column; button.title = sort.direction > 0 ? "Ascending" : "Descending"; draw(); }); th.append(button); headRow.append(th); });
    head.append(headRow); table.append(head, body); wrap.append(table); draw(); return wrap;
  }
  function renderValue(td, row, column, value) {
    if (!sensitive(column) || value == null || !String(value).includes("•")) { td.textContent = value == null || value === "" ? "—" : String(value); return; }
    const masked = document.createElement("span"); masked.className = "masked-value"; masked.textContent = String(value);
    if (state.user?.role !== "admin") { td.append(masked); return; }
    const reveal = document.createElement("button"); reveal.type = "button"; reveal.className = "reveal-button"; reveal.textContent = "Reveal"; reveal.setAttribute("aria-label", "Reveal " + column + " for " + row.roll_no);
    reveal.addEventListener("click", () => revealValue(row.roll_no, column, masked, reveal)); td.append(masked, reveal);
  }
  async function revealValue(rollNo, column, display, button) {
    button.disabled = true; button.textContent = "Revealing…";
    try { const response = await api("/api/reveal", { method: "POST", body: JSON.stringify({ roll_no: rollNo, column: column }) }); display.textContent = response.values?.[0] == null ? "—" : String(response.values[0]); display.classList.remove("masked-value"); button.disabled = false; button.textContent = "Hide"; button.onclick = () => { display.textContent = "••••"; display.classList.add("masked-value"); button.textContent = "Reveal"; button.onclick = () => revealValue(rollNo, column, display, button); }; }
    catch (error) { button.disabled = false; button.textContent = "Reveal"; button.title = error.message; }
  }
  function downloadCsv(rows, filename) {
    if (!rows?.length) return;
    const columns = Object.keys(rows[0]), q = (v) => { let value = String(v == null ? "" : v); if (typeof v === "string" && /^[=+@\-\t\r]/.test(value)) value = "'" + value; return '"' + value.replaceAll('"', '""') + '"'; };
    const csv = [columns.map(q).join(","), ...rows.map((row) => columns.map((key) => q(row[key])).join(","))].join("\r\n");
    const url = URL.createObjectURL(new Blob(["\uFEFF", csv], { type: "text/csv;charset=utf-8" })); const link = document.createElement("a"); link.href = url; link.download = filename; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  function openRows(options) {
    state.dialog = { table: options.table, school: options.school || "", page: 1, pageSize: 25, search: "", sequence: 0 };
    $("#data-dialog-title").textContent = options.school || options.table;
    $("#data-dialog-kicker").textContent = options.school ? "STUDENTS BY SCHOOL" : "TABLE PREVIEW";
    $("#data-dialog-subtitle").textContent = options.school ? "Sensitive fields remain masked until revealed." : "Paginated database rows. Sensitive fields remain masked.";
    $("#data-dialog-search").value = ""; $("#data-dialog").showModal(); loadRows();
  }
  async function loadRows() {
    if (!state.dialog) return;
    const current = state.dialog, seq = ++current.sequence;
    const path = current.school ? "/api/students" : "/api/table-rows";
    const params = new URLSearchParams({ table: current.table, school: current.school, search: current.search, page: String(current.page), page_size: String(current.pageSize) });
    $("#data-dialog-table").innerHTML = '<div class="loading-state"><span class="spinner"></span>Loading rows</div>';
    try {
      const data = await api(path + "?" + params); if (state.dialog !== current || current.sequence !== seq) return;
      const rows = data.rows || []; current.total = Number(data.total || 0);
      $("#data-dialog-count").textContent = fmt(current.total) + " matching row(s)";
      $("#data-dialog-table").replaceChildren(renderTable(rows, "No matching rows."));
      const pages = Math.max(1, Math.ceil(current.total / current.pageSize)); $("#data-dialog-page-label").textContent = `Page ${current.page} of ${pages}`;
      $("#data-dialog-prev").disabled = current.page <= 1; $("#data-dialog-next").disabled = current.page >= pages;
      const exportButton = $("#data-dialog-export"); exportButton.disabled = !rows.length; exportButton.onclick = () => downloadCsv(rows, current.table + "-page-" + current.page + ".csv");
    } catch (error) { const message = document.createElement("div"); message.className = "inline-status error"; message.textContent = error.message; $("#data-dialog-table").replaceChildren(message); }
  }
  function sqlDisclosure(detail) {
    const details = document.createElement("details"); details.className = "sql-details";
    const summary = document.createElement("summary"), chevron = document.createElement("span"), label = document.createElement("span"), source = document.createElement("span"), copy = document.createElement("button");
    chevron.className = "sql-chevron"; label.textContent = "SQL query"; source.className = "sql-source"; source.textContent = detail.source_tables?.length ? "Source: " + detail.source_tables.join(", ") : ""; copy.type = "button"; copy.className = "sql-copy"; copy.textContent = "Copy";
    copy.addEventListener("click", async (event) => { event.preventDefault(); event.stopPropagation(); try { await navigator.clipboard.writeText(detail.sql || ""); copy.textContent = "Copied"; } catch { copy.textContent = "Copy unavailable"; } setTimeout(() => { copy.textContent = "Copy"; }, 1400); });
    summary.append(chevron, label, source, copy); const code = document.createElement("pre"); code.className = "sql-block"; code.textContent = detail.sql || ""; details.append(summary, code); return details;
  }
  function previewCard(detail, messageIndex, detailIndex) {
    const card = document.createElement("section"); card.className = "preview-panel";
    const title = document.createElement("h3"); title.textContent = "Review proposed update";
    const meta = document.createElement("p"); meta.className = "preview-meta"; meta.textContent = `${fmt(detail.matched_rows)} row(s) match · ${fmt(detail.would_change_rows)} expected to change · ${(detail.source_tables || []).join(", ")}`;
    const values = document.createElement("div"); values.className = "preview-values";
    [["Before", detail.before || []], ["After preview", detail.after || []]].forEach(([caption, rows]) => { const section = document.createElement("section"), h = document.createElement("h4"); h.textContent = caption; section.append(h, renderTable(rows, "No matching row.")); values.append(section); });
    card.append(title, sqlDisclosure(detail), meta, values);
    const message = document.createElement("div");
    if (detail.status === "applied") { message.className = "inline-status success"; message.textContent = `Confirmed · ${fmt(detail.updated_rows)} row(s) updated.`; card.append(message); }
    else if (detail.status === "cancelled") { message.className = "inline-status warning"; message.textContent = "Cancelled. The database was not modified."; card.append(message); }
    else if (!detail.matched_rows) { message.className = "inline-status warning"; message.textContent = "No matching roll number was found."; card.append(message); }
    else if (!detail.preview_id) { message.className = "inline-status error"; message.textContent = "This preview expired. Run the request again."; card.append(message); }
    else { const actions = document.createElement("div"), yes = document.createElement("button"), no = document.createElement("button"); actions.className = "preview-actions"; yes.type = "button"; yes.className = "button button-primary"; yes.textContent = "Confirm and apply"; no.type = "button"; no.className = "button button-secondary"; no.textContent = "Cancel"; yes.addEventListener("click", () => confirmUpdate(detail, messageIndex, detailIndex, yes, no)); no.addEventListener("click", () => cancelUpdate(detail, messageIndex, detailIndex)); actions.append(yes, no); card.append(actions); }
    return card;
  }
  function responseChart(rows) {
    if (!rows?.length || rows.length > 30) return null; const keys = Object.keys(rows[0]); if (keys.length !== 2) return null;
    const valueKey = keys.find((key) => rows.every((row) => row[key] != null && Number.isFinite(Number(row[key])))); if (!valueKey || sensitive(valueKey)) return null;
    const labelKey = keys.find((key) => key !== valueKey), max = Math.max(0, ...rows.map((row) => Number(row[valueKey])));
    const chart = document.createElement("div"); chart.className = "response-chart";
    rows.forEach((row) => { const line = document.createElement("div"); line.className = "response-bar-row"; const name = document.createElement("span"); name.className = "response-bar-name"; name.textContent = valueText(row[labelKey]); const track = document.createElement("span"); track.className = "response-bar-track"; const bar = document.createElement("span"); bar.className = "response-bar"; bar.style.width = (max ? Number(row[valueKey]) / max * 100 : 0) + "%"; track.append(bar); const amount = document.createElement("span"); amount.className = "response-bar-value"; amount.textContent = fmt(row[valueKey]); line.append(name, track, amount); chart.append(line); }); return chart;
  }
  function resultCard(detail, messageIndex, detailIndex) {
    if (detail.action === "preview") return previewCard(detail, messageIndex, detailIndex);
    const section = document.createElement("section"); section.className = "result-section";
    const prompt = document.createElement("p"); prompt.className = "result-prompt"; prompt.textContent = "Your request: " + (detail.prompt || ""); section.append(prompt, sqlDisclosure(detail));
    if (detail.error) { const error = document.createElement("div"); error.className = "inline-status error"; error.textContent = detail.error; section.append(error); }
    else if (Array.isArray(detail.rows)) {
      const chart = responseChart(detail.rows); if (chart) section.append(chart);
      const toolbar = document.createElement("div"); toolbar.className = "result-toolbar"; const heading = document.createElement("div"); heading.className = "result-heading"; heading.textContent = "Query results";
      const amount = document.createElement("span"); amount.className = "result-count"; amount.textContent = fmt(detail.rows.length) + " row(s)"; heading.append(amount);
      const exportButton = document.createElement("button"); exportButton.type = "button"; exportButton.className = "button button-secondary"; exportButton.innerHTML = icon("download") + "<span>Export masked CSV</span>"; exportButton.addEventListener("click", () => downloadCsv(detail.rows, "student-query-" + (messageIndex + 1) + ".csv")); toolbar.append(heading, exportButton);
      section.append(toolbar, renderTable(detail.rows, "No rows returned by this query."));
    }
    return section;
  }
  function renderChat() {
    const root = $("#chat-messages"); root.replaceChildren();
    if (!state.chat.length) { root.append($(".chat-welcome").cloneNode(true), $("#suggested-questions").cloneNode(true)); installIcons(root); $$(".suggestion-button", root).forEach((button) => button.addEventListener("click", () => sendPrompt(button.dataset.prompt, false))); $("#retry-chat").classList.add("hidden"); return; }
    state.chat.forEach((message, index) => {
      const article = document.createElement("article"); article.className = "chat-message " + (message.role === "user" ? "user-message" : "assistant-message");
      const avatar = document.createElement("div"); avatar.className = "chat-avatar"; avatar.textContent = message.role === "user" ? "Y" : "S";
      const body = document.createElement("div"); body.className = "chat-message-body";
      const meta = document.createElement("div"); meta.className = "chat-message-meta"; meta.textContent = message.role === "user" ? "You" : "Records assistant";
      const copy = document.createElement("div"); copy.className = "chat-message-copy"; copy.textContent = message.content; body.append(meta, copy);
      (message.details || []).forEach((detail, detailIndex) => body.append(resultCard(detail, index, detailIndex)));
      if (message.error) { const retry = document.createElement("button"); retry.type = "button"; retry.className = "small-button"; retry.innerHTML = icon("rotate-ccw") + "<span>Retry</span>"; retry.addEventListener("click", retryChat); body.append(retry); }
      article.append(avatar, body); root.append(article);
    });
    root.scrollTop = root.scrollHeight; $("#retry-chat").classList.toggle("hidden", !state.canRetry);
  }
  async function confirmUpdate(detail, messageIndex, detailIndex, yes, no) {
    yes.disabled = true; no.disabled = true; yes.textContent = "Applying…";
    try { const result = await api("/api/confirm", { method: "POST", body: JSON.stringify({ preview_id: detail.preview_id }) }); const target = state.chat[messageIndex].details[detailIndex]; target.after = result.after || target.after; target.updated_rows = result.updated_rows; target.status = "applied"; target.preview_id = null; renderChat(); await loadWorkspace(); }
    catch (error) { yes.disabled = false; no.disabled = false; yes.textContent = "Confirm and apply"; const note = document.createElement("div"); note.className = "inline-status error"; note.textContent = error.message; yes.parentElement.after(note); }
  }
  async function cancelUpdate(detail, messageIndex, detailIndex) {
    try { await api("/api/cancel", { method: "POST", body: JSON.stringify({ preview_id: detail.preview_id }) }); }
    catch (error) { setAlert("#chat-error", error.message); return; }
    state.chat[messageIndex].details[detailIndex].status = "cancelled"; state.chat[messageIndex].details[detailIndex].preview_id = null; renderChat();
  }
  async function sendPrompt(prompt, retry) {
    prompt = String(prompt || "").trim(); if (!prompt || state.busy) return;
    let previous;
    if (retry && state.lastRequest) { previous = state.lastRequest.history; if (state.chat.at(-1)?.role === "assistant") state.chat.pop(); if (state.chat.at(-1)?.role === "user") state.chat.pop(); }
    else { previous = state.chat.map((message) => ({ role: message.role, content: message.content })); state.lastRequest = { prompt: prompt, history: previous }; }
    state.chat.push({ role: "user", content: prompt }); const answer = { role: "assistant", content: "Working on your request…" }; state.chat.push(answer);
    state.busy = true; state.canRetry = false; state.requestId = window.crypto?.randomUUID ? crypto.randomUUID() : String(Date.now()) + "-" + Math.random().toString(16).slice(2);
    $("#send-chat").classList.add("hidden"); $("#stop-chat").classList.remove("hidden"); $("#chat-input").value = ""; $("#chat-input").style.height = "auto"; renderChat();
    try { const result = await api("/api/chat", { method: "POST", body: JSON.stringify({ prompt: prompt, history: previous, request_id: state.requestId }) }); answer.content = result.answer; answer.details = result.details || []; answer.details.forEach((detail) => { detail.prompt = prompt; }); }
    catch (error) { answer.content = error.payload?.stopped ? "Request stopped." : "Request failed: " + error.message; answer.error = true; state.canRetry = true; }
    finally { state.busy = false; state.requestId = ""; $("#send-chat").classList.remove("hidden"); $("#stop-chat").classList.add("hidden"); renderChat(); $("#chat-input").focus(); }
  }
  async function stopChat() {
    if (!state.busy || !state.requestId) return; const button = $("#stop-chat"); button.disabled = true;
    try { await api("/api/stop", { method: "POST", body: JSON.stringify({ request_id: state.requestId }) }); }
    catch (error) { setAlert("#chat-error", "Stop request failed: " + error.message); }
    finally { button.disabled = false; }
  }
  function retryChat() { if (state.lastRequest) sendPrompt(state.lastRequest.prompt, true); }
  async function clearChat() {
    if (state.busy) await stopChat();
    const previews = state.chat.flatMap((m) => m.details || []).filter((d) => d.action === "preview" && d.preview_id && !d.status);
    await Promise.allSettled(previews.map((d) => api("/api/cancel", { method: "POST", body: JSON.stringify({ preview_id: d.preview_id }) })));
    state.chat = []; state.lastRequest = null; state.canRetry = false; $("#chat-error").classList.add("hidden"); renderChat();
  }
  async function connectDatabase(event) {
    event.preventDefault(); const button = $("#connect-submit"), label = button.querySelector("span:last-child"), old = label.textContent;
    button.disabled = true; label.textContent = "Connecting…"; $("#connection-error").classList.add("hidden");
    try { const form = event.currentTarget; const result = await api("/api/connect", { method: "POST", body: JSON.stringify(Object.fromEntries(new FormData(form).entries())) }); setConnection(true, result.host, result.database); $("input[name='password']", form).value = ""; $("#connection-dialog").close(); await loadWorkspace(); }
    catch (error) { setAlert("#connection-error", error.message); }
    finally { button.disabled = false; label.textContent = old; }
  }
  function setUser(user) {
    state.user = user;
    const badge = $("#user-badge"); badge.textContent = user ? `${user.username} · ${user.role}` : ""; badge.classList.toggle("hidden", !user);
    $("#change-password-open").classList.toggle("hidden", !user);
    $("#logout-button").classList.toggle("hidden", !user);
    $("#sidebar-logout-button").classList.toggle("hidden", !user);
    $("#manage-users-open").classList.toggle("hidden", !user || user.role !== "admin");
    $("#report-sensitive-label").classList.toggle("hidden", !user || user.role !== "admin");
  }
  async function startAuthenticatedWorkspace() {
    const result = await api("/api/session");
    if (!result.authenticated) { const dialog = $("#login-dialog"); if (!dialog.open) dialog.showModal(); return; }
    setUser(result); $("#login-dialog").close();
    if (result.must_change) { $("#password-dialog").showModal(); return; }
    await checkConnection();
  }
  async function signIn(event) {
    event.preventDefault(); const form = event.currentTarget, button = $("#login-submit"); button.disabled = true; $("#login-error").classList.add("hidden");
    try {
      const result = await api("/api/login", { method: "POST", body: JSON.stringify(Object.fromEntries(new FormData(form).entries())) });
      setUser(result); $("input[name='password']", form).value = ""; $("#login-dialog").close();
      if (result.must_change) $("#password-dialog").showModal(); else await checkConnection();
    } catch (error) { setAlert("#login-error", error.message); }
    finally { button.disabled = false; }
  }
  async function savePassword(event) {
    event.preventDefault(); const values = Object.fromEntries(new FormData(event.currentTarget).entries());
    if (values.new_password !== values.confirm_password) { setAlert("#password-error", "The new passwords do not match."); return; }
    try { await api("/api/password", { method: "POST", body: JSON.stringify(values) }); $("#password-form").reset(); $("#password-dialog").close(); if (state.user) state.user.must_change = false; await checkConnection(); }
    catch (error) { setAlert("#password-error", error.message); }
  }
  async function signOut() {
    try { await api("/api/logout", { method: "POST", body: "{}" }); } catch (_) { /* the server session expires on restart */ }
    state.user = null; state.data = null; state.chat = []; location.reload();
  }
  async function loadUsers() {
    const result = await api("/api/users"), root = $("#users-list"); root.replaceChildren();
    result.users.forEach((user) => {
      const row = document.createElement("div"); row.className = "user-row";
      const copy = document.createElement("span"); copy.innerHTML = "<strong></strong><small></small>";
      $("strong", copy).textContent = user.username; $("small", copy).textContent = `${user.active ? "Active" : "Deactivated"} · ${user.must_change ? "Password change required" : "Password set"}`; row.append(copy);
      if (user.role === "employee") { const action = document.createElement("button"); action.type = "button"; action.className = "small-button"; action.textContent = user.active ? "Deactivate" : "Reactivate"; action.addEventListener("click", async () => { await api("/api/users", { method: "POST", body: JSON.stringify({ action: "set_active", username: user.username, active: !user.active }) }); await loadUsers(); }); row.append(action); }
      root.append(row);
    });
  }
  async function createEmployee(event) {
    event.preventDefault();
    try { await api("/api/users", { method: "POST", body: JSON.stringify(Object.fromEntries(new FormData(event.currentTarget).entries())) }); event.currentTarget.reset(); $("#users-error").classList.add("hidden"); await loadUsers(); }
    catch (error) { setAlert("#users-error", error.message); }
  }
  function renderReportPreview(preview) {
    state.reportId = preview.report_id;
    const root = $("#report-preview-panel"); root.replaceChildren(); root.classList.remove("hidden");
    const tables = Object.entries(preview.tables || {});

    const header = document.createElement("div"); header.className = "rp-header";
    const titleWrap = document.createElement("div"); titleWrap.className = "rp-title-wrap";
    const kicker = document.createElement("div"); kicker.className = "rp-kicker"; kicker.textContent = "REPORT PREVIEW";
    const heading = document.createElement("h3"); heading.textContent = preview.title;
    titleWrap.append(kicker, heading);
    const privacyBadge = document.createElement("span");
    privacyBadge.className = "rp-privacy-badge" + (preview.include_sensitive ? " is-sensitive" : " is-safe");
    privacyBadge.innerHTML = icon(preview.include_sensitive ? "triangle-alert" : "shield-check");
    const privacyLabel = document.createElement("span");
    privacyLabel.textContent = preview.include_sensitive ? "Unmasked PAN/mobile" : "Sensitive fields masked";
    privacyBadge.append(privacyLabel);
    header.append(titleWrap, privacyBadge);

    const stats = document.createElement("div"); stats.className = "rp-stats";
    [
      ["Students selected", fmt(preview.student_count)],
      ["Scope table", preview.scope_table || "students"],
      ["Tables included", fmt(tables.length)],
    ].forEach(([label, value]) => {
      const tile = document.createElement("div"); tile.className = "rp-stat";
      const l = document.createElement("span"); l.textContent = label;
      const v = document.createElement("strong"); v.textContent = value;
      tile.append(l, v); stats.append(tile);
    });

    const filtersSection = document.createElement("div"); filtersSection.className = "rp-section";
    const filtersLabel = document.createElement("div"); filtersLabel.className = "rp-section-label"; filtersLabel.textContent = "Filters applied";
    const filterList = document.createElement("div"); filterList.className = "rp-chip-list";
    if (preview.filters?.length) {
      preview.filters.forEach((f) => {
        const chip = document.createElement("span"); chip.className = "rp-filter-chip";
        const col = document.createElement("code"); col.textContent = f.column;
        const op = document.createElement("span"); op.className = "rp-filter-op"; op.textContent = f.operator;
        chip.append(col, op);
        if (f.value != null && String(f.value) !== "") {
          const val = document.createElement("span"); val.className = "rp-filter-val"; val.textContent = String(f.value);
          chip.append(val);
        }
        filterList.append(chip);
      });
    } else {
      const none = document.createElement("span"); none.className = "rp-muted-pill"; none.textContent = "None — all matching records";
      filterList.append(none);
    }
    filtersSection.append(filtersLabel, filterList);

    const tablesSection = document.createElement("div"); tablesSection.className = "rp-section";
    const tablesLabel = document.createElement("div"); tablesLabel.className = "rp-section-label"; tablesLabel.textContent = "Tables & fields in this report";
    const tableGrid = document.createElement("div"); tableGrid.className = "rp-table-grid";
    tables.forEach(([table, detail]) => {
      const card = document.createElement("div"); card.className = "rp-table-card";
      const cardHead = document.createElement("div"); cardHead.className = "rp-table-head";
      const nameWrap = document.createElement("span"); nameWrap.className = "rp-table-name";
      const glyph = document.createElement("span"); glyph.innerHTML = icon("table");
      const name = document.createElement("strong"); name.textContent = table;
      nameWrap.append(glyph, name);
      const count = document.createElement("span"); count.className = "rp-row-pill";
      const rowCount = Number(detail.rows || 0);
      count.textContent = `${fmt(rowCount)} ${rowCount === 1 ? "row" : "rows"}`;
      cardHead.append(nameWrap, count);
      const fields = document.createElement("div"); fields.className = "rp-chip-list";
      (detail.columns || []).forEach((col) => {
        const chip = document.createElement("code"); chip.className = "rp-field-chip"; chip.textContent = col;
        fields.append(chip);
      });
      card.append(cardHead, fields);
      tableGrid.append(card);
    });
    tablesSection.append(tablesLabel, tableGrid);

    const privacy = document.createElement("div");
    privacy.className = "rp-privacy-note" + (preview.include_sensitive ? " is-sensitive" : "");
    privacy.textContent = preview.include_sensitive
      ? "Warning: This report will include unmasked PAN and mobile number values. Store the downloaded file securely."
      : "PAN and mobile values remain masked in this report; employee accounts do not receive sensitive fields.";

    root.append(header, stats, filtersSection, tablesSection, privacy);
    $("#report-format-wrap").classList.remove("hidden"); $("#report-download").classList.remove("hidden");
  }
  async function previewReport() {
    const instruction = $("#report-instruction").value.trim(); if (!instruction) { setAlert("#report-error", "Describe the report you want."); return; }
    const includeSensitive = $("#report-include-sensitive").checked;
    if (includeSensitive && !window.confirm("The downloaded report will include unmasked PAN/mobile values. Continue only if the file will be stored securely.")) return;
    const button = $("#report-preview"); button.disabled = true; button.textContent = "Preparing preview…"; $("#report-error").classList.add("hidden"); $("#report-download").classList.add("hidden"); $("#report-format-wrap").classList.add("hidden"); $("#report-preview-panel").classList.add("hidden"); state.reportId = null;
    try { renderReportPreview(await api("/api/report/preview", { method: "POST", body: JSON.stringify({ instruction, include_sensitive: includeSensitive }) })); }
    catch (error) { setAlert("#report-error", error.message); }
    finally { button.disabled = false; button.textContent = "Preview report scope"; }
  }
  async function downloadReport() {
    if (!state.reportId) return;
    const fileType = $("#report-format").value, formatNames = { pdf: "PDF", docx: "Word", xlsx: "Excel" };
    const button = $("#report-download"); button.disabled = true; button.querySelector("span:last-child").textContent = `Creating ${formatNames[fileType]}…`;
    try {
      const response = await fetch("/api/report/download", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ report_id: state.reportId, format: fileType }) });
      if (!response.ok) { const error = await response.json().catch(() => ({})); throw new Error(error.error || `Request failed (${response.status}).`); }
      const blob = await response.blob(), url = URL.createObjectURL(blob), link = document.createElement("a"), disposition = response.headers.get("Content-Disposition") || "", match = disposition.match(/filename="([^"]+)"/); link.href = url; link.download = match?.[1] || `student-report.${fileType}`; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); state.reportId = null; $("#report-download").classList.add("hidden"); $("#report-format-wrap").classList.add("hidden");
    } catch (error) { setAlert("#report-error", error.message); }
    finally { button.disabled = false; button.innerHTML = `${icon("download")}<span>Download report</span>`; }
  }
  async function checkConnection() {
    try { const info = await api("/api/status"), form = $("#connection-form"); setConnection(info.configured, info.host, info.database); $("input[name='host']", form).value = info.host || "localhost"; $("input[name='port']", form).value = info.port || "3306"; $("input[name='user']", form).value = info.user || "root"; $("input[name='database']", form).value = info.database || "student_db"; if (!info.configured) $("#connection-dialog").showModal(); else await loadWorkspace(); }
    catch (error) { setConnection(false); setAlert("#overview-error", "Local API unavailable: " + error.message); }
  }
  async function refreshWorkspace() {
    try {
      const session = await api("/api/session");
      if (!session.authenticated) {
        state.user = null; setUser(null); setConnection(false);
        const dialog = $("#login-dialog"); if (dialog && !dialog.open) dialog.showModal();
        return;
      }
      setUser(session);
      if (session.must_change) { if (!$("#password-dialog").open) $("#password-dialog").showModal(); return; }
      await checkConnection();
    } catch (error) {
      const dialog = $("#login-dialog"); if (dialog && !dialog.open) dialog.showModal();
      setAlert("#login-error", error.message);
    }
  }
  let searchTimer;
  function wire() {
    $$(".nav-button").forEach((button) => button.addEventListener("click", () => selectPage(button.dataset.page)));
    $$('[data-go="architecture"]').forEach((button) => button.addEventListener("click", () => selectPage("architecture")));
    $("#collapse-sidebar").addEventListener("click", () => { document.body.classList.toggle("sidebar-collapsed"); localStorage.setItem("student-sidebar-collapsed", document.body.classList.contains("sidebar-collapsed") ? "1" : "0"); });
    if (localStorage.getItem("student-sidebar-collapsed") === "1") document.body.classList.add("sidebar-collapsed");
    $("#refresh-data").addEventListener("click", refreshWorkspace); $("#school-sort").addEventListener("change", renderSchools);
    $("#column-search").addEventListener("input", () => { if (state.data) renderArchitecture(state.data.architecture); });
    $("#open-connection").addEventListener("click", () => $("#connection-dialog").showModal()); $("#connection-close").addEventListener("click", () => $("#connection-dialog").close()); $("#connection-form").addEventListener("submit", connectDatabase);
    const openPasswordDialog = () => {
      const mandatory = Boolean(state.user?.must_change);
      $("#password-close").classList.toggle("hidden", mandatory);
      $("#password-cancel").classList.toggle("hidden", mandatory);
      $("#password-error").classList.add("hidden");
      $("#password-form").reset();
      $("#password-dialog").showModal();
    };
    const closePasswordDialog = () => {
      if (state.user?.must_change) return;
      $("#password-form").reset();
      $("#password-error").classList.add("hidden");
      $("#password-dialog").close();
    };
    $("#login-form").addEventListener("submit", signIn); $("#password-form").addEventListener("submit", savePassword); $("#change-password-open").addEventListener("click", openPasswordDialog); $("#password-close").addEventListener("click", closePasswordDialog); $("#password-cancel").addEventListener("click", closePasswordDialog); $("#logout-button").addEventListener("click", signOut); $("#sidebar-logout-button").addEventListener("click", signOut);
    $("#toggle-login-password").addEventListener("click", () => {
      const input = $("#login-password"), button = $("#toggle-login-password"), visible = input.type === "password";
      input.type = visible ? "text" : "password"; button.setAttribute("aria-pressed", String(visible));
      button.setAttribute("aria-label", visible ? "Hide password" : "Show password"); button.innerHTML = icon(visible ? "eye-off" : "eye");
    });
    $("#login-dialog").addEventListener("cancel", (event) => event.preventDefault()); $("#password-dialog").addEventListener("cancel", (event) => { if (state.user?.must_change) event.preventDefault(); else { $("#password-form").reset(); $("#password-error").classList.add("hidden"); } });
    $("#manage-users-open").addEventListener("click", () => { $("#users-dialog").showModal(); loadUsers().catch((error) => setAlert("#users-error", error.message)); }); $("#users-close").addEventListener("click", () => $("#users-dialog").close()); $("#users-form").addEventListener("submit", createEmployee);
    $("#admin-quick-users").addEventListener("click", () => { $("#users-dialog").showModal(); loadUsers().catch((error) => setAlert("#users-error", error.message)); });
    $("#admin-quick-report").addEventListener("click", () => $("#report-dialog").showModal());
    $("#admin-quick-chat").addEventListener("click", () => selectPage("chat"));
    $("#report-open").addEventListener("click", () => $("#report-dialog").showModal()); $("#report-close").addEventListener("click", () => $("#report-dialog").close()); $("#report-preview").addEventListener("click", previewReport); $("#report-download").addEventListener("click", downloadReport);
    const invalidateReportPreview = () => { state.reportId = null; $("#report-download").classList.add("hidden"); $("#report-format-wrap").classList.add("hidden"); $("#report-preview-panel").classList.add("hidden"); };
    $("#report-instruction").addEventListener("input", invalidateReportPreview); $("#report-include-sensitive").addEventListener("change", invalidateReportPreview);
    $("#data-dialog-close").addEventListener("click", () => $("#data-dialog").close()); $("#data-dialog").addEventListener("close", () => { state.dialog = null; });
    $("#data-dialog-prev").addEventListener("click", () => { if (state.dialog?.page > 1) { state.dialog.page--; loadRows(); } }); $("#data-dialog-next").addEventListener("click", () => { if (state.dialog) { state.dialog.page++; loadRows(); } });
    $("#data-dialog-search").addEventListener("input", () => { clearTimeout(searchTimer); searchTimer = setTimeout(() => { if (state.dialog) { state.dialog.search = $("#data-dialog-search").value.trim(); state.dialog.page = 1; loadRows(); } }, 180); });
    $("#chat-form").addEventListener("submit", (event) => { event.preventDefault(); sendPrompt($("#chat-input").value, false); });
    $("#chat-input").addEventListener("keydown", (event) => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); $("#chat-form").requestSubmit(); } });
    $("#chat-input").addEventListener("input", (event) => { event.target.style.height = "auto"; event.target.style.height = Math.min(event.target.scrollHeight, 130) + "px"; });
    $("#stop-chat").addEventListener("click", stopChat); $("#retry-chat").addEventListener("click", retryChat); $("#clear-chat").addEventListener("click", clearChat);
    window.addEventListener("hashchange", () => { const name = location.hash.slice(1); if (["overview", "chat", "architecture"].includes(name)) selectPage(name); });
  }
  function init() { installIcons(); wire(); const initial = location.hash.slice(1); if (["overview", "chat", "architecture"].includes(initial)) selectPage(initial); startAuthenticatedWorkspace().catch((error) => { const dialog = $("#login-dialog"); if (dialog && !dialog.open) dialog.showModal(); setAlert("#login-error", error.message); }); }
  init();
})();
