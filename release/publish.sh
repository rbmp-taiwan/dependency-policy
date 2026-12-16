#!/usr/bin/env bash
# 把本機的 dependency-policy-gate:local 推送成 <映像名稱>:<tag>，成功時在 stdout 印出 <映像名稱>:<tag>@<digest>。
# 用法：publish.sh <映像名稱> <tag>。要先登入 registry。
# 只推送這一個 tag，不另外標 latest；tag 已經存在就失敗，不覆寫。
set -euo pipefail

ref="$1:$2"

# 只有 registry 明確回答沒有這個 tag 才推送。登入失敗、網路中斷這類情況無法確定，一律停下
if existing="$(docker buildx imagetools inspect "$ref" 2>&1)"; then
  echo "[release] $ref 已經存在，不覆寫。要修正就發布新的版本" >&2
  exit 1
elif [[ "$existing" != *"$ref: not found"* ]]; then
  printf '[release] 無法確認 %s 是否已經存在，所以不推送：\n%s\n' "$ref" "$existing" >&2
  exit 1
fi

docker tag dependency-policy-gate:local "$ref"
docker push "$ref" >&2
digest="$(docker buildx imagetools inspect "$ref" --format '{{json .Manifest.Digest}}' | tr -d '"')"
[[ "$digest" =~ ^sha256:[0-9a-f]{64}$ ]] || { echo "[release] 已推送 $ref，但讀不到 digest：$digest" >&2; exit 1; }
echo "$ref@$digest"
