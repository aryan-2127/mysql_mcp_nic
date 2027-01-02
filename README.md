# Student Records Workspace

A **fully local** web application for exploring, querying, updating, and reporting on student records stored in MySQL. It combines:

- A clean, zero-CDN web interface (`web/`)
- A Python HTTP API and static-file server (`web_app.py`)
- A local SQLite authentication store (`access_control.py`)
- A local **Ollama** LLM (`qwen2.5:3b`) for natural-language queries and report planning
- A local **MCP** (Model Context Protocol) server (`student_mcp_server.py`) that enforces all schema, join, parameterization, masking, and role-based access rules

No student data leaves this computer, and no external CDNs or cloud APIs are used.

---

## Table of Contents

1. [Architecture Overview](#architecture-overview)
2. [Project File Map](#project-file-map)
3. [Database Schema & Relationships](#database-schema--relationships)
4. [Features](#features)
5. [How Every Query Works (End-to-End)](#how-every-query-works-end-to-end)
6. [Supported Query Types & Examples](#supported-query-types--examples)
7. [Complete Function-to-Function Execution Flow](#complete-function-to-function-execution-flow)
8. [Admin Update Workflow (Preview → Confirm)](#admin-update-workflow-preview--confirm)
9. [Report Builder (PDF, Word, Excel)](#report-builder-pdf-word-excel)
10. [Accounts, Roles & Permissions Matrix](#accounts-roles--permissions-matrix)
11. [MCP Tools Reference](#mcp-tools-reference)
12. [HTTP API Routes Reference](#http-api-routes-reference)
13. [Setup & Installation](#setup--installation)
14. [Running & Restarting](#running--restarting)
15. [Security Boundaries](#security-boundaries)
16. [Troubleshooting](#troubleshooting)

---

## Architecture Overview

```mermaid
flowchart LR
  U["Browser UI (web/)"] <-->|HTTP JSON + HttpOnly Cookie| W["web_app.py (127.0.0.1:8080)"]
  W <-->|PBKDF2 Auth| A["access_control.py + users.sqlite3"]
  W <-->|Local REST /api/chat| O["Ollama (qwen2.5:3b)"]
  W <-->|MCP stdio per request| M["student_mcp_server.py"]
  M <-->|Parameterized SQLAlchemy| DB[("MySQL (student_db)")]
  W -->|ReportLab / python-docx / openpyxl| FILES["Local PDF, Word, or Excel Download"]
```

- **`web_app.py`** owns HTTP serving, sessions, CSRF/Host/Origin checks, login throttling, chat orchestration, report orchestration, and PDF generation.
- **`student_mcp_server.py`** is spawned fresh via `stdio` for tool calls. It is the **single enforcement point** for allowlisted tables/columns, automatic cross-table `INNER JOIN`s, bound SQL parameters, read-only transactions, sensitive-field masking, and admin snapshot checks.
- **Ollama (`qwen2.5:3b`)** converts plain-English requests into structured tool calls or JSON report plans. It **never** executes raw SQL and **never** decides permissions.

---

## Project File Map

| File | Purpose |
| --- | --- |
| `web_app.py` | Local HTTP server (`127.0.0.1:8080`), session manager, Ollama chat loop, tool-argument normalizer, write-intent guard, report planner, and local PDF/Word/Excel renderers. |
| `student_mcp_server.py` | FastMCP server exposing 8 validated MySQL tools with automatic cross-table joins, operator alias normalization, masking, and snapshot hashing. |
| `access_control.py` | Local user account store in `%LOCALAPPDATA%\StudentRecords\users.sqlite3` using salted PBKDF2-HMAC-SHA256 (310,000 iterations). |
| `web/index.html` | Single-page workspace layout: Overview, Ask records, Table architecture, Login, Password change, Employee management, MySQL connection dialog, Report builder, and Row browser. |
| `web/app.js` | Frontend state, API wrapper, charts, completeness health card, report preview cards, chat/preview/confirm UI, CSV export, and auth/logout handling. |
| `web/styles.css` | Complete application theme, responsive layout, school enrolment bars, coverage health card, report preview cards, and logout button styles. |
| `web/login.css` | Dedicated split-screen login screen styling. |
| `web/report.css` | Responsive file-type selector styling for report downloads. |
| `web/icons.js` | Inline SVG icon library (zero external icon CDNs). |
| `run_student_records.bat` | One-click Windows launcher that checks `.venv`, starts Ollama if needed, verifies `qwen2.5:3b`, checks port `8080`, starts `web_app.py`, and opens the browser. |
| `import_students.py` | Utility script to import the sample CSV files into MySQL. |
| `students.csv`, `student_family.csv`, `student_academics.csv` | Sample student dataset (395 rows linked by `roll_no`). |
| `requirements.txt` | Python dependencies. |
| `.env.example` | Example environment configuration reference. |

---

## Database Schema & Relationships

All three tables live in MySQL (default database `student_db`) and link logically through **`roll_no`** (formatted like `ROLL001`–`ROLL395`).

| Table | Columns | Notes |
| --- | --- | --- |
| `students` | `roll_no`, `name`, `sex`, `age`, `school`, `address`, `mobile_number`, `pan_number` | `mobile_number` and `pan_number` are **sensitive fields** (masked by default). |
| `student_family` | `roll_no`, `famsize`, `guardian`, `Medu`, `Fedu`, `Mjob`, `Fjob` | `guardian` values are lowercase: `mother`, `father`, `other`. |
| `student_academics` | `roll_no`, `traveltime`, `studytime`, `failures` | All numeric fields support `SUM`, `AVG`, `MIN`, `MAX`. |

> **Important:** Every column in `query_student_records`—whether in `columns`, `filters_json`, `group_by`, `aggregate_column`, or `order_by`—is resolved across **all three tables**. If a request references fields from more than one table, the server automatically adds `INNER JOIN <table> ON <table>.roll_no = <base>.roll_no`.

---

## Features

- **Overview Dashboard (Role-Aware: Admin Console vs Employee View)**
  - Header displays a color-coded role pill (`ADMIN CONSOLE` for admins, `EMPLOYEE · READ-ONLY` for employees) and matching subtitle.
  - Live core KPIs: total students, female count, male count, average age.
  - **Admin Console panel** (rendered & served **only to admins**; omitted server-side for employees):
    - Quick action shortcuts: **Manage users**, **Create report**, and **Ask records**.
    - **Workspace accounts** card: total users, active employees, and pending password resets (from `access_control.list_users()` in `GET /api/dashboard`).
    - **Sensitive gaps** card: missing `mobile_number` and missing `pan_number` counts.
    - **Academic risk** card: students with `failures > 0` and average `studytime`.
    - **Guardian mix** card: proportional breakdown bars for `mother`, `father`, and `other`.
  - **Students by school (`ENROLMENT`)**: rank badges (`01`–`12`), proportional gradient bars, exact count + percentage share, dynamic sorting (most/fewest students, A–Z, Z–A), click any school to browse its paginated students.
  - **Data coverage (`RECORD QUALITY`)**: overall completeness health card and score bar, integrity check pills (missing mobile & PAN shown for **admins only**, plus missing age, missing school, duplicate roll numbers), and linked-record progress bars (`student_family`, `student_academics`).
  - **Tables at a glance**: row counts and one-click row browser for each table.
- **Ask Records (Natural-Language Assistant)**
  - Plain-English lookups across one, two, or all three tables.
  - Automatic typo normalization (`gnedr` → `gender` → `sex`, `rol` → `roll`, etc.).
  - Roll number padding (`140` → `ROLL140`).
  - Inline SQL disclosure (expandable, copyable) showing exact source tables.
  - Auto-rendered horizontal bar charts for 2-column numeric results (up to 30 rows).
  - Sortable result tables, masked CSV export, stop button, retry button, and clear chat.
- **Table Architecture**
  - Relationship diagram showing how `roll_no` links all three tables.
  - Live MySQL column names, types, collations, row counts, and instant column search.
- **Report Builder (PDF, Word, Excel)**
  - Describe a report in plain English.
  - Structured **Report Preview** showing title, privacy badge, stat tiles (students selected, scope table, tables included), filter chips, per-table cards with row counts and field chips, and privacy banner.
  - Select PDF, Word (`.docx`), or Excel (`.xlsx`) after reviewing the report scope. All formats are generated locally. PDF uses **ReportLab**, Word uses **python-docx**, and Excel uses **openpyxl**.
- **Authentication, Password Dialog & Logout**
  - Clean split-screen sign-in screen with show/hide password toggle (default credentials are intentionally not shown in the UI).
  - Forced password change on first sign-in for bootstrap and newly created employee accounts (`×`, **Cancel**, and `Esc` stay blocked while `must_change` is active).
  - Voluntary **Change password** dialog includes **Cancel**, top-right **`×`**, and **`Esc`** dismissal that resets the form and clears errors.
  - **Log out** buttons in both the **top bar** and the **bottom of the sidebar** (clears server session, cancels active requests, and wipes MySQL password from memory).

---

## How Every Query Works (End-to-End)

When a user sends a prompt in **Ask records**, it passes through these exact stages:

1. **Session & DB check** (`web_app.py`)
   - Verifies a valid `student_session` cookie, `must_change == False`, and an active MySQL connection in session memory.
2. **Employee write-intent guard** (`is_write_request()` in `web_app.py`)
   - If the signed-in user is an `employee` and asks to change/update/edit/delete/remove/set a record, the server **immediately responds**:
     > *"Only admins can update or modify student records. You are signed in as an employee with read-only access."*
   - No MCP tool or Ollama call is made.
3. **Prompt guardrails** (`prompt_guardrail_reason()` in `web_app.py`)
   - Blocks prompt-injection attempts, raw SQL statements, and destructive delete/drop requests before Ollama is called. A blocked prompt runs no database query.
4. **Prompt normalization** (`normalize_student_prompt()` in `web_app.py`)
   - Fixes common spelling mistakes in known schema words (e.g., `gnedr` → `gender`, `gendr` → `gender`, `rol` → `roll`) without altering identifiers or numbers.
5. **LLM tool selection** (Ollama `qwen2.5:3b`)
   - **Employees** are offered only `query_student_records`.
   - **Admins** are offered `query_student_records` and `preview_student_change`.
   - Up to 5 tool-call turns per prompt; users can click **Stop** at any time via `POST /api/stop`.
6. **Argument normalization** (`normalize_tool_arguments()` in `web_app.py` **and** coercions in `student_mcp_server.py`)
   - Converts `filters_json` (list/dict) and `changes_json` (dict) into JSON strings.
   - Replaces `null` optional fields with safe defaults (`""`, `"*"`, `[]`, `100`, `0`, `False`).
7. **Validation & cross-table join builder** (`query_student_records()` in `student_mcp_server.py`)
   - Resolves every column in `columns`, `filters_json`, `group_by`, `aggregate_column`, and `order_by` against `TABLE_COLUMNS`.
   - Normalizes safe filter operator aliases:
     - `=`, `==`, `eq`, `equal`, `equals`, `is`, empty/`null` → `=`
     - `!=`, `<>`, `ne`, `neq`, `not equal`, `is not` → `!=`
     - `>`, `gt`, `greater than` → `>`
     - `>=`, `gte`, `ge` → `>=`
     - `<`, `lt`, `less than` → `<`
     - `<=`, `lte`, `le` → `<=`
     - `contains`, `like`, `ilike`, `startswith`, `match` → `contains` (escaped `LIKE`)
     - `in` (1–100 simple values)
     - `is null`, `is not null`
   - Rejects comparison filters (`=`, `!=`, `>`, `>=`, `<`, `<=`) whose value is `null`/missing so the model cannot accidentally run `WHERE col = NULL` and falsely report 0 rows.
   - **Roll number padding** (`_roll_value()` in `student_mcp_server.py`): pads `13`, `"13"`, `"roll13"`, `"ROLL13"`, and `"roll 13"` → `ROLL013` while preserving 3+ digit IDs like `ROLL130` and `ROLL1000`.
   - Automatically adds `INNER JOIN` clauses on `roll_no` whenever more than one table is referenced.
   - Prevents `ONLY_FULL_GROUP_BY` errors by selecting only grouping columns plus the `aggregate_value` expression.
8. **Execution & masking**
   - Opens a `SET TRANSACTION READ ONLY` transaction in MySQL.
   - Executes with SQLAlchemy bound parameters (never string-interpolated user values).
   - Masks `mobile_number` and `pan_number` according to role:
     - **Admin**: keeps last 4 characters (e.g., `••••••3210`) and shows a **Reveal** button in the UI.
     - **Employee**: fully redacted (`••••••••`) and blocked from selecting/filtering/grouping/aggregating sensitive columns.
9. **Zero-Hallucination Grounding** (`needs_database_tool()` & `grounded_lookup_answer()` in `web_app.py`)
   - If the model tries to answer a student-data question **without** calling a database tool, the server nudges it once to call the tool; if it still refuses, the server refuses to guess.
   - If a read query returns **0 rows**, the server deterministically returns: *"I couldn’t find any matching record in the database for that request (0 rows returned)."*
   - If a read query returns **1 row**, the server formats the answer **directly from the actual MySQL row dict** so the text never contradicts the database.
   - If a read query returns **2+ rows**, the server reports the exact row count and source table(s) and points to the results table below.
10. **Response rendering** (`web/app.js`)
   - Displays the grounded assistant message, expandable SQL query with source table list, optional bar chart, sortable table, and masked CSV export.

---

## Supported Query Types & Examples

| Goal | Example prompt | What the server runs |
| --- | --- | --- |
| Single-table lookup | `Show school and age for roll 100` | `SELECT roll_no, school, age FROM students WHERE roll_no = 'ROLL100'` |
| Cross-table filter | `All names and roll no whose guardian is mother` | `SELECT students.roll_no, students.name FROM students INNER JOIN student_family ON student_family.roll_no = students.roll_no WHERE student_family.guardian = 'mother'` |
| Cross-table select | `Who is guardian of roll 140` | Resolves `guardian` to `student_family` even if the model picked `students`, joins on `roll_no`, pads `140` → `ROLL140`. |
| 3-table query | `Show name, guardian, and failures for roll 100` | Joins `students`, `student_family`, and `student_academics` on `roll_no`. |
| Grouping & counting | `How many students are in each school?` | `GROUP BY school` with `COUNT(*) AS aggregate_value` + auto bar chart. |
| Gender ranking by school | `Show school names in order of highest no of females` | Filters `students.sex = 'F'`, excludes blank school names, groups by school, and orders by the count descending. |
| Cross-table aggregate | `Average failures by guardian` | Joins `student_family` and `student_academics`, `GROUP BY student_family.guardian`, `AVG(student_academics.failures) AS aggregate_value`. |
| Cross-table sort | `List student names ordered by failures descending` | Adds `INNER JOIN student_academics`, `ORDER BY student_academics.failures DESC`. |
| Sensitive lookup (Admin) | `Find mobile number for roll 1` | Returns masked value + **Reveal** button (audited per call). |
| Sensitive lookup (Employee) | `Find PAN number for roll 1` | Blocked server-side with permission error. |
| Update request (Admin) | `Change guardian of roll 140 to father` | Shows SQL preview + Before/After tables + **Confirm and apply** / **Cancel**. |
| Update request (Employee) | `Change guardian of roll 140 to father` | Immediately replies that only admins can modify records. |

---

## Complete Function-to-Function Execution Flow

This section traces every major user action from the browser JavaScript function through `web_app.py`, `access_control.py`, and `student_mcp_server.py`, showing **which file → which function → next function → purpose**.

### 1. Server Startup & Initial Browser Load

```text
run_student_records.bat
  └─ starts web_app.py -> main()
       ├─ access_control.py -> initialize_users()     # Creates users.sqlite3 & bootstrap admin/employee on first run
       ├─ web_app.py -> expire_previews_forever()     # Background daemon thread clearing expired update/report previews
       └─ ThreadingHTTPServer (127.0.0.1:8080)        # Starts serving web/ static files and /api/* routes

Browser loads http://127.0.0.1:8080/
  └─ web/app.js -> init()
       ├─ web/app.js -> installIcons()                # Injects inline SVG icons from web/icons.js
       ├─ web/app.js -> wire()                        # Attaches all click, submit, input, and hashchange handlers
       ├─ web/app.js -> selectPage()                  # Activates overview/chat/architecture based on URL hash
       └─ web/app.js -> startAuthenticatedWorkspace()
            └─ api("/api/session")
                 └─ web_app.py -> StudentHandler.do_GET()
                      ├─ validate_local_request()     # Loopback + Host header check
                      └─ request_session()            # Validates HttpOnly cookie + TTL + user_is_active()
                           └─ access_control.py -> user_is_active()
            ├─ If not authenticated -> opens #login-dialog
            ├─ If must_change       -> opens #password-dialog
            └─ If authenticated     -> web/app.js -> checkConnection()
```

### 2. Sign-in, Password Change & Logout

| Flow | Exact Call Chain (`file -> function`) | Purpose |
| --- | --- | --- |
| **Sign in** | `web/app.js -> signIn()` → `api("POST /api/login")` → `web_app.py -> StudentHandler.do_POST()` → `validate_local_request(require_origin=True)` → `read_json()` → `access_control.py -> authenticate()` → `_connect()` → `_hash()` → `send_json()` (sets `student_session` cookie) → `web/app.js -> setUser()` → `checkConnection()` | Verifies salted PBKDF2 password hash, throttles brute-force logins (8 fails / 5 min), creates in-memory session, updates header/sidebar buttons, then checks MySQL status. |
| **Change password** | `web/app.js -> savePassword()` → `api("POST /api/password")` → `web_app.py -> StudentHandler.do_POST()` → `require_session()` → `access_control.py -> change_password()` → `_hash()` → rotates session token → `send_json()` → `web/app.js -> checkConnection()` | Enforces 12+ character password, clears `must_change`, invalidates old sessions for that user, issues a fresh cookie. |
| **Log out** | `web/app.js -> signOut()` (from `#logout-button` or `#sidebar-logout-button`) → `api("POST /api/logout")` → `web_app.py -> StudentHandler.do_POST()` → `request_session()` → clears `SESSIONS`, `PREVIEWS`, `REPORT_PREVIEWS`, cancels active `CHAT_REQUESTS` → `send_json()` (expires cookie) → `location.reload()` | Ends session, wipes in-memory MySQL credentials, stops any running chat request, and returns to the login screen. |

### 3. MySQL Connection & Overview Dashboard Load

```text
web/app.js -> checkConnection()
  └─ api("GET /api/status")
       └─ web_app.py -> StudentHandler.do_GET() -> request_session() -> send_json()
  ├─ If !configured -> opens #connection-dialog
  │    └─ user submits -> web/app.js -> connectDatabase()
  │         └─ api("POST /api/connect")
  │              └─ web_app.py -> StudentHandler.do_POST()
  │                   ├─ stores session["db_config"] temporarily
  │                   └─ call_mcp_tools([("student_dashboard_summary", {})], session)
  │                        ├─ server_parameters(session)          # Passes DB config + APP_ROLE via stdio env
  │                        ├─ student_mcp_server.py -> student_dashboard_summary()
  │                        │    └─ get_engine()                 # Opens SQLAlchemy MySQL connection
  │                        └─ decode_tool_result()              # Parses MCP JSON payload
  └─ If configured -> web/app.js -> loadWorkspace()
       ├─ loadingWorkspace()                                    # Shows loading states
       ├─ api("GET /api/dashboard")
       │    └─ web_app.py -> StudentHandler.do_GET()
       │         └─ call_mcp_tools([student_dashboard_summary, student_table_architecture])
       │              ├─ student_mcp_server.py -> student_dashboard_summary()
       │              └─ student_mcp_server.py -> student_table_architecture()
       ├─ web/app.js -> renderOverview(summary, admin_accounts)
       │    ├─ renderAdminInsights()                            # Admin-only console: accounts, sensitive gaps, academic risk, guardian mix
       │    └─ renderSchools()                                  # Sorted school bars with rank badges & % share
       └─ web/app.js -> renderArchitecture()                    # Table schema cards & searchable column list
```

### 4. Natural-Language Query (`Ask records`)

```text
web/app.js -> sendPrompt()
  └─ api("POST /api/chat", { prompt, history, request_id })
       └─ web_app.py -> StudentHandler.do_POST()
            ├─ validate_local_request(require_origin=True)
            ├─ require_session()
            ├─ checks must_change & db_config
            ├─ is_write_request(prompt)                         # If employee asks to update/delete -> returns admin-only message immediately
            ├─ normalize_student_prompt(prompt)                 # Fixes common typos (e.g., gnedr -> gender)
            └─ chat_with_mcp(messages, request_id, session_id, session)
                 ├─ server_parameters(session)                  # Spawns fresh student_mcp_server.py via stdio
                 ├─ lists MCP tools (hides preview_student_change from employees)
                 ├─ loop (up to 5 turns):
                 │    ├─ POST http://localhost:11434/api/chat   # Local Ollama qwen2.5:3b
                 │    ├─ If no tool_calls:
                 │    │    ├─ requested_sensitive_columns()     # Detects pan/mobile questions
                 │    │    ├─ sensitive_lookup_answer()         # Returns safe masked-value message pointing to Reveal
                 │    │    ├─ grounded_lookup_answer()          # Formats 0 / 1 / N rows straight from MySQL (zero hallucination)
                 │    │    └─ needs_database_tool()             # Nudges once / refuses to guess if model skipped DB tool
                 │    └─ For each tool_call:
                 │         ├─ normalize_tool_arguments()        # Converts list/dict -> JSON string & null -> safe defaults
                 │         ├─ employee sensitive-field block    # Prevents employees from querying mobile/PAN
                 │         └─ calls MCP tool:
                 │              └─ student_mcp_server.py -> query_student_records()
                 │                   ├─ _column_table()         # Resolves columns/filters/group_by/aggregate/order_by across ALL 3 tables
                 │                   ├─ operator alias map      # eq/equals/==/is -> =, like -> contains, etc.
                 │                   ├─ rejects null comparisons # Blocks WHERE col = NULL bugs
                 │                   ├─ _roll_value()           # Pads digits-only roll_no (140 -> ROLL140)
                 │                   ├─ builds INNER JOINs      # Auto-joins on roll_no if >1 table is used
                 │                   ├─ _literal()              # Formats readable display SQL
                 │                   ├─ get_engine()            # Runs SET TRANSACTION READ ONLY + bound params
                 │                   └─ mask_rows()             # Masks PAN/mobile according to APP_ROLE
                 └─ decode_tool_result()                        # Feeds result back to Ollama for final answer
  └─ web/app.js -> renderChat()
       └─ resultCard()
            ├─ sqlDisclosure()                                  # Expandable, copyable SQL + source tables
            ├─ responseChart()                                  # Bar chart for 2-column numeric results
            └─ renderTable() -> renderValue()                   # Sortable table + Reveal button for admins
```

*(Clicking **Stop** calls `web/app.js -> stopChat()` → `POST /api/stop` → sets `cancelled` event & closes the active Ollama socket.)*

### 5. Admin Update (`Preview → Confirm → Apply` / `Cancel`)

```text
Preview (Admin only):
  web_app.py -> chat_with_mcp()
    ├─ normalize_tool_arguments("preview_student_change", args) # Coerces dict changes_json -> JSON string
    ├─ student_mcp_server.py -> preview_student_change()
    │    ├─ require_admin()                                     # Hard server-side admin check
    │    ├─ validate_change()                                   # Allowlists table, columns (not roll_no), values
    │    ├─ runs UPDATE inside transaction & reads before/after
    │    ├─ row_snapshot_hash(before)                           # SHA-256 fingerprint of before rows
    │    ├─ mask_rows(before/after)                             # Masks sensitive values in preview
    │    └─ transaction.rollback()                              # Never commits during preview
    └─ web_app.py -> store_preview(detail, session_id)          # Saves one-time preview token (10-min TTL)
  └─ web/app.js -> renderChat() -> resultCard() -> previewCard()

Confirm:
  web/app.js -> confirmUpdate()
    └─ api("POST /api/confirm", { preview_id })
         └─ web_app.py -> StudentHandler.do_POST()
              ├─ require_session() + role == "admin" check
              ├─ take_preview(preview_id, session_id)           # Pops one-time token & checks expiry/owner
              └─ call_mcp_tools([("execute_student_change", ...)], session)
                   └─ student_mcp_server.py -> execute_student_change()
                        ├─ require_admin()
                        ├─ validate_change()
                        ├─ re-reads row & compares row_snapshot_hash()
                        └─ commits UPDATE only if snapshot matches
    └─ web/app.js -> loadWorkspace()                            # Refreshes dashboard counts after update

Cancel:
  web/app.js -> cancelUpdate()
    └─ api("POST /api/cancel", { preview_id }) -> removes token from PREVIEWS
```

### 6. Reveal Sensitive Field (Admin Only)

```text
web/app.js -> renderValue() -> "Reveal" click -> revealValue()
  └─ api("POST /api/reveal", { roll_no, column })
       └─ web_app.py -> StudentHandler.do_POST()
            ├─ require_session() + role == "admin" check
            └─ call_mcp_tools([("reveal_student_field", ...)], session)
                 └─ student_mcp_server.py -> reveal_student_field()
                      ├─ require_admin()
                      └─ returns single unmasked mobile_number or pan_number value
```

### 7. Browse Table / School Rows & Masked CSV Export

```text
School bar / Table card / Architecture card click
  └─ web/app.js -> openRows() -> loadRows()
       └─ api("GET /api/students" or "GET /api/table-rows")
            └─ web_app.py -> StudentHandler.do_GET()
                 └─ call_mcp_tools([("browse_student_rows", ...)], session)
                      └─ student_mcp_server.py -> browse_student_rows()
                           └─ paginated SQL query + mask_rows()
       └─ web/app.js -> renderTable()                           # Sortable rows in #data-dialog

Export button click
  └─ web/app.js -> downloadCsv()                                # Generates formula-safe CSV Blob locally
```

### 8. Report Preview & Download

```text
Preview:
  web/app.js -> previewReport()
    └─ api("POST /api/report/preview", { instruction, include_sensitive })
         └─ web_app.py -> StudentHandler.do_POST()
              └─ build_report_preview()
                   ├─ create_report_plan()                      # Asks Ollama qwen2.5:3b for constrained JSON plan
                   ├─ _report_columns()                         # Validates tables/columns & strips sensitive fields for employees
                   ├─ _run_structured_query()                   # Calls query_student_records via call_mcp_tools() (max 5,000 students)
                   ├─ If admin opted in to unmasked fields:
                   │    └─ call_mcp_tools([("fetch_sensitive_report_fields", ...)])
                   │         └─ student_mcp_server.py -> fetch_sensitive_report_fields()
                   └─ stores one-time report token in REPORT_PREVIEWS (10-min TTL)
    └─ web/app.js -> renderReportPreview()                      # Header badge, stat tiles, filter chips, table/field cards, privacy note

Download:
  web/app.js -> downloadReport()
    └─ fetch("POST /api/report/download", { report_id })
         └─ web_app.py -> StudentHandler.do_POST()
              ├─ pops one-time token from REPORT_PREVIEWS
              ├─ render_report_file()                           # Builds the selected PDF, Word, or Excel file locally
              └─ send_download()                                # Streams the matching file type and filename
```

### 9. User Management (Admin Only)

| Action | Exact Call Chain (`file -> function`) | Purpose |
| --- | --- | --- |
| **List users** | `web/app.js -> loadUsers()` → `api("GET /api/users")` → `web_app.py -> StudentHandler.do_GET()` → `access_control.py -> list_users()` | Displays all local accounts with active/deactivated and password-change status. |
| **Create employee** | `web/app.js -> createEmployee()` → `api("POST /api/users", { action: "create" })` → `web_app.py -> StudentHandler.do_POST()` → `access_control.py -> create_employee()` → `_hash()` | Creates a new `employee` account with `must_change = 1`. |
| **Toggle active** | `web/app.js -> loadUsers()` button handler → `api("POST /api/users", { action: "set_active" })` → `web_app.py -> StudentHandler.do_POST()` → `access_control.py -> set_active()` | Deactivates/reactivates an employee account (blocks self-deactivation). |

---

## Admin Update Workflow (Preview → Confirm)

1. An **admin** asks for a change (e.g., `change guardian of roll 140 to father`).
2. `preview_student_change` runs `validate_change()` (which auto-routes columns like `guardian` to their owning table `student_family`, pads roll numbers like `140` → `ROLL140`, accepts JSON strings or dicts, and blocks `roll_no` edits or mixed multi-table edits), executes the `UPDATE` inside a transaction, captures the **before** and **after** rows, computes a SHA-256 `snapshot_hash` of the before rows, and **rolls back** the transaction.
3. `web_app.py` stores the preview in memory with a random one-time token (expires in **10 minutes**).
4. The UI renders the exact SQL, matched/changed row counts, Before/After tables, and **Confirm and apply** / **Cancel** buttons.
5. On confirm, `POST /api/confirm` pops the one-time token and calls `execute_student_change`, which re-reads the row, verifies `snapshot_hash` still matches (preventing lost updates), commits the change, and refreshes the dashboard.

---

## Report Builder (PDF, Word, Excel)

1. Open **Ask records → Create report**.
2. Describe what you want (e.g., `complete report for roll no 100, including family and academic details` or `all students in Sainik School`).
3. Click **Preview report scope**:
   - `qwen2.5:3b` produces a constrained JSON plan (`title`, `scope_table`, `filters`, `tables`, `columns`).
   - `web_app.py` validates every table, column, operator, and row count (up to **5,000 students** and **10,000 rows per table**).
   - Filter columns are resolved across **all three tables** (`students`, `student_family`, `student_academics`) and joined automatically via `query_student_records()`. Safe field aliases (`pan` → `pan_number`, `mobile`/`phone` → `mobile_number`, `gender` → `sex`) and roll-number padding (`roll13`/`13` → `ROLL013`) are applied automatically. Employees cannot filter reports by `mobile_number` or `pan_number`.
   - Keywords like `complete report`, `all details`, or `everything` automatically include all three tables and all allowed columns.
   - Admins may optionally check **Include unmasked PAN/mobile in this admin report** (triggers a confirmation dialog).
4. Review the structured preview card (header badge, stat tiles, filter chips, per-table field chips, privacy note).
5. Select **PDF document**, **Word document**, or **Excel workbook**, then click **Download report**. The local renderer creates the chosen file (one-time report token, expires in **10 minutes**). Excel cells that begin with formula-triggering characters are neutralized before export.

---

## Accounts, Roles & Permissions Matrix

On first run, `access_control.py` creates two bootstrap accounts in `%LOCALAPPDATA%\StudentRecords\users.sqlite3`:

| Role | Username | Temporary password |
| --- | --- | --- |
| Admin | `admin` | `admin123` |
| Employee | `employee` | `emp123` |

Both accounts must set a new password (at least **12 characters**) on first sign-in.

| Capability | Admin | Employee |
| --- | :---: | :---: |
| View Overview dashboard & school lists | Yes | Yes |
| Browse Table architecture & rows (masked) | Yes | Yes |
| Ask read-only questions (single & multi-table) | Yes | Yes |
| Export masked CSV | Yes | Yes |
| Generate masked PDF, Word, and Excel reports | Yes | Yes |
| Access/reveal `mobile_number` and `pan_number` | Yes (masked + Reveal) | No |
| Include unmasked PAN/mobile in downloaded reports | Yes (explicit opt-in) | No |
| Preview & confirm database updates | Yes | No (blocked) |
| Create / deactivate / reactivate employee accounts | Yes | No |

---

## MCP Tools Reference

`student_mcp_server.py` exposes **8 MCP tools**:

| Tool | Exposed to Chat Model? | Role | Purpose |
| --- | :---: | --- | --- |
| `query_student_records` | Yes | Admin & Employee | Validated, parameterized, read-only query with automatic cross-table joins. |
| `preview_student_change` | Yes (Admin only) | Admin | Transactional update preview (rolled back) with before/after snapshot hash. |
| `execute_student_change` | No (app-only) | Admin | Commits a confirmed preview after verifying `snapshot_hash`. |
| `student_dashboard_summary` | No (app-only) | Admin & Employee | Live totals, gender counts, school counts, data quality & link counts. |
| `student_table_architecture` | No (app-only) | Admin & Employee | Live MySQL columns, types, collations, and row counts. |
| `browse_student_rows` | No (app-only) | Admin & Employee | Paginated, searchable table rows (masked). |
| `reveal_student_field` | No (app-only) | Admin | Reveals one requested sensitive field (`mobile_number` or `pan_number`). |
| `fetch_sensitive_report_fields` | No (app-only) | Admin | Supplies unmasked sensitive fields for explicitly confirmed admin report downloads. |

---

## HTTP API Routes Reference

| Group | Method & Route | Auth | Purpose |
| --- | --- | --- | --- |
| Public | `GET /api/health` | None | Health check & configured Ollama model name. |
| Public | `GET /api/session` | None | Returns current authentication status, role, and `database_configured`. |
| Auth | `POST /api/login` | None | Authenticates user, sets `HttpOnly` `SameSite=Strict` session cookie (throttled after 8 failed attempts / 5 min). |
| Auth | `POST /api/logout` | Optional | Destroys session, cancels active chat requests/previews, clears cookie. |
| Auth | `POST /api/password` | Session | Changes password (rotates session token). |
| Admin | `GET /api/users` | Admin | Lists local user accounts. |
| Admin | `POST /api/users` | Admin | Creates an employee account or toggles `active` status. |
| DB | `GET /api/status` | Session | Current MySQL connection config metadata (never returns password). |
| DB | `POST /api/connect` | Session | Tests and stores MySQL credentials in that user's session memory. |
| Data | `GET /api/dashboard` | Session | Dashboard summary + table architecture. |
| Data | `GET /api/students` | Session | Paginated/searchable students filtered by school. |
| Data | `GET /api/table-rows` | Session | Paginated/searchable rows from any approved table. |
| Chat | `POST /api/chat` | Session | Runs natural-language query or admin update preview. |
| Chat | `POST /api/stop` | Session | Cancels an in-flight Ollama chat request. |
| Chat | `POST /api/confirm` | Admin | Applies a previewed update after snapshot check. |
| Chat | `POST /api/cancel` | Session | Discards a pending update preview. |
| Chat | `POST /api/reveal` | Admin | Reveals one sensitive field value. |
| Reports | `POST /api/report/preview` | Session | Plans and previews a report scope before choosing a download format. |
| Reports | `POST /api/report/download` | Session | Generates PDF, Word, or Excel in the requested format and consumes the one-time report token. |

---

## Setup & Installation

1. **Install Python dependencies** (from PowerShell inside `e:\mysql_mcp`):
   ```powershell
   .\.venv\Scripts\python.exe -m pip install -r requirements.txt
   ```
2. **Install Ollama and pull the model**:
   ```powershell
   ollama serve
   ollama pull qwen2.5:3b
   ```
3. **Ensure MySQL has the `student_db` database** with `students`, `student_family`, and `student_academics` (you can load the included CSVs using `import_students.py`).

---

## Running & Restarting

### Quick launch (recommended)
Double-click [`run_student_records.bat`](run_student_records.bat). It checks `.venv`, starts Ollama if needed, verifies `qwen2.5:3b`, confirms port `8080` is free, starts `web_app.py`, and opens `http://127.0.0.1:8080/`.

### Manual launch
```powershell
.\.venv\Scripts\python.exe .\web_app.py
```

### Restarting after backend changes
1. Focus the **"Student Records app"** terminal window and press **`Ctrl + C`** (or close it).
2. Run [`run_student_records.bat`](run_student_records.bat) again (or `.\.venv\Scripts\python.exe web_app.py`).
3. Refresh `http://127.0.0.1:8080` in your browser, sign in, and reconnect to MySQL.

> **Note:** Changes to `web/` static files apply on a normal browser refresh (`Cache-Control: no-store`). Changes to `student_mcp_server.py` apply on the next query automatically. Changes to `web_app.py` require a server restart.

---

## Security Boundaries

- Binds strictly to loopback (`127.0.0.1`).
- Validates `Host` and same-origin `Origin` headers on all `POST` requests.
- Enforces `application/json` content type and request size limits on writes.
- Uses `HttpOnly`, `SameSite=Strict` cookies with an 8-hour TTL.
- Throttles repeated failed logins (8 attempts per 5 minutes per IP + username).
- Sends strict CSP (`default-src 'self'; script-src 'self'`), `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, and `Cache-Control: no-store`.
- Stores passwords with salted PBKDF2-HMAC-SHA256 (310,000 iterations); MySQL passwords live only in server session memory and are wiped on logout or shutdown.
- Hides default bootstrap credentials from the login UI.
- Enforces server-side role gating on dashboards (`admin_insights` / `admin_accounts` / missing PAN & mobile counts omitted for employees), queries, reports, reveals, and updates.
- Prevents LLM hallucination via `needs_database_tool()` nudging/refusal and deterministic `grounded_lookup_answer()` formatting straight from MySQL rows.
- Treats all user prompts, chat history, tool outputs, and database values as untrusted data; blocks raw SQL, destructive commands, and prompt-injection attempts before model processing.

---

## Troubleshooting

| Symptom | Cause / Fix |
| --- | --- |
| Port `8080` is already in use | Close the existing **"Student Records app"** terminal window (or press `Ctrl + C` in it) and run `run_student_records.bat` again. |
| Dashboard stuck in loading state | Refresh the browser (`Ctrl + Shift + R`), ensure you are signed in, and verify MySQL credentials in **Connect to MySQL**. |
| `Cannot reach Ollama at http://localhost:11434` | Start Ollama (`ollama serve`) and make sure `qwen2.5:3b` is installed (`ollama pull qwen2.5:3b`). |
| Employee tries to update a record | Expected behavior: employees have read-only access and immediately see an admin-only notice after restarting `web_app.py`. |
| Forgot MySQL connection after restart | MySQL credentials are intentionally stored in memory only; reconnect once after each restart. |
