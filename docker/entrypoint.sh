#!/bin/sh
set -e

if [ -z "$APP_KEY" ]; then
    echo "APP_KEY is empty. Run: docker compose run --rm app php artisan key:generate --show"
    echo "and paste the result into APP_KEY in .env"
    # Allow the key:generate command itself to run
    case "$*" in *key:generate*) exec "$@" ;; esac
    exit 1
fi

# Wait for MySQL (up to 60 seconds)
if [ "$DB_CONNECTION" = "mysql" ]; then
    tries=0
    until php -r "new PDO('mysql:host='.getenv('DB_HOST').';port='.(getenv('DB_PORT') ?: 3306), getenv('DB_USERNAME'), getenv('DB_PASSWORD'));" 2>/dev/null; do
        tries=$((tries + 1))
        if [ "$tries" -ge 30 ]; then
            echo "MySQL at $DB_HOST is not reachable. Check the db container and DB_* in .env."
            exit 1
        fi
        sleep 2
    done
fi

# Only the web container runs migrations, so two containers never race
if [ "$RUN_MIGRATIONS" = "true" ]; then
    php artisan migrate --force
fi

exec "$@"
