# Cloud Run 的每週重掃

部署 gate 只看得到部署當下的漏洞。重掃每週檢查正在接流量的映像，把漏洞寫進專案 repo 的 issue，每個服務一張。不論用哪條管道部署，都在 GitHub Actions 上執行。

## 偵測

| 項目 | 怎麼偵測 |
|---|---|
| Cloud Run 服務 | 每個服務的 GCP 專案 ID、region、名稱，包括 dev。能用 `gcloud` 時用 `gcloud run services list --project=<專案 ID>` 查，再請維護者確認；不能用就問他 |
| 每個服務的 runtime | 和部署它的 `container` 入口相同 |
| 流量是否長期分給多個 revision | 問維護者。重掃一次檢查一個映像，流量分散時工作會失敗並說明原因，集中後再手動執行。長期分流的服務記為偏離 |
| sidecar | 問維護者，或看部署設定。重掃只檢查 Cloud Run 回報的那個主要映像，其他容器記為偏離 |
| 映像存在哪裡 | 每個映像的 Artifact Registry 專案、location、repository |
| GitHub Actions 的 WIF pool | 能用 `gcloud` 時用 `gcloud iam workload-identity-pools list --location=global --project=<專案 ID>`，不能就問維護者。已有 pool 時再查每個 provider 的條件（`gcloud iam workload-identity-pools providers list --workload-identity-pool=<pool> --location=global --project=<專案 ID>`），決定沿用或另建，規則見下方「唯讀 SA 與 WIF」；沒有 pool 就選定要建在哪個專案。都要問到那個專案的 project number |
| repo 的可見性 | 公開 repo 的 issue 任何人都看得到，內容有專案 ID、服務名稱與未修補的漏洞。先告訴維護者，由他決定要不要導入重掃 |

## 元件

| 元件 | 方式 | 內容 |
|---|---|---|
| 重掃 workflow | 複製外殼、引用 action | `templates/common/rescan.yml` 寫成 `.github/workflows/dependency-policy-rescan.yml`，`include` 每個服務一筆 |
| 確認 workflow 已進入預設分支 | 手動清單，合併之後 | 只在部署分支或開發分支不是預設分支時。GitHub 只在預設分支執行 `schedule`，讀的也是那裡的 `.trivyignore.yaml`，所以例外也要進預設分支。負責人：維護者 |
| 建立唯讀 SA 與 WIF 綁定 | 手動清單，合併之前 | 見下方。負責人：GCP 專案管理者 |
| 第一次重掃 | 手動清單，合併之後 | 在 Actions 手動執行 `dependency-policy-rescan`，確認每個服務都成功。這份 workflow 查詢 Cloud Run 的步驟沒有對真實的 GCP 專案測試過，所以一定要看過第一次的結果。負責人：維護者 |
| repo 60 天沒有活動時的處理 | 手動清單，合併之後 | 只在公開 repo。GitHub 會停用排程，要手動重新啟用。負責人：維護者 |

私人 repo 的 Actions 分鐘數再加上：服務數 × 每次約 2–3 分鐘 × 每月 4–5 次。

**代入值**：

- `__PROJECT_ID__`、`__REGION__`、`__SERVICE__`：服務所在的專案 ID、region 與名稱。
- `__RUNTIME__`：`container` 入口的 `runtime`，沒有支援的 runtime 時是空字串，保留範本的引號。每次重掃都要一致，拿掉後先前的發現會一直留在 issue。
- `__RESCAN_SERVICE_ACCOUNT__`：重掃用的 SA email，`<名稱>@<專案 ID>.iam.gserviceaccount.com`。
- `__WIF_PROVIDER__`：`projects/<project number>/locations/global/workloadIdentityPools/<pool>/providers/<provider>`。

SA 與 provider 還沒建立也沒關係，名稱先在計畫裡和維護者定好。這些都不是機密，直接寫在 workflow 裡。

### 唯讀 SA 與 WIF

指令代入實際的值後放進手動清單，交給管理者執行。SA 專門給這個 repo 的重掃使用，不要沿用部署的 SA。已經有的 pool 就沿用，provider 的規則在指令後面。

```sh
gcloud services enable iam.googleapis.com iamcredentials.googleapis.com sts.googleapis.com run.googleapis.com --project=<專案 ID>

gcloud iam service-accounts create <SA 名稱> --project=<專案 ID> --display-name="每週重掃（唯讀）"
# 服務在多個專案時，每個專案各一次
gcloud projects add-iam-policy-binding <專案 ID> --member="serviceAccount:<SA email>" --role=roles/run.viewer --condition=None
# 映像所在的每個 Artifact Registry repository 各一次
gcloud artifacts repositories add-iam-policy-binding <repository> --project=<專案 ID> --location=<location> \
  --member="serviceAccount:<SA email>" --role=roles/artifactregistry.reader

gcloud iam workload-identity-pools create <pool> --project=<專案 ID> --location=global
gcloud iam workload-identity-pools providers create-oidc <provider> --project=<專案 ID> --location=global \
  --workload-identity-pool=<pool> --issuer-uri="https://token.actions.githubusercontent.com" \
  --attribute-mapping="google.subject=assertion.sub,attribute.repository_id=assertion.repository_id" \
  --attribute-condition="assertion.repository_id in ['<repo ID>']"

gcloud iam service-accounts add-iam-policy-binding <SA email> --project=<專案 ID> --role=roles/iam.workloadIdentityUser \
  --member="principalSet://iam.googleapis.com/projects/<project number>/locations/global/workloadIdentityPools/<pool>/attribute.repository_id/<repo ID>"
```

- `<repo ID>` 是數字，用 `gh api repos/<owner>/<repo> --jq .id` 查。不用名稱：repo 或帳號刪除、改名後，別人可以註冊同樣的名稱來冒用；數字不會重複使用。手動清單同時寫出 repo 名稱，管理者才看得懂。
- `attribute-condition` 一定要明列允許的 repo ID。pool 裡已經有給 GitHub Actions 的 provider 時，看它的條件：
  - 已經用 `assertion.repository_id` 明列：沿用，用 `providers update-oidc` 把這個 repo 加進條件，缺少 `attribute.repository_id` 的對應時補上。兩個參數都會整個取代，所以要寫出原本的內容。
  - 其他（沒有條件、允許整個組織或擁有者、用 repo 名稱）：用上面的 `create-oidc` 在同一個 pool 另建一個，換一個名稱。原本的 provider 不動，其他 repo 不受影響。
- 最後一個指令只讓這個 repo 使用這個 SA，既有的 pool 也要做。
- 權限生效最多要等約 5 分鐘。
