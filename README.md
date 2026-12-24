# dependency-policy

`rbmp-taiwan` 各專案共用的依賴漏洞規則與元件。部署前檢查依賴與容器映像，有 high 或 critical 漏洞就擋下；暫時修不掉的，用有到期日的例外放行。

專案用導入 skill 接上這些元件，不需要自己逐一設定。

## 提供什麼

| 元件 | 用途 |
|---|---|
| 部署 gate | 部署前執行，有 high／critical 漏洞就失敗。`npm` 入口檢查 `package-lock.json` 的簽章、內容與漏洞；`container` 入口檢查映像的 OS 套件與 Node.js runtime |
| 例外清單 | 每筆都要有理由與到期日，critical 最長 7 天、high 最長 30 天，過期就擋下 |
| Renovate preset | 每週把非 major 升級合成一個 PR，npm 套件等 3 天冷卻期，檢查都通過才自動合併 |
| 每週重掃 | 定期檢查 lockfile 與 Cloud Run 上正在接流量的映像，結果寫進 GitHub issue |
| 導入 skill | 偵測專案環境、列出計畫，維護者同意後才寫入檔案 |

支援範圍：

- **生態系**：npm。其他生態系沒有現成的範本，skill 會和維護者逐項討論做法，寫成專案自己的 ADR。
- **部署管道**：Cloud Build → Cloud Run、GitHub Actions → Cloud Run、GitHub Actions → VM（SSH）、Vercel（經 GitHub Actions）。目前只有 Cloud Build → Cloud Run 在實際專案驗證過。

## 導入專案

在專案的根目錄安裝 skill：

```sh
npx skills add rbmp-taiwan/dependency-policy@v1.0.0 --skill dependency-policy
```

再到 coding agent（例如 Claude Code）裡執行：

```text
/dependency-policy
```

skill 只修改工作目錄，不會 commit、push 或更改遠端設定。需要人處理的事（例如安裝 Renovate app、修改部署 trigger）會列成一張追蹤 issue，經同意後才開立。

建議先準備好 Docker，skill 才能在本機跑完整的 gate。沒有 Docker 也能導入，沒檢查到的部分會標示出來。

### 更新到新版本

`npx skills update` 只會重抓安裝時的那個 tag。要換版本，用新的 tag 重新執行上面的 `npx skills add`，再執行一次 `/dependency-policy`，它只會列出差異。

minor 與 patch 版本由 Renovate 更新專案裡的引用，不必重跑 skill。

## 各元件的引用方式

skill 會寫好以下引用，這裡供檢查或手動調整時參考。同一個專案的 action、gate 映像與 preset 要使用同一個版本。

### GitHub Actions

用 commit SHA 釘住，版本寫在註解：

```yaml
# 放在專案自己的 npm ci 之前
- uses: rbmp-taiwan/dependency-policy/npm@<SHA> # v1.0.0
  with:
    lockfile-dir: .

# 和 docker build 放在同一個 job，在 push 之前
- uses: rbmp-taiwan/dependency-policy/container@<SHA> # v1.0.0
  with:
    image: <已經 build 好的映像>
    runtime: node
```

runner 要有 Node.js 22.9 以上，並先 checkout 專案。所有 inputs 見 [`npm/action.yml`](npm/action.yml) 與 [`container/action.yml`](container/action.yml)。

查詢版本對應的 SHA（有 `^{}` 那一行時用它的，沒有就用唯一的那一行）：

```sh
git ls-remote https://github.com/rbmp-taiwan/dependency-policy "refs/tags/v1.0.0" "refs/tags/v1.0.0^{}"
```

### Cloud Build

使用公開的 gate 映像，以 tag 加 digest 釘住：

```yaml
steps:
  - id: gate-npm
    name: ghcr.io/rbmp-taiwan/dependency-policy-gate:v1.0.0@sha256:<digest>
    args: ['npm', '--lockfile-dir=.']
  # 這裡 build 映像
  - id: gate-container
    name: ghcr.io/rbmp-taiwan/dependency-policy-gate:v1.0.0@sha256:<digest>
    args: ['container', '--image=<已經 build 好的映像>', '--runtime=node']
  # 這裡 push 並部署
```

查詢 digest（取輸出最上層的 `digest`）：

```sh
docker buildx imagetools inspect ghcr.io/rbmp-taiwan/dependency-policy-gate:v1.0.0 --format '{{json .Manifest}}'
```

映像只有 linux/amd64。

### Renovate

```json
{
  "$schema": "https://docs.renovatebot.com/renovate-schema.json",
  "extends": ["github>rbmp-taiwan/dependency-policy#v1.0.0"],
  "baseBranchPatterns": ["<開發分支>"]
}
```

preset 會開啟自動合併，條件是 PR 上的檢查全部通過。專案沒有型別檢查、測試或 build 可以在 PR 上執行時，加上 `"automerge": false`。

## gate 擋下時

log 會列出漏洞的 ID 與套件。處理方式有兩種：

1. **升級到修補版本**，或合併 Renovate 開的 PR。
2. **加一筆例外**，在到期日前修好。npm 依賴寫在 lockfile 旁邊的 `audit-ci.jsonc`，OS 套件與 Node.js runtime 寫在 `.trivyignore.yaml`。

`audit-ci.jsonc` 的例子：

```jsonc
{
  "allowlist": [
    {
      "GHSA-xxxx-xxxx-xxxx": {
        "active": true,
        "notes": "為什麼可以暫時放行",
        "severity": "high",
        "added": "2027-01-04",
        "expiry": "2027-02-03"
      }
    }
  ]
}
```

欄位規則見 [ADR 0001 §3](docs/adr/0001-dependency-policy.md#3-例外清單)。漏洞資料的來源中斷、不是真的有漏洞時，處理方式見 [ADR 0001 §4](docs/adr/0001-dependency-policy.md#4-gate-的位置) 的「緊急繞過」。

## 規則與版本

- [ADR 0001：依賴政策](docs/adr/0001-dependency-policy.md)：跨生態系的規則與原因
- [ADR 0002：npm](docs/adr/0002-dependency-policy-npm.md)：npm 的具體做法

所有元件共用同一組 semver tag。major 版本可能需要修改專案的檔案，或讓原本通過的 gate 開始失敗，步驟寫在[遷移說明](skills/dependency-policy/references/migrations.md)。

## 開發

需要 Node.js 22.9 以上。

```sh
npm ci --ignore-scripts
npm test
```

另外兩組測試需要 Docker：`npm run test:smoke -- action` 用真實的工具執行 gate，`npm run test:workflows` 用 actionlint 檢查 workflow 範本。

發布時，先把 `skills/dependency-policy/SKILL.md` 的 `metadata.version` 改成新版本，合併後再打上相同版本的 tag（前面加 `v`）。release workflow 會測試並發布 gate 映像；發布過的版本不能重發。
