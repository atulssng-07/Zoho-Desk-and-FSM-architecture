#!/bin/sh
set -e

# Wait for PostgreSQL (up to 60 seconds)
if [ -n "$DB_HOST" ]; then
    tries=0
    until python -c "import psycopg, os; psycopg.connect(host=os.environ['DB_HOST'], port=os.environ.get('DB_PORT', '5432'), dbname=os.environ['DB_NAME'], user=os.environ['DB_USER'], password=os.environ['DB_PASSWORD'], connect_timeout=3).close()" 2>/dev/null; do
        tries=$((tries + 1))
        if [ "$tries" -ge 30 ]; then
            echo "PostgreSQL at $DB_HOST is not reachable. Check the db container and DB_* in .env."
            exit 1
        fi
        sleep 2
    done
fi

# Only the web container runs migrations, so two containers never race
if [ "$RUN_MIGRATIONS" = "true" ]; then
    python manage.py migrate --noinput
fi

exec "$@"
