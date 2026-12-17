# 沒有範本的生態系

中央 repo 沒有這個生態系的 gate 與範本，所以和維護者逐項決定做法，寫成專案自己的 ADR。每個生態系各做一次；同一個專案裡有範本的生態系照常用它的參考檔，兩邊一起放進同一份計畫。

## 先決定要不要改用有範本的套件管理器

pnpm、yarn、bun 可以改用 npm。先問維護者；選擇改用時，以下各項寫進計畫，其餘照 [ecosystems/npm.md](ecosystems/npm.md) 導入，不必再走後面的討論，也不寫專案 ADR：

- 產生 `package-lock.json`，刪除原本的 lockfile。間接依賴會重新解析、版本會變，寫入後要跑全部的驗證指令。
- 移除 `package.json` 的 `packageManager`；workspace 的設定改成 `workspaces`，`workspace:` 版本改成 npm 認得的寫法，`resolutions`、`pnpm.overrides` 改成 `overrides`。
- `scripts`、workflow、Dockerfile、部署主機上每個呼叫原本套件管理器的地方都換成 npm。

## 偵測

- **lockfile**：每份的路徑，有沒有包含間接依賴、固定版本與雜湊。沒有的話，gate 檢查的版本和部署時安裝的可能不同，所以「怎麼產生 lockfile」是結論表的第一列。
- **執行這個套件管理器的每個地方**：本機、workflow、部署主機、Dockerfile，以及各自的版本。
- **安裝指令**：部署時實際執行哪一個，會不會裝到 lockfile 以外的版本。
- **驗證指令**：這個生態系自己的型別檢查、測試、build。
- **既有的設定與掃描工具**。

## 逐項討論

這是步驟 2 裡單獨的一次詢問，在寫計畫之前完成；計畫放的是已經有結論的表，步驟 3 再確認整份計畫。

1. 把這個版本的 0001 下載到 repo 以外的暫存檔，讀第 2 到 8 節與第 12 節：

   ```sh
   curl -fsSL -o <暫存檔> https://raw.githubusercontent.com/rbmp-taiwan/dependency-policy/__VERSION__/docs/adr/0001-dependency-policy.md
   ```

   讀不到就停下來告訴維護者，不用記憶中的內容。npm 怎麼回答同一份清單，可以參考同目錄的 `0002-dependency-policy-npm.md`。
2. 第 12 節「要回答」底下的每一項，原文抄成一張**結論表**，欄位是「項目」「結論」「工具或原因」「寫在哪個檔案」。一項裡有好幾個問題時拆成好幾列，例如「第 5 節的四項供應鏈防護」是四列。最前面加一列「產生 lockfile 的方式」，ADR 沒有列這一項。
3. 為每一列查這個生態系現在的做法，以工具的官方文件為準，提出一個建議。套件管理器原生做得到時，不另外裝工具。需要試跑才知道可不可行時，在 repo 以外的副本試。
4. 整張表連同建議交給維護者，由他逐列決定。結論只有三種：**採用**（工具、版本、設定）、**放棄**（原因）、**不適用**（原因，例如沒有容器）。

**完成條件**：結論表涵蓋第 12 節的每一項，維護者看過整張表，每一列都有他的結論，沒有空白、「待決定」或只有你的建議。達成之前不寫計畫，也不進步驟 3。

### 選工具時要確認的事

掃描工具看起來通過，不代表它擋得住。逐一實測或查文件，做不到的寫進結論：

- 有 high 以上的漏洞時以非 0 結束。工具不能依嚴重度篩選時，由維護者決定全部都擋，或另外處理。
- 資料源讀不到、lockfile 解析失敗、找不到 lockfile 時也以非 0 結束。有些工具看不懂內容時會回報 0 筆漏洞並以 0 結束，所以用壞掉的 lockfile 實測；擋不住時，在 gate 裡比對掃到的套件和 lockfile 是否相同。
- 開發用的依賴與間接依賴都有掃到。
- 例外有到期日，而且過期後真的會擋下。工具沒有到期日時，用 gate 步驟裡的簡短檢查補上，或放棄。
- gate 只讀 lockfile，或安裝時不執行套件的程式碼。
- 工具本身釘住版本：action 釘 SHA，映像釘 digest，套件釘確切版本；產生 lockfile 的工具也一樣。寫在 Renovate 更新得到的地方。

共用的檔案有這些限制：

- **`gate-bypass.yaml`** 的 `source` 只接受中央 repo 已定義的名稱。寫進別的名稱，同專案的 npm 或 `container` gate 會失敗，所以這個生態系要用自己的繞過方式，或放棄。
- **`.trivyignore.yaml`** 只給 runner 映像的 OS 套件與 runtime 用，這個生態系的例外放在自己的清單。

## 元件

| 元件 | 方式 | 內容 |
|---|---|---|
| 例外清單與生態系的設定檔 | 新增 | 依結論 |
| 部署 gate | 新增 | 依結論寫成步驟，放在管道參考檔指定的位置，和其他生態系的 gate 相鄰，都在部署之前。部署時的安裝指令也改成只裝 lockfile 裡的版本 |
| PR 步驟 | 新增 | 同樣的 gate 步驟，放在**所有**生態系的安裝與驗證指令之前，因為那些指令會執行第三方程式碼。這個生態系的安裝與驗證指令接在其他生態系之後 |
| Renovate 能更新 lockfile | 修改 | 確認 Renovate 有 manager 支援這份 lockfile 與產生它的工具，並會連同間接依賴與雜湊一起重新產生；兩個 manager 認得同一份檔案時，關掉不適用的那個。檢查方式見下方。確認不支援時關閉這個生態系的自動合併並記入結論；只是還沒實際看過升級 PR 時，手動清單加一項「確認第一個升級 PR 有一起更新 lockfile」，合併之後 |
| Renovate 的冷卻期 | 修改 | 在 `renovate.json` 的 `packageRules` 加上下方的規則。preset 只設了 npm，沒有這條規則時，剛發布的版本會直接自動合併 |
| Renovate 的自動合併 | 修改 | 這個生態系在 PR workflow 裡沒有 gate 或沒有驗證指令時，在 `packageRules` 加上 [components.md](components.md#renovate) 的不自動合併規則，把 `matchFileNames` 換成它的 `matchManagers`，並保留獨立的 `groupName`。其他生態系的測試不能證明它的升級沒問題 |
| pre-push | 新增，選用 | 依結論。和其他生態系寫在同一個 hook，任何一個失敗都要讓 hook 失敗 |
| 專案 ADR | 新增 | `templates/common/ecosystem-adr.md`，見下方 |

```json
{
  "description": "__ECOSYSTEM__：冷卻期",
  "matchDatasources": ["__DATASOURCE__"],
  "matchUpdateTypes": ["major", "minor", "patch"],
  "minimumReleaseAge": "3 days"
}
```

- `__ECOSYSTEM__`：生態系的名稱，和 [detection.md](detection.md#生態系) 的表相同。
- `__DATASOURCE__`：Renovate 的 datasource，查 Renovate 官方文件。它要提供發布時間，否則升級會永遠等不到；沒有提供時不加這條規則，改成關閉自動合併。
- 天數和結論表的冷卻期一致。

**檢查 Renovate**：在專案的副本先 `git add` 全部變更（未追蹤的檔案它看不到，也不報錯），再用 Renovate 映像跑 `renovate --platform=local --dry-run=full`。確認這個生態系有提出升級，而且沒有 preset 關掉的東西又出現，例如 manager 自己預設開啟的 `lockFileMaintenance`，有的話在專案的 `renovate.json` 關掉。manager 會讀產生工具寫在 lockfile 開頭的指令時，確認那一行的參數它都認得。

## 本機跑 gate（步驟 5）

照 gate 步驟在本機執行同樣的指令與版本；本機沒有那個工具時，用釘住版本的容器映像跑。另外放一筆過期的例外跑一次，確認 gate 會失敗，再還原。自己寫的 workflow 步驟用 actionlint 檢查語法。查到的漏洞照步驟 5 處理，例外寫進這個生態系的清單。

## 專案 ADR 與回饋（步驟 6）

- 每個生態系一份，標題「依賴政策：<生態系> 的做法」，檔名與編號照專案的規則，例如 `0003-dependency-policy-pip.md`。結論表的每一列都寫進去，放棄的也寫。
- 導入 ADR 的「生態系」那一列連到它。這份 ADR 已經記錄的放棄項目，在導入 ADR 的「偏離」只寫一列並連過去。導入 ADR 開頭提到的 `gate-bypass.yaml` 註明不適用於這個生態系。
- 最後回報時提醒維護者：到私人 tracker `rbmp-taiwan/dependency-policy-internal` 開一張 issue，連到這份專案 ADR；專案 repo 是私人的、對方看不到時，附上全文。多個專案累積後，中央 repo 才能把它做成範本。由維護者自己開。
