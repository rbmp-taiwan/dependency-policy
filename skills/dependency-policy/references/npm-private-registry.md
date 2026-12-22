# npm 的私有 registry

有套件要從 `registry.npmjs.org` 以外的 registry 安裝時適用。`npm` 入口會實際安裝與查詢每個套件，所以執行它的每個位置都要有能讀取的 token。

## 偵測

| 項目 | 怎麼偵測 |
|---|---|
| 哪些套件走私有 registry | 對照下方「入口能不能檢查」的三種情況 |
| token | 問維護者：registry 能不能發**唯讀**、只限這些套件、有到期日的 token，由誰管理。能發布套件的 token 不放進任何 CI |
| 現在怎麼登入 | 本機、每個 workflow、Cloud Build、Dockerfile、部署主機，各自從哪裡取得 token |

### 入口能不能檢查

2026-12-17 用 gate 映像與 Verdaccio 6.11.4 實測：

| 情況 | 結果 |
|---|---|
| 只有 `@<scope>:registry=` 指到私有 registry，其他套件直接來自 npm 官方 | **通過**。私有套件和 registry 的內容比對過；registry 沒有提供簽章公鑰時，不驗證它們的簽章 |
| `registry=` 整個換成私有 registry，由它轉送官方套件 | **擋下**，訊息有 `EMISSINGSIGNATUREKEY`：轉送的套件帶著官方的簽章，registry 卻沒有提供公鑰 |
| 每個依賴都來自沒有公鑰的 registry | **擋下**，訊息有 `found no dependencies to audit that were installed from a supported registry` |

後兩種都不能用 `gate-bypass.yaml` 繞過。別的 registry 產品可能有提供公鑰，所以先用步驟 5 的指令在本機跑一次再下結論。擋下時：

- 第二種：改成只有私有的 scope 用 `@<scope>:registry=`，拿掉 `registry=`，再刪除 `package-lock.json` 與 `node_modules` 重新產生。間接依賴的版本會變，要跑全部的驗證指令。公司規定一定要經過自己的 registry 時，照第三種。
- 第三種：這份 lockfile 無法導入 `npm` 入口。停下來和維護者討論，決定不導入就記為偏離，並請他告訴中央 repo 的維護者。

查漏洞時，npm 會把所有套件的名稱與版本送到預設的 registry，私有套件也包括在內。在計畫裡告訴維護者。

## 元件

token 一律叫 `NPM_TOKEN`。`.npmrc` 只寫引用，可以 commit：

```ini
@<scope>:registry=https://<主機>/
//<主機>/:_authToken=${NPM_TOKEN}
```

既有的 `.npmrc` 含有 token 時，先照 [ecosystems/npm.md](ecosystems/npm.md#元件) 的「`.npmrc` 進 repo」移走。每個適用的位置都要有結論：提供 token，或放棄並記為偏離。放棄的位置就不能執行 `npm` 入口或安裝。

| 位置 | 怎麼提供 |
|---|---|
| 部署 workflow | GitHub secret `NPM_TOKEN`。只在 `npm` 入口與安裝那兩步加 `env:`，內容是 `NPM_TOKEN: ${{ secrets.NPM_TOKEN }}`；不寫在 job 或 workflow 的 `env`，其他步驟才讀不到 |
| PR workflow | 同樣只給入口與 `npm ci` 那兩步，驗證指令不給。風險見下方，由維護者決定 |
| 每週重掃 workflow | 只給 lockfile 重掃的 `npm` 入口那一步。它不安裝，但 `.npmrc` 引用的環境變數不存在時 npm 會失敗 |
| Cloud Build | Secret Manager，見下方 |
| Dockerfile 的 builder | BuildKit 的 secret，見下方。不用 `ARG` 或 `ENV`，它們會留在映像的歷史裡 |
| 本機跑 gate | 維護者在自己的 shell 設定 `NPM_TOKEN`，`docker run` 加 `--env NPM_TOKEN`，指令裡不寫值。你的 shell 讀不到時，請維護者執行並貼回結果；token 不要貼進對話 |
| 部署主機 | 在部署用的帳號設定 `NPM_TOKEN`，而且非互動的 SSH 也要讀得到 |
| 其他開發者 | 各自設定 `NPM_TOKEN` |
| Renovate | 在 Mend 的設定加上這個 registry 的唯讀 token；沒有時，有私有套件的 lockfile 可能無法更新 |

手動清單：

- 建立唯讀 token，存到上表用得到的每個位置。合併之前，負責人：registry 的管理者。
- token 到期前更換，寫明日期與存放的位置。合併之後，負責人：registry 的管理者。到期後部署會被擋下。
- 通知其他開發者設定 `NPM_TOKEN`。合併之前，負責人：維護者。

**PR workflow 的風險**：它執行的是還沒有人看過的第三方升級碼。入口不執行安裝腳本；`npm ci` 會執行 `allowScripts` 核准的腳本，那些腳本讀得到 token，最壞的結果是私有套件的內容外流。核准時釘住版本，新版本的腳本就要先有人看過才會執行。維護者不接受時，不導入 PR workflow，並關閉自動合併，兩者都記為偏離。從 fork 開的 PR 拿不到 secret，一定會失敗。

**Dockerfile**：

```dockerfile
RUN --mount=type=secret,id=npm_token NPM_TOKEN="$(cat /run/secrets/npm_token)" npm ci
```

build 的指令加 `--secret id=npm_token,env=NPM_TOKEN`，執行 build 的那一步也要有 `NPM_TOKEN`。`docker/build-push-action` 用 `secrets: npm_token=${{ secrets.NPM_TOKEN }}`。

**Cloud Build**：建置設定的最外層加上 `availableSecrets`，`npm` 入口與 build 兩步加 `secretEnv`，build 那一步再加 `env: ['DOCKER_BUILDKIT=1']`。執行 build 的 SA 要有這個 secret 的 `roles/secretmanager.secretAccessor`，列入手動清單，合併之前，負責人是 GCP 專案管理者。

```yaml
steps:
  - id: gate-npm
    secretEnv: ['NPM_TOKEN'] # 其他欄位照範本
availableSecrets:
  secretManager:
    - versionName: projects/<專案 ID>/secrets/<secret 名稱>/versions/latest
      env: NPM_TOKEN
```

**冷卻期**也套用在私有套件：自己剛發布的版本，3 天內裝不起來，錯誤是 `ENOVERSIONS`。維護者要排除時，在 `.npmrc` 加 `min-release-age-exclude[]=@<scope>/*`，並記為偏離。

以上只有 gate 映像、Dockerfile 的 secret 與冷卻期在本機實測過；GitHub Actions、Cloud Build 與 Renovate 的部分依官方文件或原始碼，第一次執行時要看 log 確認。
