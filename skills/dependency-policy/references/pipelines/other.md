# 其他部署方式

四種管道以外的情況沒有現成的做法。你的工作是把選項與代價講清楚，**由維護者逐項決定**；這些決定一次討論一項，附上你的建議，他回答後再問下一項；單純查事實的問題仍然照步驟 1 一次問完。每一項最後都要有結論：照做、改用別的做法，或放棄並寫下原因。

先判斷是哪一種，可能同時符合好幾種：

| 情況 | 讀 |
|---|---|
| 完全沒有部署，或只發布套件到 registry | 「沒有部署」 |
| 部署到四種以外的平台，例如 Netlify、Firebase、Cloud Functions、GKE、ECS、GitLab CI | 「四種以外的管道」 |
| 容器不是部署到 Cloud Run，例如 VM 上的 docker compose | 「容器不是部署到 Cloud Run」，部署方式本身另外依對應的參考檔 |

部署平台不屬於四種時，第一題先問能不能改用其中一種（例如把 Cloud Functions 換成 Cloud Run）。願意改就照那條管道導入，搬遷本身列入手動清單，並問清楚由誰負責。容器已經用 SSH 部署到 VM 時不必問搬到 Cloud Run。

## 沒有部署

沒有部署 gate 可以放，漏洞靠 PR workflow 與 Dependabot alerts 發現。

- 其他共通元件與生態系的設定檔、例外清單照常導入。管道那一列記為「不適用」，原因寫進導入 ADR。
- 發布套件到 registry 不算部署，不在政策範圍。維護者仍想在發布前檢查時，可以把生態系入口放在發布 workflow 的發布步驟之前，記為專案自己的決定。
- Dockerfile 沒有部署時不適用。
- 手動清單加一項，合併之後：「開始部署時重跑這個 skill」。負責人：維護者。

## 四種以外的管道

先弄清楚這條管道從 push 到上線的每一步：在哪裡安裝、在哪裡 build、上線的是哪一份產物、誰能觸發。再逐項討論：

| 要決定的事 | 規則的用意 | 可能的做法 |
|---|---|---|
| 生態系入口放在哪裡 | 每次上線都經過，失敗就不會上線 | 有 GitHub Actions 就用 action；其他能執行容器的 CI 用 gate 映像（`__GATE_IMAGE__`，只有 linux/amd64），子命令與參數和生態系參考檔的「本機跑 gate」相同。平台自己從 Git 部署而且插不進步驟時，關掉它的自動部署，改由 Actions 檢查後部署 |
| 上線的是不是檢查過的那一份 | 檢查之後重新安裝或換成較新的 commit，gate 就沒有意義 | 在入口的同一個 job 照 lockfile 重新安裝（入口留下的套件沒有跑過安裝腳本）、build，再上傳成品；做不到時，至少部署同一個 commit，並且只照 lockfile 安裝 |
| 怎麼關掉會繞過 gate 的途徑 | 平台的 Git integration、webhook、手動部署 | 停用，列入手動清單，負責人是平台的管理者；停不掉的記為偏離 |
| 部署的憑證 | build 與 gate 會執行或下載第三方內容 | 憑證只給部署那一步 |
| 有沒有映像 | 映像的 OS 套件與 runtime 也會有漏洞 | 有就看下一節 |

## 容器不是部署到 Cloud Run

語言的依賴仍然由那條管道的生態系入口檢查，例如 Actions → SSH 到 VM 照 [actions-vm.md](actions-vm.md)。這裡只處理映像。資料庫這類直接使用官方映像的服務不在範圍。

先完成 [dockerfile.md](../dockerfile.md) 的「偵測」（略過 Cloud Run 專屬的列），再問清楚：映像在哪裡 build（CI 還是主機上）、存在哪個 registry、怎麼查主機上正在跑哪個版本、主機是不是 x86-64（gate 映像只有 linux/amd64）。再逐項討論：

| 要決定的事 | 可能的做法 |
|---|---|
| `container` 入口放在哪裡 | 一、在 Actions build，跑 `container` action，通過才 push 到 registry，主機只 pull 那個 digest。檢查的就是上線的，主機也不用 build，建議優先考慮；代價是需要 registry 與主機的拉取權限。步驟的順序照 `templates/common/deploy-cloud-run.yml`，見下方「在 Actions build」。二、仍在主機上 build，在 build 與啟動之間用 gate 映像跑 `container`（指令同[本機跑 container 入口](../dockerfile.md#本機跑-container-入口)），失敗就不重啟；代價是主機要能連到外部的漏洞資料，並給 gate 使用 Docker socket。三、不檢查映像，記為偏離 |
| Dockerfile 的改動 | [dockerfile.md](../dockerfile.md) 的「元件」與「換 runner 基底」逐列討論。builder 的設定檔是必要的，少了它安裝會失敗或略過設定；`.dockerignore`、釘 digest 與容器在哪裡執行無關，建議照做。runner 要不要換基底由維護者決定：沒有放 `container` 入口時，換基底仍能減少漏洞，但要保留 compose 用到的 `healthcheck` 與 `command` |
| 例外清單 | 有 `container` 入口才需要 `.trivyignore.yaml` |
| 上線之後的定期檢查 | 現成的重掃 workflow 只會查 Cloud Run。`container` action 的 `rescan-service` 不限平台，只要 workflow 拉得到正在執行的那個映像（例如每次部署成功後，把一個固定的標籤指到上線的映像；在主機上手動換版本時標籤不會跟著變），就可以改寫取得映像的步驟；其他規則見 [cloud-run-rescan.md](../cloud-run-rescan.md)。做不到就記為偏離，並提醒維護者定期重新部署，部署時的 gate 才看得到新的漏洞 |

gate 的 `runtime` 見生態系參考檔。步驟 5 依結論執行：放了 `container` 入口就照 [dockerfile.md](../dockerfile.md#本機跑-container-入口)；改過 Dockerfile 也要 build 並啟動一次。

**在 Actions build**，維護者選做法一時：

- 生態系入口、`docker build`、`container` 入口、`docker push`、SSH 部署依序在同一個 job。推到 GHCR 時，`permissions` 加 `packages: write`，用 `GITHUB_TOKEN` 登入。
- push 之後用 `docker image inspect --format '{{index .RepoDigests 0}}' <映像>` 取得 `<映像>@sha256:…`，傳給主機，主機拉取並啟動的就是這一個。
- compose 的服務加上 `image:`，值由環境變數帶入，部署用 `docker compose pull` 與 `docker compose up -d --no-build`；`build:` 可以留給本機開發。
- 主機要能登入 registry，列入手動清單，合併之前，負責人是主機管理者。

## 記錄

- 計畫的「會寫入的檔案」與「手動清單」寫出每項結論要做的事。和通用規則不同的、做不到的，全部列在「偏離」。
- 導入 ADR 的「部署管道」寫出管道的名稱與 gate 的位置；「偏離」寫出每項放棄的原因。維護者日後重跑時會拿來比對。
- 最後回報時建議維護者把這條管道的做法告訴中央 repo 的維護者，同樣的管道夠多時才會有範本。

**完成條件**：符合的每一節，表裡的每一列都有維護者的結論，而且已經寫進計畫。
