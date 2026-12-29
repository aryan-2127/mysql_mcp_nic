# Student records workspace

This local app serves a custom HTML, CSS, and JavaScript interface from
`web/`, with a small Python HTTP API in `web_app.py`. It includes a dashboard,
a records chat, and a live table architecture view. The chat uses the local
Ollama model `qwen2.5:3b` and the MCP server in `student_mcp_server.py`.

The MCP server exposes seven tools: `query_student_database` (read-only
lookups), `preview_student_change`, `execute_student_change` (only after user
confirmation), `student_dashboard_summary`, `student_table_architecture`,
`browse_student_rows`, and `reveal_student_field`. The chat model can request
lookups and change previews. The web app handles dashboard/table browsing and
calls the execute tool only after confirmation. Sensitive fields are masked in
query and browse results; the reveal tool returns a single requested field
after a deliberate UI action.

The local HTTP API serves `/api/status`, `/api/health`, `/api/dashboard`,
`/api/students`, `/api/table-rows`, `/api/connect`, `/api/chat`, `/api/confirm`,
`/api/cancel`, `/api/reveal`, and `/api/stop`.

## Setup

Install the Python packages once, from this folder:

```powershell
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
```

Ollama must be running and have `qwen2.5:3b` installed. If needed, start
Ollama in another PowerShell window with `ollama serve`, then run
`ollama pull qwen2.5:3b`.

## Start the web app

```powershell
.\.venv\Scripts\python.exe .\web_app.py
```

Open `http://127.0.0.1:8080`. Enter your MySQL host, port, username, database,
and password in the connection form. The password is held in server memory for
the current run and is not saved to a file. Press Ctrl+C in PowerShell to stop
the app and clear the in-memory connection details.
