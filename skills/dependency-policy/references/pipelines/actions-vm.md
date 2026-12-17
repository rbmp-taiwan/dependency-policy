# 管道：Actions → SSH 到 VM

這條管道還沒有在正式的專案上驗證過，在計畫裡告訴維護者。

## 偵測

| 項目 | 怎麼偵測 |
|---|---|
| 部署 workflow | 含 SSH、scp 或 rsync 的每個 workflow，以及觸發的分支（`__DEPLOY_BRANCH__`） |
| VM 怎麼取得程式碼 | 在 VM 上 `git pull`、執行 VM 上的腳本、執行 repo 裡的腳本，或由 runner 傳檔案過去。腳本不在 repo 時，問維護者內容 |
| VM 上的 repo 目錄 | `__APP_DIR__`，以及它的 remote 能不能 fetch |
| 取出程式碼之後的指令 | `__RELEASE_COMMANDS__`：安裝、build、重啟 |
| VM 的 Node 與 npm 版本 | 問維護者，用途見生態系參考檔。只在容器裡執行 npm 時不適用，改看 Dockerfile |
| VM 上有沒有用容器執行 | `docker compose`、`docker run`、`docker build`。有自己 build 的映像時，映像的檢查依 [other.md](other.md) 的「容器不是部署到 Cloud Run」和維護者討論，其他照這份參考檔 |
| 其他更新 VM 的途徑 | 問維護者：有沒有人手動登入部署、或 VM 自己定時更新？ |

## 元件

`templates/common/deploy-vm.yml` 是完成後的樣子。既有的 workflow 保留原本的觸發、SSH 方式與 secrets，只補上差異：

| 元件 | 方式 | 內容 |
|---|---|---|
| checkout | 修改 | SSH 之前要有 `actions/checkout`，而且不指定 `ref`，gate 檢查的才是 `github.sha` |
| 部署 gate | 引用 | 生態系入口：每個生態系的 `templates/<生態系>/deploy-steps.yml` 接在 checkout 之後，取代 `# __DEPLOY_STEPS__`。要在 SSH、scp、rsync 以及專案自己的安裝與 build 之前，並在同一個 job。每份 lockfile 各一步。不加 `continue-on-error` 或 `if: always()` |
| VM 部署 `github.sha` | 修改 | 見下方 |
| `permissions: contents: read` | 修改 | workflow 沒有設定時。已有的設定保留 |
| `concurrency`，不取消進行中的部署 | 修改 | workflow 沒有設定時。VM 部署的是指定的 commit，兩次部署同時跑，較舊的可能後完成而蓋掉較新的 |
| 看著第一次部署 | 手動清單，合併之後 | 看 Actions 的 log 與服務狀態。負責人：維護者 |
| 停用其他途徑 | 手動清單，合併之後 | VM 的定時更新或手動 `git pull` 會繞過 gate。負責人：VM 管理者 |
| VM 的 remote 能 fetch | 手動清單，合併之前 | 只在 VM 原本不是用 `git pull` 取得程式碼、改成 `git fetch` 時需要。負責人：VM 管理者 |

**VM 部署 `github.sha`**：`git pull` 取得的是分支當下最新的 commit，可能比 gate 檢查過的還新。SSH 執行的指令改成以這幾行開頭：

```sh
set -eu
cd __APP_DIR__
git fetch origin "$SHA"
git checkout --detach "$SHA"
```

- `$SHA` 由 workflow 傳入 `github.sha`。第三方 SSH action：在 `script` 裡直接寫 `${{ github.sha }}`。`ssh` 指令：照 `deploy-vm.yml` 的最後一步，用 `bash -s -- "$GITHUB_SHA"` 加 heredoc，在 VM 上以 `$1` 取得。
- heredoc 的內容從 stdin 送到 VM，所以整段照 `deploy-vm.yml` 包在 `{ …; } < /dev/null` 裡。少了它，`docker run -i`、`docker compose exec`、`ssh` 這類會讀 stdin 的指令會吃掉後面的指令，而且部署仍然回報成功。既有的 heredoc 也一起改。
- `set -eu` 不能省：取出 commit 失敗時要停下來，不能繼續重啟舊版。
- 腳本在 repo 裡：這幾行放在 workflow 的 SSH 指令裡，接著執行腳本，並從腳本拿掉 `git pull`。腳本自己也要有 `set -e`，外層的設定管不到它，否則 `npm ci` 失敗後仍會重啟服務並回報成功。
- 腳本在 VM 上：workflow 同樣改，另外在手動清單加「從 VM 上的腳本移除 `git pull`」，合併之前完成，負責人是 VM 管理者。
- 有 `workflow_dispatch` 時，在計畫裡說明行為改變：手動觸發會部署當時選的分支，不再固定是部署分支。
- 由 runner 傳檔案過去：見下方「由 runner 傳檔案」。
- 部署後 VM 的 repo 會停在 detached HEAD，這是正常的。VM 上改過的檔案會讓 checkout 失敗，在計畫裡提醒維護者先清掉。

**由 runner 傳檔案**（rsync、scp）：傳的是 checkout 的內容，commit 不用改，但工作目錄裡多了入口裝的 `node_modules`，它沒有跑過安裝腳本。依 VM 上需不需要安裝，選一種：

- **在 VM 上安裝**：傳檔時排除每一層的 `node_modules`，VM 上用 `npm ci`。rsync 加 `--exclude=node_modules`；scp 不能排除，改用 rsync，或只傳 git 裡的檔案：`git archive "$GITHUB_SHA" | ssh … "tar -x -C __APP_DIR__"`。
- **在 runner 上安裝或 build 再傳成品**：入口之後先 `npm ci`，再 build 與傳檔。runner 的 Node major 版本、作業系統與 CPU 架構要和 VM 相同，原生模組才能執行。
