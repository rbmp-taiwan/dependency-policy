# 管道：Cloud Build → Cloud Run

Dockerfile、例外清單與重掃和其他 Cloud Run 管道相同，在 [dockerfile.md](../dockerfile.md)。這裡只有 Cloud Build 專屬的部分。

## 偵測

| 項目 | 怎麼偵測 |
|---|---|
| trigger | 每個 trigger 的觸發分支、設定來源、substitutions、執行的 SA。能用 `gcloud` 時用 `gcloud builds triggers list --project=<專案 ID> --region=<region> --format=json`（沒有指定 region 的 trigger 在 `global`），不能就請維護者從 console 回答 |
| 設定來源 | repo 裡的檔案、inline YAML、直接選 Dockerfile，或 buildpacks。Cloud Run「從 repo 持續部署」建立的 trigger 也在這裡 |
| repo 裡的建置設定 | 哪個檔案由哪個 trigger 使用；每一步的 `waitFor`、`allowFailure`、`allowExitCodes`、`dir` |
| 映像怎麼 build 與 push | `docker build` 加 `docker push`，或一步完成：`docker buildx build --push`、kaniko、`gcloud builds submit --tag`、`gcloud run deploy --source`、buildpacks 的 `--publish` |
| 只列在 `images` 的映像 | 要等所有步驟完成才 push，所以同一次 build 不能部署它 |
| private pool | `options.pool` 或 trigger 的 worker pool。pool 連不到外部網路時，拉不到 gate 映像，gate 也讀不到漏洞資料 |
| 其他部署途徑 | 問維護者：有沒有人手動執行 `gcloud run deploy`、`gcloud builds submit`，或另一個 trigger 也部署同一個服務？ |

## 元件

`templates/common/cloud-build.yml` 是完成後的樣子。已有建置設定時只補上兩種入口的步驟，其他步驟與參數照舊：原有步驟沒有釘 digest 的映像不用動，Renovate 會開 PR 釘上 digest；trigger 是 inline 時，以 inline 的內容為準，寫成 repo 根目錄的 `cloudbuild.yaml` 再補上。

| 元件 | 方式 | 內容 |
|---|---|---|
| 生態系入口 | 引用 | 每個生態系的 `templates/<生態系>/cloud-build-steps.yml`，取代 `# __CLOUD_BUILD_STEPS__`，在 build 與專案自己的安裝之前。每份 lockfile 各一步，`id` 加上目錄名稱以免重複 |
| `container` 入口 | 引用 | 範本裡的 `gate-container` 步驟，在 build 與 push 之間。每個映像各一步。`--image` 和 build 的 tag 完全相同 |
| 拆開 build 與 push | 修改 | 只在原本一步完成時。改成 `docker build`（buildx 用 `--load`）、gate、`docker push` 三步，新寫的 build 與 push 用 `__DOCKER_BUILDER_IMAGE__`。`gcloud run deploy --source` 改成 `--image`。buildpacks 拿掉 `--publish` 就會把映像留在 Docker daemon，但基底不是精簡映像，和維護者討論要改用 Dockerfile 或記為偏離 |
| gate 失敗就停下 | 修改 | gate 步驟不加 `allowFailure`、`allowExitCodes`。專案有用 `waitFor` 時，見下方「有 `waitFor` 的建置設定」 |
| Renovate 認得建置設定 | 修改 | 只在檔名不是 `cloudbuild.yaml`、`cloudbuild.yml` 時。在 `renovate.json` 加 `"cloudbuild": { "managerFilePatterns": ["/<檔名的正規表示式>/"] }`，否則 gate 映像不會升級 |
| trigger 改讀 repo 的建置設定 | 手動清單，合併之前 | 見下方。trigger 已經讀 repo 裡的同一個檔案時不適用。負責人：GCP 專案管理者 |
| 確認能拉取 gate 映像 | 手動清單，合併之前 | 見下方。負責人：能執行 Cloud Build 的人 |
| private pool 的對外連線 | 手動清單，合併之前 | 只在使用 private pool 時。負責人：GCP 專案管理者 |
| 看著第一次部署 | 手動清單，合併之後 | 看兩種入口的 log、服務有沒有正常啟動。負責人：維護者 |
| 停用其他部署途徑 | 手動清單，合併之後 | 手動部署與其他 trigger 會繞過 gate。負責人：GCP 專案管理者 |

**代入值**：

- `__CLOUD_BUILD_STEPS__`：整行換成生態系的步驟範本，不用代入。
- `__IMAGE__`：專案原本的映像路徑與 tag，可以包含 substitutions，例如 `<location>-docker.pkg.dev/$PROJECT_ID/<repository>/<映像>:$COMMIT_SHA`。`$COMMIT_SHA` 只有由 trigger 執行時才有值。
- `__SERVICE__`、`__REGION__`、`__RUNTIME__`：見 [cloud-run-rescan.md](../cloud-run-rescan.md)。
- `__DOCKER_BUILDER_IMAGE__`、`__CLOUD_SDK_IMAGE__`：分別是 `gcr.io/cloud-builders/docker@<digest>` 與 `gcr.io/google.com/cloudsdktool/cloud-sdk@<digest>`，不加 tag。digest 的查法和 gate 映像相同（[components.md](../components.md#代入值)），取輸出最上層的 `digest`：多平台映像是 index 的 digest，`manifests` 裡各平台的不是。

  ```sh
  docker buildx imagetools inspect <映像> --format '{{json .Manifest}}'
  ```

gate 步驟的 `name` 是 gate 映像，子命令寫在 `args`，不設 `entrypoint`，也不用掛載 `docker.sock`。Cloud Build 能不帶憑證從 GHCR 拉取（2026-12-16 實測）。每次部署多出 gate 的時間，包括拉取 gate 映像，估法見 [components.md](../components.md#gate-的耗時)。原本的步驟有 `dir` 時，gate 步驟仍在 repo 根目錄執行，lockfile 的位置用 `--lockfile-dir` 指定。

### 有 `waitFor` 的建置設定

- 每個 build 都等**全部**的生態系入口，每個 push 都等**全部**的 `container` 入口。任何一個服務被擋下時，其他服務也不會先部署。生態系入口之間可以同時執行。
- `container` 入口之間要排隊，每一步等前一個 `container` 入口。Cloud Build 的步驟共用家目錄裡的 Trivy 快取，同時執行會因為快取被鎖住而失敗。
- 其他步驟的 `waitFor` 照舊。

### trigger 改讀 repo 的建置設定

排在合併之前**最後**做，接著馬上合併：切換後，建置設定還沒進入部署分支的 push 會失敗；反過來先合併，那次部署就不經過 gate。

1. 在 Cloud Build 的 trigger 頁面編輯，類型選「Cloud Build 設定檔」，位置選 repo，填入檔案路徑。
2. substitutions 留在 trigger 上，名稱不變。**inline 內容裡直接寫著機密時，不能照抄進 repo**：改成 substitution（名稱以 `_` 開頭，保密程度和原本的 inline 相同）或 Secret Manager（較安全，build 的 SA 要有讀取權限），由維護者選，並在切換**之前**設定好。這個機密已經留在過去的 build 紀錄裡，建議維護者換掉。
3. inline 內容先存一份在 repo 以外，出問題時可以還原。

寫進 repo 的建置設定用到的每個 `_名稱`，都要和 trigger 上的 substitutions 對得起來，逐一核對後寫進手動清單。

### 確認能拉取 gate 映像

存成 repo 以外的 `gate-check.yaml`，用 trigger 相同的專案、region 與 SA 執行。它不上傳原始碼，也不部署。

```yaml
steps:
  - name: node:24-slim
    entrypoint: sh
    args: ['-c', 'npm init -y && npm install --package-lock-only is-number@7.0.0']
  - name: __GATE_IMAGE__
    args: ['npm']
options:
  logging: CLOUD_LOGGING_ONLY # 指定 SA 時必須設定 log 存放的位置
```

```sh
gcloud builds submit --no-source --config=gate-check.yaml --project=<專案 ID> --region=<region> \
  --service-account=projects/<專案 ID>/serviceAccounts/<trigger 的 SA email>
```

看到 `[gate] npm：通過` 就完成。出現 `unauthorized`、`denied` 時，先查這個專案或 pool 的對外連線限制。
