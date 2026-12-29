# Student records workspace

This local app serves a custom HTML, CSS, and JavaScript interface from
`web/`, with a small Python HTTP API in `web_app.py`. It includes a dashboard,
a records chat, and a live table architecture view. The chat uses the local
Ollama model `qwen2.5:3b` and the MCP server in `student_mcp_server.py`.

The MCP server has five tools: `query_student_database` for read-only lookups,
`preview_student_change` and `execute_student_change` for updates after user
confirmation, and `student_dashboard_summary` plus
`student_table_architecture` for the dashboard and schema view. The model can
request lookups and change previews; the web app calls the execute tool only
after the user confirms. Updates can set literal values on one existing row
identified by `roll_no`.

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
