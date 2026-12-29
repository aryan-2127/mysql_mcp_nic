"""Load the three student CSV files into separate MySQL tables."""

import os
import re
from pathlib import Path

import pandas as pd
from sqlalchemy import create_engine, text
from sqlalchemy.engine import URL


BASE_DIR = Path(__file__).resolve().parent
FILES = {
    "students": "students.csv",
    "student_family": "student_family.csv",
    "student_academics": "student_academics.csv",
}


def required_env(name: str, default: str | None = None) -> str:
    value = os.getenv(name, default)
    if not value:
        raise RuntimeError(f"Set the {name} environment variable before importing.")
    return value


def main() -> None:
    host = required_env("MYSQL_HOST", "localhost")
    port = int(required_env("MYSQL_PORT", "3306"))
    user = required_env("MYSQL_USER", "root")
    password = required_env("MYSQL_PASSWORD")
    database = required_env("MYSQL_DATABASE", "student_db")
    if not re.fullmatch(r"[A-Za-z0-9_]+", database):
        raise RuntimeError("MYSQL_DATABASE may contain only letters, numbers, and underscores.")

    # Connect without a database first so a fresh MySQL installation works too.
    server_url = URL.create(
        "mysql+pymysql", username=user, password=password, host=host, port=port
    )
    server_engine = create_engine(server_url)
    try:
        with server_engine.begin() as conn:
            conn.execute(
                text(
                    f"CREATE DATABASE IF NOT EXISTS `{database}` "
                    "CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci"
                )
            )
    finally:
        server_engine.dispose()

    db_url = server_url.set(database=database)
    engine = create_engine(db_url)
    try:
        for table, filename in FILES.items():
            csv_path = BASE_DIR / filename
            if not csv_path.is_file():
                raise FileNotFoundError(f"CSV file not found: {csv_path}")
            df = pd.read_csv(csv_path)
            df.columns = [col.strip().replace(" ", "_") for col in df.columns]
            df.to_sql(table, engine, if_exists="replace", index=False)
            print(f"Loaded {len(df)} rows from {filename} into {database}.{table}")
    finally:
        engine.dispose()


if __name__ == "__main__":
    main()
