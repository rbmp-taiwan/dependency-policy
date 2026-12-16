#!/usr/bin/env bash
# 把本機的 dependency-policy-gate:local 推送成 <映像名稱>:<tag>，成功時在 stdout 印出 <映像名稱>:<tag>@<digest>。
# 用法：publish.sh ghcr.io/<組織>/<套件> <tag>。要先登入 registry，並以環境變數 GH_TOKEN 提供讀得到套件的 token。
# 只推送這一個 tag，不另外標 latest；tag 已經存在就失敗，不覆寫。
set -euo pipefail

ref="$1:$2"

# 套件從來沒有發布過時，GHCR 回 403 而不是 not found，和沒有權限分不開，所以改問 GitHub。
# 套件存在但沒有權限時，GitHub 回的是 403。萬一看不到的私人套件也回 404，這個 token 一樣不能推送，不會覆寫到它
package_is_missing() {
  local owner name answer
  IFS=/ read -r _ owner name <<< "$1"
  answer="$(gh api "orgs/$owner/packages/container/${name//\//%2F}" 2>&1)" && return 1
  [[ "$answer" == *"gh: Package not found. (HTTP 404)"* ]]
}

# 只有確定沒有這個 tag 才推送。登入失敗、網路中斷這類情況無法確定，一律停下
if existing="$(docker buildx imagetools inspect "$ref" 2>&1)"; then
  echo "[release] $ref 已經存在，不覆寫。要修正就發布新的版本" >&2
  exit 1
elif [[ "$existing" == *"403 Forbidden"* ]] && package_is_missing "$1"; then
  echo "[release] 套件 $1 還不存在，這是第一次發布" >&2
elif [[ "$existing" != *"$ref: not found"* ]]; then
  printf '[release] 無法確認 %s 是否已經存在，所以不推送：\n%s\n' "$ref" "$existing" >&2
  exit 1
fi

docker tag dependency-policy-gate:local "$ref"
docker push "$ref" >&2
digest="$(docker buildx imagetools inspect "$ref" --format '{{json .Manifest.Digest}}')"
digest="${digest//\"/}"
[[ "$digest" =~ ^sha256:[0-9a-f]{64}$ ]] || { echo "[release] 已推送 $ref，但讀不到 digest：$digest" >&2; exit 1; }
echo "$ref@$digest"
