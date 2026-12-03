#!/usr/bin/env bash
# Run locally on T14s with sudo only after approving the dedicated runner access.
set -euo pipefail
: "${GITLAB_SERVER_URL:?Set the HTTPS URL of your GitLab server}"
if [[ ${EUID} -ne 0 ]]; then
  printf '%s\n' 'Run this reviewed setup script with sudo on T14s.' >&2
  exit 1
fi
script_directory=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
if ! command -v gitlab-runner >/dev/null; then
  if [[ -f "$script_directory/bin/gitlab-runner" && -f "$script_directory/bin/runner.sha256" ]]; then
    (cd "$script_directory/bin" && sha256sum --check runner.sha256)
    install -m 755 -o root -g root "$script_directory/bin/gitlab-runner" /usr/local/bin/gitlab-runner
  else
    printf '%s\n' 'Install GitLab Runner from its official Ubuntu repository, or stage the verified official binary first.' >&2
    exit 1
  fi
fi
command -v python3 >/dev/null
docker info >/dev/null
docker compose version >/dev/null
config_file=/etc/gitlab-runner/donut-config.toml
if [[ -e "$config_file" ]]; then
  printf '%s\n' 'Dedicated Runner already configured; inspect it instead of overwriting.' >&2
  exit 1
fi
if ! id gitlab-runner >/dev/null 2>&1; then
  useradd --create-home --shell /bin/bash --comment 'DONUT GitLab Runner' gitlab-runner
fi
# Docker group membership gives this account host-root-equivalent capability.
# The project runner must be protected, locked, and reject untagged jobs.
usermod -aG docker gitlab-runner
install -d -m 700 -o gitlab-runner -g gitlab-runner \
  /srv/donut-cd /srv/donut-cd/cache /srv/donut-cd/application /srv/donut-cd/work
if [[ ! -e /srv/donut-cd/private.env ]]; then
  python3 - <<'PY'
import os
import pwd
import secrets
from pathlib import Path
p = Path('/srv/donut-cd/private.env')
with p.open('x') as stream:
    stream.write('DONUT_DB_PASSWORD=' + secrets.token_hex(32) + '\n')
    stream.write('DONUT_RUNTIME_DB_PASSWORD=' + secrets.token_hex(32) + '\n')
    stream.write('DONUT_EDGE_NETWORK=donut-demo_edge\n')
    stream.write('DONUT_DB_VOLUME=donut-demo-app-postgres\n')
p.chmod(0o600)
account = pwd.getpwnam('gitlab-runner')
os.chown(p, account.pw_uid, account.pw_gid)
PY
fi
printf '%s\n' 'Paste the glrt- token from the protected project Runner locally; input is hidden.'
IFS= read -rs runner_token
printf '\n'
[[ "$runner_token" == glrt-* ]] || { printf '%s\n' 'Expected a Runner authentication token.' >&2; exit 1; }
gitlab-runner register --non-interactive --config "$config_file" \
  --url "$GITLAB_SERVER_URL" --token "$runner_token" \
  --executor shell --shell bash --description donut-t14s-cd
unset runner_token
python3 - "$config_file" <<'PY'
import sys
from pathlib import Path
path = Path(sys.argv[1])
content = path.read_text()
marker = '[[runners]]\n'
if content.count(marker) != 1:
    raise SystemExit('Expected exactly one dedicated runner; inspect the config manually.')
environment = ('environment = ["DONUT_CD_RELEASE_ROOT=/srv/donut-cd/cache", '
               '"DONUT_DEPLOY_ROOT=/srv/donut-cd/application", '
               '"DONUT_DEPLOY_ENV_FILE=/srv/donut-cd/private.env"]\n')
path.write_text(content.replace(marker, marker + environment, 1))
path.chmod(0o600)
PY
gitlab-runner install --service gitlab-runner-donut --config "$config_file" \
  --user gitlab-runner --working-directory /srv/donut-cd/work
gitlab-runner start --service gitlab-runner-donut
printf '%s\n' 'Dedicated runner installed. Verify protected/locked/tag settings in GitLab before using it.'
printf '%s\n' 'CD validation works without enrolling the application Tailscale node or publishing the Demo.'
