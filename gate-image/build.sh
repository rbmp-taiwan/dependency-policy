#!/usr/bin/env bash
# 建立 gate 映像 dependency-policy-gate:local。smoke test 與 release 都用這個名稱。
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$root"
docker build --build-arg "TRIVY_IMAGE=$(sed -n 's/^FROM //p' scripts/trivy.Dockerfile)" \
  --file gate-image/Dockerfile --tag dependency-policy-gate:local .
