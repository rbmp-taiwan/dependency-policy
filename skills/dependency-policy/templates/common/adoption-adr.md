# 依賴政策：導入

**Status**: accepted

這個專案採用 rbmp-taiwan 的依賴政策。規則不在這裡重述，見：

- [0001 依賴政策](https://github.com/rbmp-taiwan/dependency-policy/blob/__VERSION__/docs/adr/0001-dependency-policy.md)（資料源中斷、部署被擋時的 `gate-bypass.yaml` 寫法在 §4）
- 〈每個有範本的生態系一行，連到它的生態系 ADR〉

導入時的規則版本：`__VERSION__`（〈日期〉）。目前的版本以部署設定、workflow 與 `renovate.json` 釘住的為準。

## 專案現況

| 項目 | 內容 |
|---|---|
| 生態系 | 〈名稱、有沒有範本；沒有範本的連到它的專案 ADR〉 |
| lockfile | 〈每份的路徑〉 |
| Dockerfile | 〈路徑，或「沒有部署用的」〉 |
| 部署管道 | 〈管道與 workflow 路徑〉 |
| 開發分支 | 〈分支〉 |
| remote 的角色 | 〈每個 remote 一句；只有一個時寫「開發與部署」〉 |

## 決定

- **PR workflow 的驗證指令**：〈實際執行的指令。拿掉 build 或改用假值時寫原因；一項都沒有時寫明「沒有驗證指令，所以關閉自動合併」；只有部分 lockfile 沒有時，寫明是哪幾份〉
- **自動合併的時機**：升級 PR 綠燈後不會馬上合併，要等 Renovate 下一次執行。執行時間不固定，可能超過一天；分支在等待期間被重建的話，要從頭再等。等不及時，在 Dependency Dashboard 最下方勾選「Check this box to trigger a request for Renovate to run again on this repository」手動觸發（[0001 §6](https://github.com/rbmp-taiwan/dependency-policy/blob/__VERSION__/docs/adr/0001-dependency-policy.md#6-升級)）。〈關閉了所有自動合併時刪掉這一項〉
- **pre-push hook**：〈有安裝／沒有安裝〉
- **帶安裝腳本的依賴**：〈允許哪些、拒絕哪些與原因〉
- **被取代的既有 ADR**：〈哪份 ADR 描述的流程被這次導入取代、改成什麼；沒有就寫「無」〉

## Actions 分鐘數

〈私人 repo：照計畫的估算填下表與合計，有多個 remote 時依擁有者各一份。跑 workflow 的 repo 都是公開 repo 時，刪掉表格與合計，寫「公開 repo，Actions 分鐘數不計費，不用估算」〉

| 項目 | 每次 | 每月次數 | 每月合計 | 哪些數字是假設 |
|---|---|---|---|---|

合計：〈每月合計，和擁有者方案的每月額度比較〉

## 偏離

〈和通用規則不同、或維護者拒絕的項目，每項附原因；沒有就寫「無」〉

| 項目 | 偏離 | 原因 |
|---|---|---|
