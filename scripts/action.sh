#!/usr/bin/env bash
# 兩個 composite action 共用：準備工具，再把參數原樣交給 gate。不含檢查邏輯。
# 用法：action.sh <子命令> [--參數=值…]
#
# 工具版本不寫在這裡：npm 與 audit-ci 在 package.json（連同 package-lock.json），Trivy 在 scripts/trivy.Dockerfile。
# PATH 只在這個行程裡改，不用 setup-node、npm install -g 或 GITHUB_PATH，呼叫端後續步驟的 Node、npm 與 PATH 才不會變。
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

# runner 下載的 action 沒有 node_modules。這一步用的是 runner 或呼叫端的 npm，版本不限。
# 呼叫端可能設定了別的 registry（例如 setup-node 的 registry-url），gate 的工具一律從 npm 官方取得。
# --engine-strict：Node 版本不符時直接說明需要的版本，不留到後面才以難懂的錯誤失敗。
(cd "$root" && npm ci --ignore-scripts --omit=dev --no-audit --no-fund --engine-strict \
  --offline=false --registry=https://registry.npmjs.org/ --loglevel=error)
PATH="$root/node_modules/.bin:$PATH"

if [[ "${1-}" == container ]]; then
  # 執行檔是靜態的，從釘 digest 的映像複製出來就能用
  tools="$(mktemp -d)"
  source="$(docker create "$(sed -n 's/^FROM //p' "$root/scripts/trivy.Dockerfile")")"
  trap 'docker rm "$source" > /dev/null; rm -rf "$tools"' EXIT
  docker cp --quiet "$source:/usr/local/bin/trivy" "$tools/trivy"
  PATH="$tools:$PATH"
fi

node "$root/scripts/gate.mjs" "$@"
