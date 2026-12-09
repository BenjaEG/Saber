FROM node:22-slim
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force
# Mermaid para dibujar diagramas en la web: solo el bundle del navegador, sin sus 130 MB de dependencias.
ARG MERMAID_VERSION=12.4.1
RUN npm pack "mermaid@${MERMAID_VERSION}" --silent \
    && tar -xzf "mermaid-${MERMAID_VERSION}.tgz" package/dist/mermaid.min.js \
    && mkdir -p vendor && mv package/dist/mermaid.min.js vendor/mermaid.min.js \
    && rm -rf package mermaid-*.tgz && npm cache clean --force
# Fuentes de la web (variables, latín y latín extendido), servidas por el mismo servidor (CSP self).
ARG FUENTES_VERSION=5.3.1
RUN mkdir -p vendor/fuentes && for f in inter space-grotesk jetbrains-mono; do \
      npm pack "@fontsource-variable/${f}@${FUENTES_VERSION}" --silent \
      && tar -xzf "fontsource-variable-${f}-${FUENTES_VERSION}.tgz" \
           "package/files/${f}-latin-wght-normal.woff2" "package/files/${f}-latin-ext-wght-normal.woff2" \
      && mv "package/files/${f}-latin-wght-normal.woff2" "vendor/fuentes/${f}.woff2" \
      && mv "package/files/${f}-latin-ext-wght-normal.woff2" "vendor/fuentes/${f}-ext.woff2" \
      && rm -rf package "fontsource-variable-${f}-${FUENTES_VERSION}.tgz" || exit 1; \
    done && npm cache clean --force
COPY src ./src
ENV NODE_ENV=production
# Corre como "node" (uid 1000): /data y tokens.json tienen que ser de ese uid en el host.
USER node
EXPOSE 8080
CMD ["node", "src/server.js"]
