#!/usr/bin/env bash
# Run only in disposable containers. Never accepts a database address or CRMEB credentials.
set -euo pipefail
if [[ $# != 2 || $1 != --isolated-fixtures || ! -f $2 ]]; then
  echo "usage: bash $0 --isolated-fixtures /path/to/crmeb/public/install/crmeb.sql" >&2
  exit 2
fi
lab_dir=$(cd "$(dirname "$0")" && pwd)
docker_cmd=(docker --context desktop-linux)
reader_password=$(openssl rand -hex 20)
export MYSQL_ROOT_PASSWORD="$(openssl rand -hex 24)"
export MYSQL_PWD="$MYSQL_ROOT_PASSWORD"
lab_id=$("${docker_cmd[@]}" run -d --pull=never --rm --network none --tmpfs /var/lib/mysql:rw,size=768m \
  -e MYSQL_ROOT_PASSWORD -e MYSQL_DATABASE=omni_read_lab mysql:8.0.34)
[[ $lab_id =~ ^[a-f0-9]{64}$ ]] || exit 1
cleanup() { "${docker_cmd[@]}" stop -t 10 "$lab_id" >/dev/null; }
trap cleanup EXIT
for ((attempt=0;attempt<45;attempt++)); do
  if "${docker_cmd[@]}" exec -e MYSQL_PWD "$lab_id" mysql -h127.0.0.1 -uroot omni_read_lab -e 'SELECT 1' >/dev/null 2>&1; then
    break
  fi
  sleep 1
done
# Only two CREATE statements, never the installation data.
awk '
  /^CREATE TABLE IF NOT EXISTS `eb_(user|store_order)` \(/ {copying=1}
  copying && !/^CREATE TABLE|^  |^\) ENGINE=InnoDB / {bad=1; exit}
  copying {ddl=ddl $0 "\n"}
  copying && /^\) ENGINE=InnoDB .*;[[:space:]]*$/ {copying=0; count++}
  END {if (bad || count!=2 || copying) exit 1; print ddl}
' "$2" | "${docker_cmd[@]}" exec -i -e MYSQL_PWD "$lab_id" mysql -uroot omni_read_lab
"${docker_cmd[@]}" exec -i -e MYSQL_PWD "$lab_id" mysql -uroot omni_read_lab <<SQL
INSERT INTO eb_user(uid,account) VALUES (21,'fixture-a'),(22,'fixture-b');
CREATE USER 'lab_reader'@'%' IDENTIFIED BY '$reader_password';
GRANT SELECT ON omni_read_lab.* TO 'lab_reader'@'%';
SQL
# The seed worker sends fixture INSERTs only through docker exec into the new container.
php "$lab_dir/unpaid_cancellation_fixture_test.php" --seed-sql |
  "${docker_cmd[@]}" exec -i -e MYSQL_PWD "$lab_id" mysql -uroot omni_read_lab
export OMNI_LAB_READER_PASSWORD="$reader_password"
"${docker_cmd[@]}" run --rm --pull=never --network "container:$lab_id" --read-only \
  -e OMNI_LAB_READER_PASSWORD \
  -v "$lab_dir/UnpaidCancellationReader.php:/lab/UnpaidCancellationReader.php:ro" \
  -v "$lab_dir/UnpaidCancellationReview.php:/lab/UnpaidCancellationReview.php:ro" \
  -v "$lab_dir/unpaid_cancellation_fixture_test.php:/lab/test.php:ro" \
  --entrypoint php dnmp8-php74:latest /lab/test.php --check
