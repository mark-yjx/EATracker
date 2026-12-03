#!/usr/bin/env bash
set -euo pipefail

repo_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
env_file="$repo_dir/deploy/.env"

usage() {
  cat <<'USAGE'
Usage: bash scripts/runtime.sh <command> [arguments]

  init                 Create deploy/.env if absent; preserve existing settings
  config               Validate the merged Compose configuration without printing secrets
  up                   Build API, migrate the integration database, start API and frontend
  status               Show containers and published ports
  account <arguments>  Run existing synthetic-account provisioning (interactive password)
  demo-rule            Add the explicit synthetic 2026 EA rule to this development database
  demo-data <username> Add repeatable Progressive Demo A cases for an existing Operations account
  demo-multi-user-data Create local Sprint 2 synthetic accounts and shared/isolated Cases
  compose <arguments>  Run Compose against the same integration project
  down                 Stop containers; retain database and dependency volumes
  help                 Show this help

Guide: docs/runtime-integration.md
USAGE
}

compose() {
  if ! command -v docker >/dev/null 2>&1; then
    printf '%s\n' 'Docker is required. Start Docker Desktop and retry.' >&2
    exit 1
  fi
  if [[ ! -f "$env_file" ]]; then
    printf '%s\n' 'Missing deploy/.env. Run: bash scripts/runtime.sh init' >&2
    exit 1
  fi
  docker compose --project-name "${DONUT_COMPOSE_PROJECT:-donut-integration}" --env-file "$env_file" \
    -f "$repo_dir/deploy/compose.dev.yaml" \
    -f "$repo_dir/deploy/compose.integration.yaml" "$@"
}

action="${1:-help}"
if [[ $# -gt 0 ]]; then
  shift
fi

case "$action" in
  init)
    if [[ -e "$env_file" ]]; then
      printf '%s\n' 'Existing deploy/.env preserved.'
    else
      (umask 077; set -o noclobber; cat "$repo_dir/deploy/.env.example" > "$env_file")
      printf '%s\n' 'Created deploy/.env. Adjust ports if another local stack uses them.'
    fi
    ;;
  config)
    compose config --quiet
    printf '%s\n' 'Compose configuration is valid; services have not been started.'
    ;;
  up)
    compose config --quiet
    compose up -d db
    compose build api
    compose run --rm api .venv/bin/alembic upgrade head
    compose up -d api frontend
    compose ps
    printf '%s\n' 'Wait for frontend dependency installation; then use the published frontend port.'
    ;;
  status)
    compose ps
    ;;
  demo-rule)
    compose run --rm api .venv/bin/python -m app.modules.calculations.seed_demo_rules
    ;;
  demo-data)
    if [[ $# -ne 1 ]]; then
      printf '%s\n' 'Supply the existing Operations username.' >&2
      exit 2
    fi
    compose run --rm api .venv/bin/python -m scripts.prepare_demo_a --username "$1"
    ;;
  demo-multi-user-data)
    if [[ $# -ne 0 ]]; then
      printf '%s\n' 'This command does not accept arguments.' >&2
      exit 2
    fi
    compose run --rm api .venv/bin/python -m scripts.prepare_multi_user_demo
    ;;
  account)
    if [[ $# -eq 0 ]]; then
      printf '%s\n' 'Supply --username, --display-name, --capability and (for Operations) --team.' >&2
      exit 2
    fi
    compose run --rm api .venv/bin/python -m app.modules.accounts.provision "$@"
    ;;
  compose)
    if [[ $# -eq 0 ]]; then
      usage >&2
      exit 2
    fi
    compose "$@"
    ;;
  down)
    compose down
    ;;
  help|-h|--help)
    usage
    ;;
  *)
    usage >&2
    exit 2
    ;;
esac
