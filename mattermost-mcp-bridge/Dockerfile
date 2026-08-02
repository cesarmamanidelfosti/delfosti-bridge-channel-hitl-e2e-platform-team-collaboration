FROM node:20-alpine

WORKDIR /app

# Instala dependencias en build-time — nunca en el arranque del contenedor
# (mismo criterio que docs/Guia_Conexion_OpenCode_Self_Hosted_MCP.md §3.3/§6).
COPY package.json package-lock.json* ./
RUN npm ci --omit=dev || npm install --omit=dev

COPY src ./src
COPY index.js ./

EXPOSE 8085

HEALTHCHECK --interval=30s --timeout=5s --retries=5 --start-period=10s \
  CMD wget -qO- http://localhost:8085/health | grep -q '"status":"ok"' || exit 1

CMD ["node", "index.js"]
