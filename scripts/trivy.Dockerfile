# gate 使用的 Trivy：版本與 digest 只寫在這裡。gate 從這一行讀出該用的版本；action 與 gate 映像也從這裡取得執行檔。
# 寫成 Dockerfile，Renovate 才能一併更新版本與 digest。
# 曾有被植入惡意程式的版本（GHSA-69fq-xp46-6x23），所以一定要釘 digest。執行檔在 /usr/local/bin/trivy，是靜態的。
FROM aquasec/trivy:0.77.0@sha256:6c905f47039ccead7e05e9c452b9a880e02d5a410d7eb6b70fa71fd9f7f54a36
