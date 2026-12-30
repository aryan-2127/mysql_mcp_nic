"""Read-only MCP tools for the student MySQL database."""

import json
import math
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


def mask_rows(rows: list[dict], role: str | None = None) -> list[dict]:
    role = role or os.getenv("APP_ROLE", "employee")
    masked_rows = []
    for row in rows:
        masked = dict(row)
        for column, value in masked.items():
            normalized = column.lower()
            if value is None or normalized not in SENSITIVE_COLUMNS:
                continue
            rendered = str(value).strip()
            if role == "employee":
                masked[column] = "••••••••" if rendered else ""
            else:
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


def _role() -> str:
    return os.getenv("APP_ROLE", "employee").strip().lower()


def require_admin() -> None:
    if _role() != "admin":
        raise PermissionError("This action is available to admins only.")


def _column_name(table: str, requested: str) -> str:
    return next((column for column in TABLE_COLUMNS[table] if column.casefold() == requested.casefold()), "")


def _column_table(preferred: str, requested: str) -> tuple[str, str]:
    col = _column_name(preferred, requested)
    if col:
        return preferred, col
    for candidate in ("students", "student_family", "student_academics"):
        if candidate == preferred:
            continue
        col = _column_name(candidate, requested)
        if col:
            return candidate, col
    return "", ""


def _literal(value) -> str:
    if value is None:
        return "NULL"
    if isinstance(value, bool):
        return "TRUE" if value else "FALSE"
    if isinstance(value, (int, float)):
        return str(value)
    return "'" + str(value).replace("\\", "\\\\").replace("'", "''") + "'"


def _roll_value(column: str, value):
    if column != "roll_no" or isinstance(value, bool):
        return value
    if isinstance(value, int):
        return f"ROLL{value:03d}"
    if isinstance(value, str):
        text = value.strip()
        if text.isdigit():
            return f"ROLL{int(text):03d}"
        match = re.fullmatch(r"roll\s*(\d+)", text, re.IGNORECASE)
        if match:
            return f"ROLL{int(match.group(1)):03d}"
    return value


@mcp.tool()
def query_student_records(
    table: str,
    columns: list[str],
    filters_json: str | list | dict | None = "[]",
    group_by: list[str] | None = None,
    aggregate: str | None = "",
    aggregate_column: str | None = "*",
    order_by: str | None = "",
    descending: bool | None = False,
    limit: int | None = 100,
    offset: int | None = 0,
) -> dict:
    """Run a validated, parameterized student-record query from a structured request."""
    if filters_json is None:
        filters_json = "[]"
    elif isinstance(filters_json, (list, dict)):
        filters_json = json.dumps(filters_json, ensure_ascii=False)
    aggregate = aggregate or ""
    aggregate_column = aggregate_column or "*"
    order_by = order_by or ""
    descending = bool(descending)
    limit = 100 if limit is None else limit
    offset = 0 if offset is None else offset
    table = table.strip().lower()
    if table not in TABLES:
        raise ValueError("Choose students, student_family, or student_academics.")
    if not isinstance(columns, list) or len(columns) > 32:
        raise ValueError("Choose up to 32 columns.")
    role = _role()
    if role not in {"admin", "employee"}:
        raise ValueError("Unknown application role.")
    wildcard = not columns or columns == ["*"]
    joined_tables: list[str] = []
    column_tables: dict[str, str] = {}
    if wildcard:
        actual_columns = set(TABLE_COLUMNS[table])
        for column in actual_columns:
            column_tables[column] = table
    else:
        actual_columns = set()
        for column in columns:
            if not isinstance(column, str):
                raise ValueError("One or more requested columns do not exist in that table.")
            col_table, col_name = _column_table(table, column)
            if not col_name:
                raise ValueError("One or more requested columns do not exist in that table.")
            if col_table != table and col_table not in joined_tables:
                joined_tables.append(col_table)
            actual_columns.add(col_name)
            column_tables[col_name] = col_table
    sensitive_selected = {column for column in actual_columns if column.lower() in SENSITIVE_COLUMNS}
    if role == "employee" and sensitive_selected and not wildcard:
        raise ValueError("Employee reports and lookups cannot select PAN or mobile columns.")
    if wildcard and aggregate.strip():
        actual_columns = set()
    try:
        filters = json.loads(filters_json)
    except (TypeError, json.JSONDecodeError) as exc:
        raise ValueError("Filters must be valid JSON.") from exc
    if not isinstance(filters, list) or len(filters) > 20:
        raise ValueError("Choose up to 20 structured filters.")
    group_by = group_by or []
    if not isinstance(group_by, list) or len(group_by) > 16:
        raise ValueError("Choose up to 16 grouping columns.")
    groups = []
    for column in group_by:
        if not isinstance(column, str):
            raise ValueError("One or more grouping columns do not exist.")
        grp_table, grp_name = _column_table(table, column)
        if not grp_name:
            raise ValueError("One or more grouping columns do not exist.")
        if grp_table != table and grp_table not in joined_tables:
            joined_tables.append(grp_table)
        groups.append(grp_name)
        column_tables.setdefault(grp_name, grp_table)
    if role == "employee" and any(column.lower() in SENSITIVE_COLUMNS for column in groups):
        raise ValueError("Employee role cannot group by sensitive fields.")
    if aggregate and actual_columns.difference(groups):
        raise ValueError("With an aggregate, select only grouping columns and the aggregate value.")
    if groups and not aggregate and actual_columns.difference(groups):
        raise ValueError("Every selected column must be included in group_by.")
    aggregate = aggregate.strip().lower()
    if aggregate not in {"", "count", "sum", "avg", "min", "max"}:
        raise ValueError("Unsupported aggregate operation.")
    if aggregate_column == "*":
        agg_table, aggregate_col = table, "*"
    else:
        agg_table, aggregate_col = _column_table(table, aggregate_column)
    if aggregate and aggregate_col != "*" and not aggregate_col:
        raise ValueError("The aggregate column does not exist.")
    if aggregate and aggregate_col != "*" and agg_table != table and agg_table not in joined_tables:
        joined_tables.append(agg_table)
    if aggregate in {"sum", "avg"} and aggregate_col not in {"age", "famsize", "Medu", "Fedu", "traveltime", "studytime", "failures"}:
        raise ValueError("Use a numeric field with sum or average.")
    if aggregate and aggregate_col.lower() in SENSITIVE_COLUMNS:
        raise ValueError("Sensitive fields cannot be aggregated.")
    if role == "employee" and aggregate_col.lower() in SENSITIVE_COLUMNS:
        raise ValueError("Employee role cannot aggregate sensitive fields.")
    if not aggregate and not actual_columns:
        raise ValueError("Select at least one column.")
    actual_columns.update(groups)
    for group_col in groups:
        column_tables.setdefault(group_col, table)
    all_ordered = [column for column in TABLE_COLUMNS[table] if column in actual_columns]
    for other_table in joined_tables:
        for column in TABLE_COLUMNS[other_table]:
            if column in actual_columns and column not in all_ordered:
                all_ordered.append(column)
    selected = all_ordered
    if role == "employee":
        selected = [column for column in selected if column.lower() not in SENSITIVE_COLUMNS]
    selections = [f"`{column}`" for column in selected]
    if aggregate:
        expression = "*" if aggregate_col == "*" else f"`{aggregate_col}`"
        selections.append(f"{aggregate.upper()}({expression}) AS `aggregate_value`")
    if not selections:
        raise ValueError("No columns are available for this role.")

    conditions = []
    parameters = {}
    for index, item in enumerate(filters):
        if not isinstance(item, dict):
            raise ValueError("Each filter must be an object.")
        filter_table, column = _column_table(table, str(item.get("column", "")))
        operator_raw = item.get("operator")
        operator = "=".strip() if operator_raw is None or str(operator_raw).strip() == "" else str(operator_raw).strip().lower()
        operator_aliases = {
            "==": "=", "eq": "=", "equal": "=", "equals": "=", "is": "=",
            "<>": "!=", "ne": "!=", "neq": "!=", "not equal": "!=", "not_equal": "!=", "is not": "!=",
            "gt": ">", "greater than": ">", "greater_than": ">",
            "gte": ">=", "ge": ">=", "greater or equal": ">=",
            "lt": "<", "less than": "<", "less_than": "<",
            "lte": "<=", "le": "<=", "less or equal": "<=",
            "like": "contains", "ilike": "contains", "startswith": "contains", "match": "contains",
        }
        operator = operator_aliases.get(operator, operator)
        if not column:
            raise ValueError("A filter uses an unknown column.")
        if role == "employee" and column.lower() in SENSITIVE_COLUMNS:
            raise ValueError("Employee role cannot filter by sensitive fields.")
        if filter_table != table and filter_table not in joined_tables:
            joined_tables.append(filter_table)
        col_ref = f"`{filter_table}`.`{column}`" if filter_table != table else f"`{table}`.`{column}`"
        if operator in {"is null", "is not null"}:
            conditions.append(f"{col_ref} {operator.upper()}")
            continue
        if operator == "contains":
            name = f"p{index}"
            conditions.append(f"CAST({col_ref} AS CHAR) LIKE :{name} ESCAPE '\\\\'")
            value = str(item.get("value", ""))
            parameters[name] = "%" + value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
        elif operator == "in":
            values = item.get("value")
            if not isinstance(values, list) or not 1 <= len(values) <= 100:
                raise ValueError("An in filter needs 1–100 values.")
            names = []
            for value_index, value in enumerate(values):
                if isinstance(value, (dict, list)):
                    raise ValueError("Filter values must be simple text or numbers.")
                value = _roll_value(column, value)
                name = f"p{index}_{value_index}"
                names.append(f":{name}")
                parameters[name] = value
            conditions.append(f"{col_ref} IN ({', '.join(names)})")
        elif operator in {"=", "!=", ">", ">=", "<", "<="}:
            name = f"p{index}"
            value = item.get("value")
            if value is None:
                raise ValueError(
                    f"Filter on '{column}' with '{operator}' is missing a value. Provide a non-null value, or use 'is null' / 'is not null'."
                )
            if isinstance(value, (dict, list)):
                raise ValueError("Filter values must be simple text or numbers.")
            value = _roll_value(column, value)
            conditions.append(f"{col_ref} {operator} :{name}")
            parameters[name] = value
        else:
            raise ValueError(
                f"Unsupported filter operator '{operator}'. Use one of: =, !=, >, >=, <, <=, contains, in, is null, is not null."
            )
    if order_by and order_by != "aggregate_value":
        order_table, order = _column_table(table, order_by)
        if not order:
            raise ValueError("The sort column does not exist.")
        if order_table != table and order_table not in joined_tables:
            joined_tables.append(order_table)
    else:
        order_table, order = table, ""
    if joined_tables:
        selections = [f"`{column_tables.get(column, table)}`.`{column}`" for column in selected]
        if aggregate:
            expression = "*" if aggregate_col == "*" else f"`{agg_table}`.`{aggregate_col}`"
            selections.append(f"{aggregate.upper()}({expression}) AS `aggregate_value`")
    sql = "SELECT " + ", ".join(selections) + f" FROM `{table}`"
    for other in joined_tables:
        sql += f" INNER JOIN `{other}` ON `{other}`.`roll_no` = `{table}`.`roll_no`"
    if conditions:
        if not joined_tables:
            conditions = [condition.replace(f"`{table}`.", "") for condition in conditions]
        sql += " WHERE " + " AND ".join(conditions)
    if groups:
        sql += " GROUP BY " + ", ".join(
            f"`{column_tables.get(column, table)}`.`{column}`" if joined_tables else f"`{column}`" for column in groups
        )
    if order:
        sql += f" ORDER BY `{order_table}`.`{order}`" + (" DESC" if descending else " ASC") if joined_tables else f" ORDER BY `{order}`" + (" DESC" if descending else " ASC")
    elif order_by == "aggregate_value" and aggregate:
        sql += " ORDER BY `aggregate_value`" + (" DESC" if descending else " ASC")
    limit = min(1000, max(1, int(limit)))
    offset = min(1_000_000, max(0, int(offset)))
    sql += " LIMIT :_limit OFFSET :_offset"
    parameters["_limit"] = limit
    parameters["_offset"] = offset

    display_sql = sql
    for name, value in sorted(parameters.items(), key=lambda pair: -len(pair[0])):
        display_sql = display_sql.replace(f":{name}", _literal(value))
    engine = get_engine()
    try:
        with engine.connect() as connection:
            with connection.begin():
                connection.execute(text("SET TRANSACTION READ ONLY"))
                rows = connection.execute(text(sql), parameters).mappings().all()
        output_rows = [dict(row) for row in rows]
        output_rows = mask_rows(output_rows, role=role)
        return {"sql": display_sql, "source_tables": [table, *joined_tables], "rows": output_rows, "parameters": parameters}
    finally:
        engine.dispose()


def validate_change(table: str, roll_no: str, changes_json: str) -> tuple[str, dict, str, str]:
    table = str(table).strip().lower()
    roll_no = str(_roll_value("roll_no", str(roll_no).strip())).strip()
    if table not in TABLES:
        raise ValueError("Use only students, student_family, or student_academics tables.")
    if not roll_no or len(roll_no) > 128:
        raise ValueError("Enter one valid roll number.")
    try:
        requested = changes_json if isinstance(changes_json, dict) else json.loads(changes_json)
    except (TypeError, json.JSONDecodeError) as exc:
        raise ValueError("Changes must be a JSON object of column and value pairs.") from exc
    if not isinstance(requested, dict) or not 1 <= len(requested) <= 20:
        raise ValueError("Update one to twenty allowed fields.")
    changes = {}
    resolved_tables = set()
    for name, value in requested.items():
        col_table, actual = _column_table(table, str(name))
        if not actual or actual == "roll_no":
            raise ValueError(f"Column {name} cannot be updated in {table}.")
        if isinstance(value, (dict, list)) or (isinstance(value, float) and not math.isfinite(value)):
            raise ValueError("Update values must be simple text, numbers, booleans, or null.")
        if isinstance(value, str) and len(value) > 4000:
            raise ValueError("Text values must be 4,000 characters or fewer.")
        resolved_tables.add(col_table)
        changes[actual] = value
    if len(resolved_tables) > 1:
        raise ValueError(
            "Update fields from one table at a time: " + ", ".join(sorted(resolved_tables)) + "."
        )
    if resolved_tables:
        table = next(iter(resolved_tables))
    params = {f"v{index}": value for index, value in enumerate(changes.values())}
    assignments = ", ".join(f"`{column}` = :v{index}" for index, column in enumerate(changes))
    params["roll_no"] = roll_no
    statement = f"UPDATE `{table}` SET {assignments} WHERE `roll_no` = :roll_no"
    shown = f"UPDATE `{table}` SET " + ", ".join(
        f"`{column}` = {_literal(value)}" for column, value in changes.items()
    ) + f" WHERE `roll_no` = {_literal(roll_no)}"
    operation = json.dumps({"table": table, "roll_no": roll_no, "changes": changes}, ensure_ascii=False, sort_keys=True)
    return statement, params, shown, operation


@mcp.tool()
def preview_student_change(table: str, roll_no: str, changes_json: str | dict) -> dict:
    """Preview a structured, parameterized update for one roll number so the signed-in admin can confirm it in the UI."""
    require_admin()
    statement, params, shown, operation = validate_change(table, roll_no, changes_json)
    parsed = json.loads(operation)
    table = parsed["table"]
    roll_no = parsed["roll_no"]
    engine = get_engine()
    try:
        with engine.connect() as connection:
            transaction = connection.begin()
            try:
                before = connection.execute(text(f"SELECT * FROM `{table}` WHERE `roll_no` = :roll_no"), {"roll_no": roll_no}).mappings().all()
                result = connection.execute(text(statement), params)
                after = connection.execute(text(f"SELECT * FROM `{table}` WHERE `roll_no` = :roll_no"), {"roll_no": roll_no}).mappings().all()
                preview = {
                    "action": "preview", "sql": shown, "operation_json": operation,
                    "source_tables": [table], "matched_rows": len(before), "would_change_rows": result.rowcount,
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
def execute_student_change(operation_json: str, expected_hash: str) -> dict:
    """Apply a previously previewed structured update after exact user confirmation."""
    require_admin()
    try:
        operation = json.loads(operation_json)
    except (TypeError, json.JSONDecodeError) as exc:
        raise ValueError("The stored update preview is invalid.") from exc
    if not isinstance(operation, dict):
        raise ValueError("The stored update preview is invalid.")
    statement, params, shown, _ = validate_change(
        operation.get("table", ""), operation.get("roll_no", ""), json.dumps(operation.get("changes", {}), ensure_ascii=False)
    )
    table = operation["table"].strip().lower()
    roll_no = operation["roll_no"].strip()
    engine = get_engine()
    try:
        with engine.begin() as connection:
            before = connection.execute(text(f"SELECT * FROM `{table}` WHERE `roll_no` = :roll_no FOR UPDATE"), {"roll_no": roll_no}).mappings().all()
            if row_snapshot_hash([dict(row) for row in before]) != expected_hash:
                raise ValueError("This row changed after the preview. Run the preview again before confirming.")
            result = connection.execute(text(statement), params)
            after = connection.execute(text(f"SELECT * FROM `{table}` WHERE `roll_no` = :roll_no"), {"roll_no": roll_no}).mappings().all()
        return {"action": "applied", "sql": shown, "source_tables": [table], "updated_rows": result.rowcount, "after": mask_rows([dict(row) for row in after])}
    finally:
        engine.dispose()


@mcp.tool()
def student_dashboard_summary() -> dict:
    """Return aggregate student counts for the dashboard without exposing personal records."""
    role = _role()
    is_admin = role == "admin"
    engine = get_engine()
    try:
        with engine.connect() as connection:
            students = connection.execute(text("""
                SELECT COUNT(*) AS total_students,
                       ROUND(AVG(age), 1) AS average_age,
                       SUM(CASE WHEN mobile_number IS NULL OR TRIM(mobile_number) = '' THEN 1 ELSE 0 END) AS missing_mobile,
                       SUM(CASE WHEN pan_number IS NULL OR TRIM(pan_number) = '' THEN 1 ELSE 0 END) AS missing_pan,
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
            admin_insights = None
            if is_admin:
                guardians = connection.execute(text("""
                    SELECT LOWER(TRIM(COALESCE(guardian, 'unknown'))) AS category, COUNT(*) AS total
                    FROM student_family
                    GROUP BY LOWER(TRIM(COALESCE(guardian, 'unknown')))
                    ORDER BY total DESC, category
                """)).mappings().all()
                academics = connection.execute(text("""
                    SELECT SUM(CASE WHEN failures > 0 THEN 1 ELSE 0 END) AS students_with_failures,
                           ROUND(AVG(studytime), 2) AS average_studytime,
                           ROUND(AVG(traveltime), 2) AS average_traveltime
                    FROM student_academics
                """)).mappings().one()
                admin_insights = {
                    "missing_mobile": int(students["missing_mobile"] or 0),
                    "missing_pan": int(students["missing_pan"] or 0),
                    "guardian_counts": [dict(row) for row in guardians],
                    "academics": {
                        "students_with_failures": int(academics["students_with_failures"] or 0),
                        "average_studytime": None if academics["average_studytime"] is None else float(academics["average_studytime"]),
                        "average_traveltime": None if academics["average_traveltime"] is None else float(academics["average_traveltime"]),
                    },
                }
        student_summary = {
            "total_students": int(students["total_students"] or 0),
            "average_age": None if students["average_age"] is None else float(students["average_age"]),
            "missing_age": int(students["missing_age"] or 0),
            "missing_school": int(students["missing_school"] or 0),
            "duplicate_roll_numbers": int(students["duplicate_roll_numbers"] or 0),
        }
        if is_admin:
            student_summary["missing_mobile"] = int(students["missing_mobile"] or 0)
            student_summary["missing_pan"] = int(students["missing_pan"] or 0)
        payload = {
            "role": role,
            "students": student_summary,
            "gender_counts": [dict(row) for row in genders],
            "school_counts": [dict(row) for row in schools],
            "table_counts": counts,
            "linked_roll_numbers": linked,
        }
        if admin_insights is not None:
            payload["admin_insights"] = admin_insights
        return payload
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
    require_admin()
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


@mcp.tool()
def fetch_sensitive_report_fields(roll_numbers: list[str], columns: list[str]) -> dict:
    """Fetch explicit unmasked PAN/mobile fields for an admin-approved PDF only."""
    require_admin()
    if not isinstance(roll_numbers, list) or not 1 <= len(roll_numbers) <= 500:
        raise ValueError("A sensitive report may include 1–500 student roll numbers.")
    allowed = {"mobile_number", "pan_number"}
    selected = {str(column).lower() for column in columns}
    if not selected or not selected.issubset(allowed):
        raise ValueError("Choose mobile_number and/or pan_number only.")
    params = {f"r{index}": str(roll).strip() for index, roll in enumerate(roll_numbers)}
    names = ", ".join(f":{name}" for name in params)
    fields = ", ".join(f"`{column}`" for column in sorted(selected))
    engine = get_engine()
    try:
        with engine.connect() as connection:
            rows = connection.execute(
                text(f"SELECT `roll_no`, {fields} FROM `students` WHERE `roll_no` IN ({names})"), params
            ).mappings().all()
        return {"source_tables": ["students"], "rows": [dict(row) for row in rows]}
    finally:
        engine.dispose()


if __name__ == "__main__":
    mcp.run(transport="stdio")
