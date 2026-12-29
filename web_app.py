"""Local HTTP API and static-file server for the student records web UI."""

import asyncio
import json
import os
import secrets
import sys
import threading
import time
import urllib.error
import urllib.request
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client

BASE_DIR = Path(__file__).resolve().parent
WEB_DIR = BASE_DIR / "web"
OLLAMA_URL = os.getenv("OLLAMA_URL", "http://localhost:11434")
OLLAMA_MODEL = "qwen2.5:3b"
DB_CONFIG = {}
DB_CONFIG_LOCK = threading.Lock()
PREVIEWS: dict[str, dict] = {}
PREVIEWS_LOCK = threading.Lock()
CHAT_REQUESTS: dict[str, dict] = {}
CHAT_REQUESTS_LOCK = threading.Lock()
if os.getenv("MYSQL_PASSWORD"):
    DB_CONFIG = {
        "MYSQL_HOST": os.getenv("MYSQL_HOST", "localhost"),
        "MYSQL_PORT": os.getenv("MYSQL_PORT", "3306"),
        "MYSQL_USER": os.getenv("MYSQL_USER", "root"),
        "MYSQL_PASSWORD": os.environ["MYSQL_PASSWORD"],
        "MYSQL_DATABASE": os.getenv("MYSQL_DATABASE", "student_db"),
    }
SYSTEM_PROMPT = (
    "You answer questions about student records in MySQL. The exact available table names are "
    "students, student_family, and student_academics. Never invent or use a singular table "
    "named student. The mobile_number column is in students. For lookups, use "
    "query_student_database with a SELECT query. For requests to change an existing "
    "record, use preview_student_change with one UPDATE against a known table and one "
    "roll_no. Never say a change was applied. Say it is awaiting confirmation; the web app "
    "will show the query and preview and wait for the user to confirm. Identify the source table in your answer. "
    "If no matching record exists, say so."
)


class ChatStopped(Exception):
    pass


def store_preview(detail: dict) -> str:
    token = secrets.token_urlsafe(32)
    with PREVIEWS_LOCK:
        now = time.time()
        for old_token, preview in list(PREVIEWS.items()):
            if now - preview["created_at"] > 600:
                PREVIEWS.pop(old_token, None)
        PREVIEWS[token] = {
            "sql": detail["sql"],
            "snapshot_hash": detail["snapshot_hash"],
            "created_at": now,
        }
    return token


def take_preview(token: str) -> dict:
    with PREVIEWS_LOCK:
        preview = PREVIEWS.pop(token, None)
    if not preview or time.time() - preview["created_at"] > 600:
        raise ValueError("This preview expired or was already used. Run the preview again.")
    return preview


def server_parameters() -> StdioServerParameters:
    with DB_CONFIG_LOCK:
        server_env = os.environ.copy()
        server_env.update(DB_CONFIG)
    return StdioServerParameters(
        command=sys.executable,
        args=[str(BASE_DIR / "student_mcp_server.py")],
        env=server_env,
    )


def decode_tool_result(result) -> dict:
    content = "\n".join(
        block.text for block in result.content if getattr(block, "text", None)
    )
    try:
        details = json.loads(content)
    except json.JSONDecodeError:
        details = {"error": content or "The MCP tool returned no result."}
    if result.isError:
        details.setdefault("error", content)
    return details


async def call_mcp_tools(calls: list[tuple[str, dict]]) -> list[dict]:
    results = []
    async with stdio_client(server_parameters()) as (read_stream, write_stream):
        async with ClientSession(read_stream, write_stream) as session:
            await session.initialize()
            for name, arguments in calls:
                results.append(decode_tool_result(await session.call_tool(name, arguments=arguments)))
    return results


async def chat_with_mcp(messages: list[dict], request_id: str) -> tuple[str, list[dict]]:
    calls_made: list[dict] = []
    request_state = {"cancelled": threading.Event(), "response": None}
    with CHAT_REQUESTS_LOCK:
        CHAT_REQUESTS[request_id] = request_state
    async with stdio_client(server_parameters()) as (read_stream, write_stream):
        async with ClientSession(read_stream, write_stream) as session:
            await session.initialize()
            tools_result = await session.list_tools()
            ollama_tools = [
                {"type": "function", "function": {
                    "name": tool.name,
                    "description": tool.description or "",
                    "parameters": tool.inputSchema,
                }}
                for tool in tools_result.tools
                if tool.name in {"query_student_database", "preview_student_change"}
            ]
            for _ in range(5):
                if request_state["cancelled"].is_set():
                    raise ChatStopped()
                payload = json.dumps({
                    "model": OLLAMA_MODEL,
                    "messages": messages,
                    "tools": ollama_tools,
                    "stream": False,
                }).encode("utf-8")
                request = urllib.request.Request(
                    f"{OLLAMA_URL}/api/chat", data=payload,
                    headers={"Content-Type": "application/json"},
                )
                try:
                    response = urllib.request.urlopen(request, timeout=180)
                    with CHAT_REQUESTS_LOCK:
                        request_state["response"] = response
                    with response:
                        model_reply = json.loads(response.read().decode("utf-8")).get("message", {})
                except (urllib.error.URLError, TimeoutError) as exc:
                    if request_state["cancelled"].is_set():
                        raise ChatStopped() from exc
                    raise RuntimeError(
                        f"Cannot reach Ollama at {OLLAMA_URL}. Start Ollama and try again."
                    ) from exc
                finally:
                    with CHAT_REQUESTS_LOCK:
                        request_state["response"] = None
                if request_state["cancelled"].is_set():
                    raise ChatStopped()
                messages.append(model_reply)
                tool_calls = model_reply.get("tool_calls", [])
                if not tool_calls:
                    return model_reply.get("content", "(No text response.)"), calls_made
                for tool_call in tool_calls:
                    function = tool_call.get("function", {})
                    name = function.get("name", "")
                    if name not in {"query_student_database", "preview_student_change"}:
                        raise ValueError("The model requested an unavailable tool.")
                    arguments = function.get("arguments", {})
                    if isinstance(arguments, str):
                        arguments = json.loads(arguments)
                    result = decode_tool_result(await session.call_tool(name, arguments=arguments))
                    result.setdefault("prompt", messages[-2].get("content", ""))
                    calls_made.append(result)
                    messages.append({"role": "tool", "content": json.dumps(result, default=str)})
                    if result.get("error"):
                        return f"I couldn’t run that database request: {result['error']}", calls_made
            return "I reached the tool call limit. Please narrow the question and try again.", calls_made
    


class StudentHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(WEB_DIR), **kwargs)

    def send_json(self, status: int, payload: dict) -> None:
        raw = json.dumps(payload, ensure_ascii=False, default=str).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(raw)

    def read_json(self) -> dict:
        length = int(self.headers.get("Content-Length", "0"))
        if length > 1_000_000:
            raise ValueError("Request is too large.")
        if not length:
            return {}
        return json.loads(self.rfile.read(length).decode("utf-8"))

    def do_GET(self) -> None:
        route = urlparse(self.path).path
        if route == "/api/dashboard":
            try:
                summary, architecture = asyncio.run(call_mcp_tools([
                    ("student_dashboard_summary", {}),
                    ("student_table_architecture", {}),
                ]))
                if summary.get("error"):
                    raise RuntimeError(summary["error"])
                if architecture.get("error"):
                    raise RuntimeError(architecture["error"])
                self.send_json(200, {"summary": summary, "architecture": architecture})
            except Exception as exc:
                self.send_json(503, {"error": str(exc)})
            return
        if route in {"/api/students", "/api/table-rows"}:
            try:
                query = parse_qs(urlparse(self.path).query)
                table = query.get("table", ["students"])[0]
                result = asyncio.run(call_mcp_tools([("browse_student_rows", {
                    "table": table,
                    "school": query.get("school", [""])[0],
                    "search": query.get("search", [""])[0],
                    "page": int(query.get("page", ["1"])[0]),
                    "page_size": min(100, int(query.get("page_size", ["25"])[0])),
                })]))[0]
                self.send_json(400 if result.get("error") else 200, result)
            except Exception as exc:
                self.send_json(400, {"error": str(exc)})
            return
        if route == "/api/health":
            self.send_json(200, {"status": "ok", "model": OLLAMA_MODEL})
            return
        if route == "/api/status":
            with DB_CONFIG_LOCK:
                configured = bool(DB_CONFIG.get("MYSQL_PASSWORD"))
                status = {
                    "configured": configured,
                    "host": DB_CONFIG.get("MYSQL_HOST", "localhost"),
                    "port": DB_CONFIG.get("MYSQL_PORT", "3306"),
                    "user": DB_CONFIG.get("MYSQL_USER", "root"),
                    "database": DB_CONFIG.get("MYSQL_DATABASE", "student_db"),
                    "model": OLLAMA_MODEL,
                }
            self.send_json(200, status)
            return
        if route.startswith("/api/"):
            self.send_json(404, {"error": "API route not found."})
            return
        if route == "/":
            self.path = "/index.html"
        super().do_GET()

    def do_POST(self) -> None:
        route = urlparse(self.path).path
        try:
            payload = self.read_json()
            if route == "/api/connect":
                password = str(payload.get("password", ""))
                if not password:
                    self.send_json(400, {"error": "Enter your MySQL password."})
                    return
                config = {
                    "MYSQL_HOST": str(payload.get("host", "localhost")).strip() or "localhost",
                    "MYSQL_PORT": str(payload.get("port", "3306")).strip() or "3306",
                    "MYSQL_USER": str(payload.get("user", "root")).strip() or "root",
                    "MYSQL_PASSWORD": password,
                    "MYSQL_DATABASE": str(payload.get("database", "student_db")).strip() or "student_db",
                }
                try:
                    int(config["MYSQL_PORT"])
                except ValueError:
                    self.send_json(400, {"error": "MySQL port must be a number."})
                    return
                with DB_CONFIG_LOCK:
                    previous_config = DB_CONFIG.copy()
                    DB_CONFIG.clear()
                    DB_CONFIG.update(config)
                try:
                    result = asyncio.run(call_mcp_tools([("student_dashboard_summary", {})]))[0]
                    if result.get("error"):
                        raise RuntimeError(result["error"])
                except Exception as exc:
                    with DB_CONFIG_LOCK:
                        DB_CONFIG.clear()
                        DB_CONFIG.update(previous_config)
                    self.send_json(401, {"error": f"Could not connect to MySQL: {exc}"})
                    return
                self.send_json(200, {"connected": True, "host": config["MYSQL_HOST"], "database": config["MYSQL_DATABASE"]})
                return
            if route == "/api/chat":
                prompt = str(payload.get("prompt", "")).strip()
                if not prompt:
                    self.send_json(400, {"error": "Enter a question or requested change."})
                    return
                history = payload.get("history", [])
                messages = [{"role": "system", "content": SYSTEM_PROMPT}]
                for message in history[-30:]:
                    role = message.get("role")
                    content = message.get("content")
                    if role in {"user", "assistant"} and isinstance(content, str):
                        messages.append({"role": role, "content": content})
                messages.append({"role": "user", "content": prompt})
                request_id = str(payload.get("request_id", "")).strip()
                if not request_id or len(request_id) > 100:
                    self.send_json(400, {"error": "A valid chat request id is required."})
                    return
                try:
                    answer, details = asyncio.run(chat_with_mcp(messages, request_id))
                    for detail in details:
                        if detail.get("action") == "preview" and detail.get("sql"):
                            detail["preview_id"] = store_preview(detail)
                    self.send_json(200, {"answer": answer, "details": details})
                except ChatStopped:
                    self.send_json(409, {"stopped": True, "answer": "Request stopped."})
                finally:
                    with CHAT_REQUESTS_LOCK:
                        CHAT_REQUESTS.pop(request_id, None)
                return
            if route == "/api/confirm":
                preview_id = str(payload.get("preview_id", "")).strip()
                if not preview_id:
                    self.send_json(400, {"error": "No preview id was supplied."})
                    return
                try:
                    preview = take_preview(preview_id)
                except ValueError as exc:
                    self.send_json(409, {"error": str(exc)})
                    return
                result = asyncio.run(call_mcp_tools([("execute_student_change", {
                    "sql": preview["sql"],
                    "expected_hash": preview["snapshot_hash"],
                })]))[0]
                self.send_json(409 if result.get("error") else 200, result)
                return
            if route == "/api/cancel":
                preview_id = str(payload.get("preview_id", "")).strip()
                with PREVIEWS_LOCK:
                    existed = PREVIEWS.pop(preview_id, None) is not None
                self.send_json(200, {"cancelled": existed})
                return
            if route == "/api/reveal":
                result = asyncio.run(call_mcp_tools([("reveal_student_field", {
                    "roll_no": str(payload.get("roll_no", "")),
                    "column": str(payload.get("column", "")),
                })]))[0]
                self.send_json(400 if result.get("error") else 200, result)
                return
            if route == "/api/stop":
                request_id = str(payload.get("request_id", ""))
                with CHAT_REQUESTS_LOCK:
                    request_state = CHAT_REQUESTS.get(request_id)
                    if request_state:
                        request_state["cancelled"].set()
                        response = request_state.get("response")
                    else:
                        response = None
                if response:
                    try:
                        response.close()
                    except OSError:
                        pass
                self.send_json(200, {"stopping": bool(request_state)})
                return
            self.send_json(404, {"error": "API route not found."})
        except Exception as exc:
            self.send_json(500, {"error": str(exc)})

    def log_message(self, format: str, *args) -> None:
        print(f"[{self.log_date_time_string()}] {format % args}")


def main() -> None:
    host = "127.0.0.1"
    port = int(os.getenv("WEB_PORT", "8080"))
    server = ThreadingHTTPServer((host, port), StudentHandler)
    print(f"Student records app running at http://{host}:{port}")
    print("Press Ctrl+C to stop.")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopping student records app.")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
