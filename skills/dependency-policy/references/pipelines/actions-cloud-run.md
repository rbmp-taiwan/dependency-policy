# 管道：Actions → Cloud Run

Dockerfile、例外清單與重掃和其他 Cloud Run 管道相同，在 [dockerfile.md](../dockerfile.md)。這裡只有由 GitHub Actions 部署時專屬的部分。這條管道在 v1 還沒有在實際的專案上驗證過，在計畫裡告訴維護者。

## 偵測

| 項目 | 怎麼偵測 |
|---|---|
| 部署 workflow | 用到 `gcloud run deploy`、`google-github-actions/deploy-cloudrun` 的每個 workflow，觸發的分支（`__DEPLOY_BRANCH__`），以及部署哪些服務 |
| 在哪裡 build | runner 上的 `docker build`；或 workflow 只呼叫 `gcloud builds submit`，實際由 Cloud Build 執行。後者改依 [cloud-build-cloud-run.md](cloud-build-cloud-run.md) 在建置設定裡放 gate |
| 映像怎麼 build 與 push | `docker build` 加 `docker push`，或一步完成：`docker/build-push-action` 的 `push: true`、`docker buildx build --push`、`gcloud run deploy --source`、`deploy-cloudrun` 的 `source` |
| job 怎麼分 | build、push、deploy 在不在同一個 job；有沒有用 matrix；是不是呼叫 reusable workflow |
| 登入 GCP 的方式 | WIF 或 SA 金鑰，部署用的 SA，登入排在 build 之前還是之後 |
| build 需要的東西 | build argument、secret、私有的基底映像 |
| 其他部署途徑 | 問維護者：有沒有人手動執行 `gcloud run deploy`，或另有 Cloud Build trigger 部署同一個服務？ |

## 元件

`templates/common/deploy-cloud-run.yml` 是完成後的樣子。既有的 workflow 保留原本的觸發、登入方式、SA 與部署參數，只補上差異：

| 元件 | 方式 | 內容 |
|---|---|---|
| checkout | 修改 | 不指定 `ref`，gate 檢查的才是觸發部署的 commit。加 `persist-credentials: false`，前提是後面沒有步驟要用 git 推送 |
| 生態系入口 | 引用 | 每個生態系的 `templates/<生態系>/deploy-steps.yml`，取代 `# __DEPLOY_STEPS__`，在 checkout 之後、build 與專案自己的安裝之前。每份 lockfile 各一步 |
| `container` 入口 | 引用 | 範本裡的 `container` 步驟，在 build 與 push 之間。每個映像各一步，`image` 和 build 的 tag 完全相同 |
| 同一個 job | 修改 | 只在兩種入口、build、push 分散在不同 job 時。`container` 入口只看得到同一個 job 的 Docker daemon；push 的也必須是檢查過的那一個映像，不能在另一個 job 重新 build。deploy 可以留在別的 job，用 `needs` 等它 |
| 拆開 build 與 push | 修改 | 只在原本一步完成時，見下方 |
| gate 失敗就停下 | 修改 | gate 步驟不加 `continue-on-error`；後面的 push 與 deploy 不加 `if: always()` |
| 憑證檔不進映像 | 修改 | `google-github-actions/auth` 會在工作目錄寫入 `gha-creds-*.json`。把登入移到 `container` 入口之後，依賴登入的步驟（例如 `gcloud auth configure-docker`、`docker login`）一起移；build 需要先登入（例如私有的基底映像）時，在 `.dockerignore` 與 `.gitignore` 加 `gha-creds-*.json` |
| `permissions` | 修改 | workflow 沒有設定時加 `contents: read`，用 WIF 登入再加 `id-token: write`。已有的設定保留 |
| `concurrency`，不取消進行中的部署 | 修改 | workflow 沒有設定時。兩次部署同時跑，較舊的可能後完成而蓋掉較新的 |
| 建立部署用的 SA 與 WIF | 手動清單，合併之前 | 只在還沒有能用的登入方式時，見下方。負責人：GCP 專案管理者 |
| 部署的 WIF 改用 repo ID | 修改，加上手動清單 | 只在部署的 SA 用名稱綁定（例如 `attribute.repository/…`、`attribute.repository_owner/…`），或 provider 的條件沒有明列 repo ID 時，見下方。負責人：GCP 專案管理者 |
| 看著第一次部署 | 手動清單，合併之後 | 看兩種入口的 log、服務有沒有正常啟動。負責人：維護者 |
| 停用其他部署途徑 | 手動清單，合併之後 | 手動部署與 Cloud Build trigger 會繞過 gate。負責人：GCP 專案管理者 |

每次部署多出 gate 的時間，估法見 [components.md](../components.md#gate-的耗時)；私人 repo 計入 Actions 分鐘數。

**代入值**：

- `__DEPLOY_STEPS__`：見 [components.md](../components.md#代入值)。
- `__IMAGE__`：專案原本的映像路徑與 tag，例如 `<location>-docker.pkg.dev/<專案 ID>/<repository>/<映像>:${{ github.sha }}`。
- `__DEPLOY_SERVICE_ACCOUNT__`：專案原本部署用的 SA。
- `__WIF_PROVIDER__`、`__PROJECT_ID__`、`__SERVICE__`、`__REGION__`、`__RUNTIME__`：見 [cloud-run-rescan.md](../cloud-run-rescan.md)。部署與重掃用同一個 pool 與 provider，provider 沿用或另建的規則也在那裡；維護者拒絕改部署的 WIF 時，部署的 workflow 保留原本的 provider。

### 部署用的 SA 與 WIF

pool、provider 與綁定的指令和 [cloud-run-rescan.md](../cloud-run-rescan.md#唯讀-sa-與-wif) 相同，一樣用數字的 `repository_id`。差別只有：

- **SA 另外建一個**，和重掃的唯讀 SA 分開：部署的 SA 能改服務，不給每週重掃用。角色是服務所在專案的 `roles/run.developer`、映像所在 repository 的 `roles/artifactregistry.writer`，以及服務執行身分那個 SA 上的 `roles/iam.serviceAccountUser`。服務要由 workflow 設成公開存取時，`run.developer` 不夠，和管理者確認。

**既有的部署改用 repo ID**：原本的 provider 與綁定先留著，確認新的能用才刪，部署不會中斷。

1. 手動清單，合併之前：備好條件明列 repo ID 的 provider（和重掃共用，一起做），再為部署的 SA 加上 `attribute.repository_id/<repo ID>` 的綁定。
2. 修改：另建了 provider 時，部署 workflow 的 `workload_identity_provider` 換成它。
3. 手動清單，合併之後：第一次部署成功後，刪除部署的 SA 上原本的綁定。原本的 provider 可能有其他 repo 在用，不動。

維護者拒絕時記為偏離。

### 拆開 build 與 push

- `docker/build-push-action`：`push: true` 改成 `load: true`，加上 `tags`；gate 之後用 `docker push`。不要再用這個 action 推送一次，那是另一次 build。`load` 只支援單一平台，`platforms` 只留 `linux/amd64`（Cloud Run 用的平台）。
- `docker buildx build --push`：`--push` 改成 `--load`，gate 之後 `docker push`。
- `gcloud run deploy --source` 或 `deploy-cloudrun` 的 `source`：它在 Cloud Build 上 build。改成 runner 上的 `docker build`、gate、`docker push`，再用 `--image`（action 是 `image`）部署。專案沒有 Dockerfile、靠 buildpacks 時，和維護者討論要寫 Dockerfile 或記為偏離。

### 有多個服務

- 每個服務一個 job（或 matrix）時，每個 job 都要有自己的兩種入口；其中一個服務被擋下，其他服務仍會部署。維護者希望一起停下時，改成一個 job 依序做完全部的 build 與 gate，再 push 與部署。
- 同一個映像部署成多個服務時，`container` 入口一次就夠，重掃仍是每個服務一筆。
