#!/usr/bin/env bash
# Enforce the release flow: pull requests may only target
#   develop      <- any branch (feature work, fork pull requests)
#   pre-release  <- develop, in this repository
#   main         <- pre-release, in this repository
#
# Usage: check-branch-flow.sh [base] [head] [head-repo]
# Falls back to BASE_REF, HEAD_REF and HEAD_REPO, then GITHUB_REPOSITORY.
set -euo pipefail

base="${1:-${BASE_REF:-}}"
head="${2:-${HEAD_REF:-}}"
head_repo="${3:-${HEAD_REPO:-}}"
base_repo="${BASE_REPO:-${GITHUB_REPOSITORY:-}}"

if [ -z "$base" ] || [ -z "$head" ]; then
  echo "::error::BASE_REF and HEAD_REF are required to check the branch flow." >&2
  exit 1
fi

case "$base" in
  develop)
    if [ "$head" = "pre-release" ] || [ "$head" = "main" ]; then
      echo "::error::Pull requests into develop must come from a feature branch, not '$head'." >&2
      exit 1
    fi
    ;;
  pre-release)
    if [ "$head" != "develop" ]; then
      echo "::error::Pull requests into pre-release must come from develop (this one comes from '$head')." >&2
      exit 1
    fi
    if [ -n "$head_repo" ] && [ -n "$base_repo" ] && [ "$head_repo" != "$base_repo" ]; then
      echo "::error::Pull requests into pre-release must come from this repository, not '$head_repo'." >&2
      exit 1
    fi
    ;;
  main)
    if [ "$head" != "pre-release" ]; then
      echo "::error::Pull requests into main must come from pre-release (this one comes from '$head')." >&2
      exit 1
    fi
    if [ -n "$head_repo" ] && [ -n "$base_repo" ] && [ "$head_repo" != "$base_repo" ]; then
      echo "::error::Pull requests into main must come from this repository, not '$head_repo'." >&2
      exit 1
    fi
    ;;
  *)
    echo "::error::The branch flow only covers develop, pre-release, and main (base '$base')." >&2
    exit 1
    ;;
esac

echo "Branch flow is valid: $head -> $base."
