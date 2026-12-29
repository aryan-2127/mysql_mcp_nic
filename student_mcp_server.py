"""Read-only MCP tools for the student MySQL database."""

import json
import os
import re
import hashlib

from mcp.server.fastmcp import FastMCP
from sqlalchemy import create_engine, text
from sqlalchemy.engine import URL
from sqlalchemy import inspect

mcp = FastMCP("student-mysql")
TABLES = {"students", "student_family", "student_academics"}
TABLE_COLUMNS = {
    "students": {"roll_no", "name", "sex", "age", "school", "address", "mobile_number", "pan_number"},
    "student_family": {"roll_no", "famsize", "guardian", "Medu", "Fedu", "Mjob", "Fjob"},
    "student_academics": {"roll_no", "traveltime", "studytime", "failures"},
}
SENSITIVE_COLUMNS = {"mobile_number", "mobile", "phone", "phone_number", "pan_number", "pan"}
FORBIDDEN = re.compile(
    r"\b(insert|update|delete|replace|drop|alter|create|truncate|grant|revoke|"
    r"outfile|dumpfile|load_file|call|execute|set|use|into|sleep|benchmark)\b",
    re.IGNORECASE,
)


def get_engine():
    password = os.getenv("MYSQL_PASSWORD")
    if not password:
        raise RuntimeError("Set MYSQL_PASSWORD before starting the chatbot.")
    url = URL.create(
        "mysql+pymysql",
        username=os.getenv("MYSQL_USER", "root"),
        password=password,
        host=os.getenv("MYSQL_HOST", "localhost"),
        port=int(os.getenv("MYSQL_PORT", "3306")),
        database=os.getenv("MYSQL_DATABASE", "student_db"),
    )
    return create_engine(url, pool_pre_ping=True)


def mask_rows(rows: list[dict]) -> list[dict]:
    masked_rows = []
    for row in rows:
        masked = dict(row)
        for column, value in masked.items():
            normalized = column.lower()
            if value is None or normalized not in SENSITIVE_COLUMNS:
                continue
            rendered = str(value).strip()
            keep = 4
            masked[column] = ("•" * max(4, len(rendered) - keep)) + rendered[-keep:] if rendered else ""
        masked_rows.append(masked)
    return masked_rows


def row_snapshot_hash(rows: list[dict]) -> str:
    normalized = sorted(
        json.dumps({key: None if value is None else str(value) for key, value in row.items()}, sort_keys=True)
        for row in rows
    )
    return hashlib.sha256("\n".join(normalized).encode("utf-8")).hexdigest()


@mcp.tool()
def query_student_database(sql: str) -> dict:
    """Run one read-only SELECT. Available tables are students, student_family, and student_academics; students.mobile_number stores mobile numbers."""
    query = sql.strip()
    if query.endswith(";"):
        query = query[:-1].rstrip()
    if not re.match(r"^select\b", query, re.IGNORECASE):
        raise ValueError("Only SELECT queries are allowed.")
    if ";" in query or "--" in query or "/*" in query or "*/" in query or "#" in query or "@" in query:
        raise ValueError("Comments and multiple SQL statements are not allowed.")
    if re.search(r"\bfor\s+update\b|\block\s+in\s+share\s+mode\b", query, re.IGNORECASE):
        raise ValueError("Locking reads are not allowed.")
    if FORBIDDEN.search(query):
        raise ValueError("The query contains a blocked SQL operation.")

    # Treat the common singular form as a friendly alias for the real table name.
    query = re.sub(
        r"(\b(?:from|join)\s+`?)student(`?(?=\s|$))",
        r"\1students\2",
        query,
        flags=re.IGNORECASE,
    )
    # Keep sensitive values addressable by their real output column names so
    # mask_rows can always redact them before they reach Ollama or the UI.
    projection = re.split(r"\bfrom\b", query, maxsplit=1, flags=re.IGNORECASE)[0]
    projection = re.sub(r"^\s*select\s+(?:distinct\s+)?", "", projection, flags=re.IGNORECASE)
    if re.search(r"\b(?:mobile_number|mobile|phone_number|phone|pan_number|pan)\b", projection, re.IGNORECASE):
        items = projection.split(",")
        for item in items:
            if re.search(r"\b(?:mobile_number|mobile|phone_number|phone|pan_number|pan)\b", item, re.IGNORECASE):
                if not re.fullmatch(r"\s*(?:[A-Za-z_][A-Za-z0-9_]*\s*\.\s*)?`?(?:mobile_number|mobile|phone_number|phone|pan_number|pan)`?\s*", item, re.IGNORECASE):
                    raise ValueError("Select sensitive fields directly by their column name so they can be masked.")
    found = re.findall(r"\b(?:from|join)\s+`?([a-zA-Z_][a-zA-Z0-9_]*)`?", query, re.IGNORECASE)
    source_tables = sorted({name.lower() for name in found})
    if not source_tables or not set(source_tables).issubset(TABLES):
        raise ValueError("Use only students, student_family, or student_academics tables.")
    if not re.search(r"\blimit\b", query, re.IGNORECASE):
        query += " LIMIT 100"

    engine = get_engine()
    try:
        with engine.connect() as connection:
            with connection.begin():
                connection.execute(text("SET TRANSACTION READ ONLY"))
                rows = connection.execute(text(query)).mappings().all()
        return {"sql": query, "source_tables": source_tables, "rows": mask_rows([dict(row) for row in rows])}
    finally:
        engine.dispose()


def validate_student_update(sql: str) -> tuple[str, str]:
    """Allow one literal-only UPDATE for one known roll number, without changing roll_no."""
    query = sql.strip()
    if query.endswith(";"):
        query = query[:-1].rstrip()
    query = re.sub(
        r"^(UPDATE\s+)`?student`?(?=\s+SET)",
        r"\1students",
        query,
        flags=re.IGNORECASE,
    )
    if ";" in query or "--" in query or "/*" in query or "*/" in query or "#" in query or "@" in query:
        raise ValueError("Comments and multiple SQL statements are not allowed.")
    match = re.fullmatch(
        r"UPDATE\s+`?([A-Za-z_][A-Za-z0-9_]*)`?\s+SET\s+(.+?)\s+WHERE\s+`?roll_no`?\s*=\s*('(?:''|[^'])*'|\"(?:\"\"|[^\"])*\")\s*",
        query,
        re.IGNORECASE | re.DOTALL,
    )
    if not match:
        raise ValueError("Use UPDATE table SET column = literal WHERE roll_no = 'ROLL001'.")
    table = match.group(1).lower()
    if table not in TABLES:
        raise ValueError("Use only students, student_family, or student_academics tables.")
    assignments = match.group(2)
    assignment_pattern = re.compile(
        r"\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(?:'(?:(?:'')|[^'])*'|\"(?:(?:\"\")|[^\"])*\"|-?\d+(?:\.\d+)?|NULL|TRUE|FALSE)\s*(?:,|$)",
        re.IGNORECASE,
    )
    columns: list[str] = []
    position = 0
    while position < len(assignments):
        found = assignment_pattern.match(assignments, position)
        if not found:
            raise ValueError("Set columns to plain text, numeric, or NULL values only.")
        column = found.group(1)
        actual_column = next((name for name in TABLE_COLUMNS[table] if name.lower() == column.lower()), None)
        if actual_column is None or actual_column.lower() == "roll_no":
            raise ValueError(f"Column {column} cannot be updated in {table}.")
        columns.append(actual_column)
        position = found.end()
    if not columns:
        raise ValueError("Provide at least one column to update.")
    if len({column.lower() for column in columns}) != len(columns):
        raise ValueError("Do not update a column more than once.")
    roll = match.group(3)
    roll_no = roll[1:-1].replace(roll[0] * 2, roll[0])
    return query, roll_no


@mcp.tool()
def preview_student_change(sql: str) -> dict:
    """Preview one student UPDATE without keeping it. Only a later user-confirmed action applies the change."""
    query, roll_no = validate_student_update(sql)
    table_match = re.match(r"UPDATE\s+`?([A-Za-z_][A-Za-z0-9_]*)", query, re.IGNORECASE)
    table = table_match.group(1).lower()
    engine = get_engine()
    try:
        with engine.connect() as connection:
            transaction = connection.begin()
            try:
                before = connection.execute(
                    text(f"SELECT * FROM `{table}` WHERE `roll_no` = :roll_no"), {"roll_no": roll_no}
                ).mappings().all()
                result = connection.execute(text(query))
                after = connection.execute(
                    text(f"SELECT * FROM `{table}` WHERE `roll_no` = :roll_no"), {"roll_no": roll_no}
                ).mappings().all()
                preview = {
                    "action": "preview",
                    "sql": query,
                    "source_tables": [table],
                    "matched_rows": len(before),
                    "would_change_rows": result.rowcount,
                    "before": mask_rows([dict(row) for row in before]),
                    "after": mask_rows([dict(row) for row in after]),
                    "snapshot_hash": row_snapshot_hash([dict(row) for row in before]),
                }
            finally:
                transaction.rollback()
        return preview
    finally:
        engine.dispose()


@mcp.tool()
def execute_student_change(sql: str, expected_hash: str) -> dict:
    """Apply a previously previewed student UPDATE after the chat user confirms it."""
    query, roll_no = validate_student_update(sql)
    table_match = re.match(r"UPDATE\s+`?([A-Za-z_][A-Za-z0-9_]*)", query, re.IGNORECASE)
    table = table_match.group(1).lower()
    engine = get_engine()
    try:
        with engine.begin() as connection:
            before = connection.execute(
                text(f"SELECT * FROM `{table}` WHERE `roll_no` = :roll_no FOR UPDATE"), {"roll_no": roll_no}
            ).mappings().all()
            if row_snapshot_hash([dict(row) for row in before]) != expected_hash:
                raise ValueError("This row changed after the preview. Run the preview again before confirming.")
            result = connection.execute(text(query))
            after = connection.execute(
                text(f"SELECT * FROM `{table}` WHERE `roll_no` = :roll_no"), {"roll_no": roll_no}
            ).mappings().all()
        return {
            "action": "applied",
            "sql": query,
            "source_tables": [table],
            "updated_rows": result.rowcount,
            "after": mask_rows([dict(row) for row in after]),
        }
    finally:
        engine.dispose()


@mcp.tool()
def student_dashboard_summary() -> dict:
    """Return aggregate student counts for the dashboard without exposing personal records."""
    engine = get_engine()
    try:
        with engine.connect() as connection:
            students = connection.execute(text("""
                SELECT COUNT(*) AS total_students,
                       ROUND(AVG(age), 1) AS average_age,
                       SUM(CASE WHEN mobile_number IS NULL OR TRIM(mobile_number) = '' THEN 1 ELSE 0 END) AS missing_mobile,
                       SUM(CASE WHEN age IS NULL THEN 1 ELSE 0 END) AS missing_age,
                       SUM(CASE WHEN school IS NULL OR TRIM(school) = '' THEN 1 ELSE 0 END) AS missing_school,
                       (SELECT COUNT(*) FROM (
                           SELECT roll_no FROM students GROUP BY roll_no HAVING COUNT(*) > 1
                       ) AS repeated_roll_numbers) AS duplicate_roll_numbers
                FROM students
            """)).mappings().one()
            genders = connection.execute(text("""
                SELECT UPPER(TRIM(sex)) AS category, COUNT(*) AS total
                FROM students GROUP BY UPPER(TRIM(sex)) ORDER BY category
            """)).mappings().all()
            schools = connection.execute(text("""
                SELECT school, COUNT(*) AS total FROM students
                WHERE school IS NOT NULL AND TRIM(school) <> ''
                GROUP BY school ORDER BY total DESC, school
            """)).mappings().all()
            counts = {}
            for table in sorted(TABLES):
                counts[table] = connection.execute(text(f"SELECT COUNT(*) FROM `{table}`")).scalar_one()
            linked = {}
            for table in ("student_family", "student_academics"):
                linked[table] = connection.execute(text(
                    f"SELECT COUNT(DISTINCT t.roll_no) FROM `{table}` t "
                    "INNER JOIN students s ON s.roll_no = t.roll_no"
                )).scalar_one()
        return {
            "students": {
                "total_students": int(students["total_students"] or 0),
                "average_age": None if students["average_age"] is None else float(students["average_age"]),
                "missing_mobile": int(students["missing_mobile"] or 0),
                "missing_age": int(students["missing_age"] or 0),
                "missing_school": int(students["missing_school"] or 0),
                "duplicate_roll_numbers": int(students["duplicate_roll_numbers"] or 0),
            },
            "gender_counts": [dict(row) for row in genders],
            "school_counts": [dict(row) for row in schools],
            "table_counts": counts,
            "linked_roll_numbers": linked,
        }
    finally:
        engine.dispose()


@mcp.tool()
def student_table_architecture() -> dict:
    """Return live column names and the shared roll_no relationship for the three student tables."""
    engine = get_engine()
    try:
        db_inspector = inspect(engine)
        tables = {}
        with engine.connect() as connection:
            for table in ("students", "student_family", "student_academics"):
                columns = db_inspector.get_columns(table)
                count = connection.execute(text(f"SELECT COUNT(*) FROM `{table}`")).scalar_one()
                tables[table] = {
                    "row_count": count,
                    "columns": [
                        {"name": column["name"], "type": str(column["type"]), "collation": column.get("collation")}
                        for column in columns
                    ],
                    "primary_key": db_inspector.get_pk_constraint(table).get("constrained_columns") or [],
                }
        return {
            "tables": tables,
            "relationship": (
                "The CSVs share roll_no as a logical join key. The import created these tables "
                "from CSVs, so roll_no may not be enforced as a MySQL primary/foreign key."
            ),
        }
    finally:
        engine.dispose()


@mcp.tool()
def browse_student_rows(
    table: str,
    search: str = "",
    school: str = "",
    page: int = 1,
    page_size: int = 25,
) -> dict:
    """Read one page of rows from an approved table; sensitive contact fields are masked."""
    table = table.lower().strip()
    if table not in TABLES:
        raise ValueError("Use only students, student_family, or student_academics tables.")
    if table != "students" and school.strip():
        raise ValueError("School filtering is available only for the students table.")
    page = max(1, int(page))
    page_size = min(100, max(1, int(page_size)))
    searchable_columns = {
        "students": ("roll_no", "name", "school", "sex"),
        "student_family": ("roll_no", "guardian", "Mjob", "Fjob"),
        "student_academics": ("roll_no",),
    }[table]
    conditions = []
    params: dict = {}
    if school.strip():
        conditions.append("`school` = :school")
        params["school"] = school.strip()
    if search.strip():
        clauses = [f"CAST(`{column}` AS CHAR) LIKE :search" for column in searchable_columns]
        conditions.append("(" + " OR ".join(clauses) + ")")
        params["search"] = f"%{search.strip()}%"
    where_clause = " WHERE " + " AND ".join(conditions) if conditions else ""
    offset = (page - 1) * page_size
    engine = get_engine()
    try:
        with engine.connect() as connection:
            total = connection.execute(
                text(f"SELECT COUNT(*) FROM `{table}`{where_clause}"), params
            ).scalar_one()
            rows = connection.execute(
                text(f"SELECT * FROM `{table}`{where_clause} ORDER BY `roll_no` LIMIT :limit OFFSET :offset"),
                {**params, "limit": page_size, "offset": offset},
            ).mappings().all()
        return {
            "table": table,
            "school": school.strip() or None,
            "search": search.strip(),
            "page": page,
            "page_size": page_size,
            "total": int(total),
            "rows": mask_rows([dict(row) for row in rows]),
        }
    finally:
        engine.dispose()


@mcp.tool()
def reveal_student_field(roll_no: str, column: str) -> dict:
    """Reveal one mobile number or PAN after a deliberate user action in the local UI."""
    column = column.lower().strip()
    if column not in {"mobile_number", "pan_number"}:
        raise ValueError("Only a student's mobile number or PAN can be revealed.")
    engine = get_engine()
    try:
        with engine.connect() as connection:
            values = connection.execute(
                text(f"SELECT `{column}` FROM `students` WHERE `roll_no` = :roll_no LIMIT 2"),
                {"roll_no": roll_no},
            ).scalars().all()
        if not values:
            raise ValueError(f"No student record found for roll number {roll_no}.")
        return {"roll_no": roll_no, "column": column, "values": [None if value is None else str(value) for value in values]}
    finally:
        engine.dispose()


if __name__ == "__main__":
    mcp.run(transport="stdio")
