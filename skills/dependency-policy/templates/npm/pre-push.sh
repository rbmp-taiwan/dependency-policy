# 依賴政策：push 前的輕量檢查。臨時略過：git push --no-verify
(
  cd __LOCKFILE_DIR__ || exit 1
  npm audit signatures --prefix=. --offline=false --workspaces=null \
    --include=dev --include=optional --include=peer || exit 1
  npx --yes audit-ci@7.1.1 --high --package-manager npm --config audit-ci.jsonc --extra-args \
    '\--prefix=.' '\--offline=false' '\--workspaces=null' \
    '\--include=dev' '\--include=optional' '\--include=peer'
) || exit 1
