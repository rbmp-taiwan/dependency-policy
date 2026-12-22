---
name: dependency-policy
description: 為專案導入或更新依賴政策。
disable-model-invocation: true
metadata:
  version: 1.0.0-rc.2
---

# 導入依賴政策

在目前的專案接上 `rbmp-taiwan/dependency-policy` 的部署 gate、PR 檢查與升級規則。每一步達到完成條件才進下一步。

規則版本是 `v` 加上本檔 frontmatter 的 `metadata.version`，下文稱 **`__VERSION__`**。規則正本是 `https://github.com/rbmp-taiwan/dependency-policy/blob/__VERSION__/docs/adr/0001-dependency-policy.md` 與同目錄的生態系 ADR，需要引用條文時才讀。

四個固定用語：

- **計畫**：步驟 2 的產出，維護者確認的對象。
- **手動清單**：要由人完成、skill 不寫入的事。
- **偏離**：和通用規則不同、或維護者拒絕的項目，一律附原因。標明「選用」的項目不採用時不算，只記在導入 ADR 的「決定」；[描述舊流程的文件](references/components.md#描述舊流程的文件)的修改被拒絕時也不算，照該段處理。
- **範本**：生態系在 `references/ecosystems/` 有參考檔，就是有範本。

**遠端唯讀**：commit、push 與遠端設定都留給維護者，`gh`、`gcloud` 等工具只用來查詢。唯一的例外是步驟 6 經維護者同意後開立或更新的追蹤 issue。

## 0. 判斷分支

記下 `git status --short -uall`，之後用來分辨哪些變動是這次寫入的。

在 `git ls-files --cached --others --exclude-standard` 的檔案裡（排除 `.agents/`、`.claude/`）搜尋三種引用：`rbmp-taiwan/dependency-policy/`（action）、`github>rbmp-taiwan/dependency-policy`（preset）、`dependency-policy-gate`（gate 映像）。

- 都沒有：首次導入，進步驟 1。
- 有任何一處：讀 [references/rerun.md](references/rerun.md)。

**完成條件**：已判定分支。

## 1. 偵測

依 [references/detection.md](references/detection.md) 逐項偵測，並讀它指到的參考檔，完成各檔的「偵測」段。先查完 repo 裡看得到的，再把剩下的問題一次問維護者。

**完成條件**：每一項都有結果，而且是這三種之一：偵測到的值；問過維護者得到的答案；「不適用」加上原因。

## 2. 列出計畫

有沒有範本的生態系時，先照 [references/no-template.md](references/no-template.md) 和維護者逐項討論，再寫計畫。偵測時讀到 [references/pipelines/other.md](references/pipelines/other.md) 的專案，也先照它逐項討論。

依 [references/components.md](references/components.md) 與步驟 1 讀過的每份參考檔的「元件」段，寫出五個部分：

1. **偵測結果**：步驟 1 的每一項。
2. **會寫入的檔案**：逐檔寫出新增的內容或修改的差異，每項編號，維護者才能逐項拒絕。
3. **手動清單**：每項標明負責人，以及要在「合併」之前或之後完成。「合併」指導入的變更第一次進入部署分支，直接 push 的專案就是那次 push。
4. **偏離**：每項附原因。
5. **首次掃描**：步驟 5 會跑哪些 gate；跑不起來的標明「首次掃描未完成」。一併說明處理漏洞時還可能改到哪些檔案。

**完成條件**：各「元件」段裡這個專案適用的每一列，都出現在第 2、3、4 部分的其中一處；[no-template.md](references/no-template.md)、[multi-remote.md](references/multi-remote.md) 與 [other.md](references/pipelines/other.md) 適用時，它們的完成條件也達成了。

## 3. 確認

把完整計畫交給維護者，等他明確回覆。被拒絕的項目連同原因移到「偏離」，定義裡列的例外除外。其他要寫入的檔案因此跟著改變時（例如沒有 PR workflow 就不能自動合併），把改變的部分再確認一次；只是移到偏離就不必再問。

**完成條件**：每一項要寫入的內容，維護者都明確同意過。

## 4. 寫入

照確認過的計畫寫入工作目錄。範本在 `templates/`，代入值的取得方式在 [references/components.md](references/components.md#代入值)，版本、SHA 與 digest 一律實際查詢。範本裡寫給 skill 看的註解，改寫成適合這個專案的說明或刪除。

有 Docker 時，用 actionlint 檢查每個新增或修改的 workflow，有錯就修到通過。專案原有、和這次無關的問題只告訴維護者：

```sh
docker run --rm -i --network none rhysd/actionlint:1.7.12 - < .github/workflows/<檔名>
```

**完成條件**：計畫第 2 部分的檔案都已寫入（導入 ADR 留到步驟 6）；和步驟 0 的紀錄相比，`git status --short -uall` 只多了計畫裡的檔案；寫入的檔案裡沒有剩下任何 `__名稱__`；workflow 的語法檢查過了，沒有 Docker 時至少確認 YAML 可以解析。

## 5. 本機跑 gate

先確認 `docker version` 連得上 Docker daemon。

- **有 Docker**：用 gate 映像跑每個生態系的入口，指令在生態系參考檔。有部署用的 Dockerfile 時，再依 [references/dockerfile.md](references/dockerfile.md#本機跑-container-入口) build 映像、跑 `container` 入口並啟動一次容器。
- **沒有 Docker**：跑生態系參考檔的替代指令，並把沒跑到的入口標為「首次掃描未完成」，加進手動清單。

gate 擋下的每一筆都交給維護者決定修掉或列入例外，照決定處理後重跑。例外的起算日是今天，critical 最長 7 天、high 最長 30 天；手動清單加一項「在到期日前修補或續期」，寫明 ID 與日期，負責人是維護者，因為過期當天起部署會被擋。

**完成條件**：跑過的每個入口都以 0 結束；沒跑到的都在手動清單裡。

## 6. 追蹤 issue 與導入 ADR

1. 用 `templates/common/adoption-adr.md` 寫導入 ADR，檔名與標題照專案的編號規則，例如 `0002-adopt-dependency-policy.md`。`〈…〉` 是要依實際結果填寫的地方。每個沒有範本的生態系，另外照 [no-template.md](references/no-template.md#專案-adr-與回饋步驟-6) 寫一份專案 ADR，並由導入 ADR 連過去。
2. 用 `templates/common/tracking-issue.md` 寫追蹤 issue 的內文，標題固定是「依賴政策：導入」。把標題與內文給維護者看，同意後用 `gh issue create` 開**一張**。維護者不同意、或 `gh` 不能用時，把標題與內文存到 repo 以外的檔案交給他。
3. 回報維護者：
   - 要 commit 的檔案清單，包括安裝 skill 時產生的 `skills-lock.json` 與 skill 目錄，路徑與提醒照 [`.claude/` 的 skill 不進 git](references/components.md#claude-的-skill-不進-git)；
   - 追蹤 issue 的連結，或標題與內文的檔案；
   - 「首次掃描未完成」的項目，沒有就說沒有；
   - 合併之前必須完成的手動項目；
   - 有沒有範本的生態系時，提醒他到私人 tracker 開 issue 回饋。

**完成條件**：追蹤 issue 的 checkbox 和手動清單一一對應；導入 ADR 記錄了 `__VERSION__`、所有偏離，以及 Actions 分鐘數的估算（公開 repo 寫明不用估算）；寫入的 ADR 都沒有剩下 `〈…〉`；上面每一項都已回報。
