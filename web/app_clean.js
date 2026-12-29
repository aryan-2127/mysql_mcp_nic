"use strict";
(() => {
  const state = { page: "overview", data: null, chat: [], busy: false, requestId: "", lastRequest: null, canRetry: false, dialog: null, dialogSequence: 0 };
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
    if (!response.ok) { const error = new Error(payload.error || `Request failed (${response.status}).`); error.payload = payload; throw error; }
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
    const refresh = $("#refresh-data"); refresh.disabled = true; refresh.classList.add("is-spinning"); loadingWorkspace();
    $("#overview-error").classList.add("hidden"); $("#architecture-error").classList.add("hidden");
    try {
      state.data = await api("/api/dashboard");
      renderOverview(state.data.summary); renderArchitecture(state.data.architecture);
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
  function renderOverview(summary) {
    const student = summary.students || {};
    const gender = new Map((summary.gender_counts || []).map((row) => [String(row.category || "").trim().toUpperCase(), Number(row.total)]));
    $("#total-students").textContent = fmt(student.total_students);
    $("#female-students").textContent = fmt((gender.get("F") || 0) + (gender.get("FEMALE") || 0));
    $("#male-students").textContent = fmt((gender.get("M") || 0) + (gender.get("MALE") || 0));
    $("#average-age").textContent = student.average_age == null ? "—" : Number(student.average_age).toFixed(1);
    const measures = [
      ["Missing mobile numbers", student.missing_mobile, true], ["Missing age", student.missing_age, true],
      ["Missing school", student.missing_school, true], ["Duplicate roll numbers", student.duplicate_roll_numbers, true],
      ["Family records linked", summary.linked_roll_numbers?.student_family, false],
      ["Academic records linked", summary.linked_roll_numbers?.student_academics, false]
    ];
    const coverage = $("#coverage-list"); coverage.replaceChildren();
    measures.forEach(([label, amount, issue]) => {
      const row = document.createElement("div"); row.className = "coverage-row";
      const title = document.createElement("span"); title.className = "coverage-state";
      const hasIssue = issue && Number(amount || 0) > 0; title.classList.toggle("warning", hasIssue);
      const mark = document.createElement("span"); mark.className = "status-icon"; mark.innerHTML = icon(hasIssue ? "triangle-alert" : "circle-check");
      const labelNode = document.createElement("span"); labelNode.textContent = label; title.append(mark, labelNode);
      const number = document.createElement("strong"); number.textContent = fmt(amount); row.append(title, number); coverage.append(row);
    });
    $("#school-count-label").textContent = fmt((summary.school_counts || []).length) + " schools · select one to browse";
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
    rows.forEach((item) => {
      const button = document.createElement("button"); button.type = "button"; button.className = "school-row"; button.title = "Browse " + item.school;
      const name = document.createElement("span"); name.className = "school-name"; name.textContent = item.school;
      const track = document.createElement("span"); track.className = "school-track";
      const fill = document.createElement("span"); fill.className = "school-fill"; fill.style.width = Math.max(1, Number(item.total) / max * 100) + "%"; track.append(fill);
      const amount = document.createElement("span"); amount.className = "school-total"; amount.textContent = fmt(item.total);
      button.append(name, track, amount); button.addEventListener("click", () => openRows({ table: "students", school: item.school })); root.append(button);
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
    const columns = Object.keys(rows[0]), q = (v) => '"' + String(v == null ? "" : v).replaceAll('"', '""') + '"';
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
    try { const result = await api("/api/connect", { method: "POST", body: JSON.stringify(Object.fromEntries(new FormData(event.currentTarget).entries())) }); setConnection(true, result.host, result.database); $("input[name='password']").value = ""; $("#connection-dialog").close(); await loadWorkspace(); }
    catch (error) { setAlert("#connection-error", error.message); }
    finally { button.disabled = false; label.textContent = old; }
  }
  async function checkConnection() {
    try { const info = await api("/api/status"); setConnection(info.configured, info.host, info.database); $("input[name='host']").value = info.host || "localhost"; $("input[name='port']").value = info.port || "3306"; $("input[name='user']").value = info.user || "root"; $("input[name='database']").value = info.database || "student_db"; if (!info.configured) $("#connection-dialog").showModal(); else await loadWorkspace(); }
    catch (error) { setConnection(false); setAlert("#overview-error", "Local API unavailable: " + error.message); }
  }
  let searchTimer;
  function wire() {
    $$(".nav-button").forEach((button) => button.addEventListener("click", () => selectPage(button.dataset.page)));
    $$('[data-go="architecture"]').forEach((button) => button.addEventListener("click", () => selectPage("architecture")));
    $("#collapse-sidebar").addEventListener("click", () => { document.body.classList.toggle("sidebar-collapsed"); localStorage.setItem("student-sidebar-collapsed", document.body.classList.contains("sidebar-collapsed") ? "1" : "0"); });
    if (localStorage.getItem("student-sidebar-collapsed") === "1") document.body.classList.add("sidebar-collapsed");
    $("#refresh-data").addEventListener("click", loadWorkspace); $("#school-sort").addEventListener("change", renderSchools);
    $("#column-search").addEventListener("input", () => { if (state.data) renderArchitecture(state.data.architecture); });
    $("#open-connection").addEventListener("click", () => $("#connection-dialog").showModal()); $("#connection-close").addEventListener("click", () => $("#connection-dialog").close()); $("#connection-form").addEventListener("submit", connectDatabase);
    $("#data-dialog-close").addEventListener("click", () => $("#data-dialog").close()); $("#data-dialog").addEventListener("close", () => { state.dialog = null; });
    $("#data-dialog-prev").addEventListener("click", () => { if (state.dialog?.page > 1) { state.dialog.page--; loadRows(); } }); $("#data-dialog-next").addEventListener("click", () => { if (state.dialog) { state.dialog.page++; loadRows(); } });
    $("#data-dialog-search").addEventListener("input", () => { clearTimeout(searchTimer); searchTimer = setTimeout(() => { if (state.dialog) { state.dialog.search = $("#data-dialog-search").value.trim(); state.dialog.page = 1; loadRows(); } }, 180); });
    $("#chat-form").addEventListener("submit", (event) => { event.preventDefault(); sendPrompt($("#chat-input").value, false); });
    $("#chat-input").addEventListener("keydown", (event) => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); $("#chat-form").requestSubmit(); } });
    $("#chat-input").addEventListener("input", (event) => { event.target.style.height = "auto"; event.target.style.height = Math.min(event.target.scrollHeight, 130) + "px"; });
    $("#stop-chat").addEventListener("click", stopChat); $("#retry-chat").addEventListener("click", retryChat); $("#clear-chat").addEventListener("click", clearChat);
    window.addEventListener("hashchange", () => { const name = location.hash.slice(1); if (["overview", "chat", "architecture"].includes(name)) selectPage(name); });
  }
  function init() { installIcons(); wire(); const initial = location.hash.slice(1); if (["overview", "chat", "architecture"].includes(initial)) selectPage(initial); checkConnection(); }
  init();
})();
