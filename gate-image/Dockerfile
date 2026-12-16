# gate 映像：給 Cloud Build 這類以映像執行步驟的管道使用，和 composite action 執行同一個 gate 程式。
# 用 build.sh 建立。工具版本不寫在這裡：npm 與 audit-ci 在 package.json（連同 package-lock.json），Trivy 在 scripts/trivy.Dockerfile。
#
# 使用：docker run --rm -v "$PWD:/workspace" -v /var/run/docker.sock:/var/run/docker.sock <映像> npm --lockfile-dir=.
# 只有 container 子命令需要 docker.sock；Cloud Build 會自動掛入。
ARG TRIVY_IMAGE
FROM ${TRIVY_IMAGE} AS trivy

FROM docker:29.10.2-cli@sha256:7033d6e9290fd5ef08d3844decb87257ec87670a62865d5be57f8fa10bbb3a08 AS docker

FROM node:24.24.0-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8
LABEL org.opencontainers.image.source=https://github.com/rbmp-taiwan/dependency-policy

# upgrade：基底重新發布之前，已有修補的 OS 漏洞先在這裡補上。
# ca-certificates：基底沒有系統憑證。Node 自帶一份，Trivy 沒有就無法下載漏洞 DB
RUN apt-get update \
  && apt-get upgrade -y \
  && apt-get install -y --no-install-recommends ca-certificates \
  && rm -rf /var/lib/apt/lists/*

COPY --from=trivy /usr/local/bin/trivy /usr/local/bin/trivy
COPY --from=docker /usr/local/bin/docker /usr/local/bin/docker

WORKDIR /gate
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --omit=dev --no-audit --no-fund --engine-strict --cache=/tmp/npm-cache \
  && rm -rf /tmp/npm-cache
COPY scripts/ scripts/

# 排在最前面，gate 才會用 package-lock.json 鎖定的 npm，而不是基底附的
ENV PATH=/gate/node_modules/.bin:$PATH

# 參數裡的相對路徑都從這裡算起。管道可以換成別的目錄，所以 gate 用絕對路徑執行
WORKDIR /workspace

# 維持 root：一般使用者不能存取 docker.sock，也不一定能寫入專案目錄
ENTRYPOINT ["node", "/gate/scripts/gate.mjs"]
