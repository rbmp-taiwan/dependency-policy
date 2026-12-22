# Dockerfile

適用每條管道裡會部署到 Cloud Run 的映像。映像部署到別的地方（例如 VM 上的 compose）時，這裡的檢查沒有位置可以放，改依 [pipelines/other.md](pipelines/other.md)。

runner 指最後一個 stage（或 build 時 `--target` 指定的 stage），也就是部署出去的映像；其他 stage 都是 builder。

## 偵測

| 項目 | 怎麼偵測 |
|---|---|
| 映像與服務 | 每份部署用的 Dockerfile，build 的 context，以及它部署成哪些 Cloud Run 服務 |
| 每個 `FROM` | 基底、有沒有釘 digest、值是不是來自 `ARG`。runner 的基底是什麼 OS、是不是精簡映像 |
| runner 用到 shell 的地方 | shell 形式的 `CMD`／`ENTRYPOINT`；exec 形式但執行 `sh`、`npm`、`yarn`、`npx` 或啟動腳本；`HEALTHCHECK`；程式碼執行外部指令（例如 Node 的 `child_process`） |
| runner 的 `RUN` | 精簡映像不能執行任何 `RUN`。分出「準備檔案」（可以移到 builder）和「安裝執行時需要的系統套件」（例如 ffmpeg、chromium） |
| 執行時寫入的路徑與使用者 | 上傳、快取、暫存檔寫到哪裡。`nonroot` 映像以 uid 65532 執行，只能寫入 `/tmp` 與 `--chown` 給它的目錄 |
| builder 的 libc | builder 是 Alpine（musl）而精簡基底是 Debian（glibc）時，原生模組與 Prisma 這類附執行檔的套件會載入失敗 |
| 語言 runtime 的版本 | builder、runner 與專案宣告的版本是否一致，和生態系參考檔指定的基底差多少 |
| `.dockerignore` | 有沒有漏掉本機安裝的依賴，或誤排除 builder 要 `COPY` 的設定檔（常見的是 `.npmrc`、`.*`） |
| context 裡的機密檔 | 不在 git 裡、會被 `COPY` 帶進 builder 的檔案（`.env*`、金鑰、憑證）。build 用的是工作目錄而不是 git checkout 時（本機 build、步驟 5、`gcloud builds submit`、`gcloud run deploy --source`），它們會留在 builder 的 layer。builder 用到已 commit 的 `.env*` 時，列給維護者確認它是公開設定、不是機密 |
| 服務自訂的啟動指令 | 問維護者：Cloud Run 服務有沒有另外設定 `command` 或 `args`。有的話它會蓋掉映像的 `ENTRYPOINT`／`CMD`，改了啟動方式就要一起改，列入手動清單，和合併同時進行，負責人是 GCP 專案管理者 |
| 啟動需要的環境變數 | 問維護者。步驟 5 要在本機啟動一次容器，缺的用假值 |

## 元件

| 元件 | 方式 | 內容 |
|---|---|---|
| builder 的設定檔 | 修改 | 安裝依賴之前的 `COPY` 加上生態系參考檔「Dockerfile」段列出的檔案 |
| runner 基底 | 修改 | 見下方「換 runner 基底」 |
| 所有 `FROM` 釘 digest | 修改 | 包括 builder，寫成 `<映像>:<tag>@<digest>`；值來自 `ARG` 時寫在 `ARG`。digest 的查法和 [gate 映像](components.md#代入值)相同。引用前一個 stage 的 `FROM` 不用釘 |
| `.dockerignore` | 修改或新增 | 放在 build 的 context。排除 `.git`、`**/.env*`、偵測到的其他機密檔與生態系參考檔列出的項目；沒有 `**/` 開頭的規則只比對 context 的根目錄；builder 要 `COPY` 的檔案被既有規則排除時，在那條規則之後加 `!<檔名>`。已 commit 的 `.env*` 等維護者確認是公開設定才加回來；是機密時先停下來和維護者討論 |
| `.trivyignore.yaml` | 複製 | `templates/common/trivyignore.yaml`，放在 repo 根目錄，所有映像共用 |
| `container` 入口 | 引用 | 位置由管道參考檔決定，`runtime` 的值見生態系參考檔；映像裡沒有支援的 runtime 時是空字串 |
| 每週重掃 | 複製外殼、引用 action | 見 [cloud-run-rescan.md](cloud-run-rescan.md) |

Dockerfile 的改動要和部署 gate 在同一次合併上線：先上 gate 會被舊基底的漏洞擋住。掃描只放在管道裡，因為 Dockerfile 的 `RUN` 會沿用上次「通過」的快取。

### 換 runner 基底

**沒有用到 shell**：換成生態系參考檔指定的精簡基底，`CMD` 改成 exec 形式。只有一個 stage 的 Dockerfile 要拆成 builder 與 runner。runner 裡準備檔案的 `RUN` 移到 builder，再用 `COPY --chown=nonroot:nonroot` 帶過來。

**用到 shell**：逐處列給維護者，附上建議，由他選一種：

| 做法 | 適合 |
|---|---|
| 改寫，換成精簡基底 | `npm start` 改成它背後的指令；啟動腳本的內容移進程式碼或 build。`HEALTHCHECK` 可以刪除：Cloud Run 的健康檢查是服務的 startup／liveness probe。維護者想保留同樣的檢查時，在手動清單加「設定 probe」，合併之後，負責人是 GCP 專案管理者 |
| 換其他基底 | 執行時需要系統套件或外部指令。選維護中、套件較少的映像（例如 `-slim`）。runner 的 `RUN` 先升級既有套件再安裝（`apt-get upgrade -y`、`apt-get install -y --no-install-recommends`），並用映像附的一般使用者執行（例如 `USER node`）。和生態系參考檔指定的基底不同，記為**偏離** |
| 先留在原本的基底 | 改寫的風險太高。漏洞列入例外，記為**偏離**，手動清單加一項「換掉 runner 基底」與期限，合併之後，負責人是維護者 |

runtime 要換 major 版本、或 builder 要從 Alpine 換成 Debian 時，在計畫裡單獨列出，由維護者決定。

## 本機跑 container 入口

用代入值裡的 `__GATE_IMAGE__`，在 repo 根目錄對每個映像各做一次。先處理完生態系入口的漏洞再 build，映像才是最後的內容。有多個映像時，下面的名稱 `dependency-policy-check` 各加上後綴。

1. **build**：`docker build --platform linux/amd64 --tag dependency-policy-check <context>`。需要 build argument 時照管道的設定帶入，機密用假值。
2. **gate**：

   ```sh
   docker run --rm --platform linux/amd64 -v "$PWD:/workspace" -v /var/run/docker.sock:/var/run/docker.sock \
     __GATE_IMAGE__ container --image=dependency-policy-check --runtime=<runtime>
   ```

   Windows 的 Git Bash 要先 `export MSYS_NO_PATHCONV=1`，並把 `$PWD` 換成 `$(pwd -W)`。
3. **啟動一次**：`docker run --detach --name dependency-policy-check --env PORT=8080 --publish 127.0.0.1:8080:8080 dependency-policy-check`，加上啟動需要的環境變數。對 8080 送一個 HTTP 請求，再看 `docker logs`。收到應用程式的回應就算成功，狀態碼不限。連不到外部服務而無法回應時，log 要看得出程式已經執行到那裡，並在手動清單加「部署後確認服務正常」，合併之後，負責人是維護者。
4. 刪除這次建立的容器與 `dependency-policy-check` 映像。

**沒有 Docker**：三項（build、`container` 入口、啟動容器）都標為「首次掃描未完成」，手動清單加一項在合併**之前**，由有 Docker 的人執行上面的步驟；換基底沒有實際啟動過就上線，服務可能起不來。

**處理漏洞**，依序嘗試：

1. 基底的同一個 tag 已有較新的 digest：改成新的 digest，重新 build。runtime 的漏洞也是這樣修，gate 的訊息有修補的版本範圍。
2. runner 不需要的套件：移除，或換成更精簡的基底。
3. 上游還沒重新發布映像：在 `.trivyignore.yaml` 加例外，格式見檔案裡的註解。一個 CVE 影響多個套件時，一筆就夠，`purls` 列出全部套件或整個拿掉。
