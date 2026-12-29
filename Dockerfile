FROM node:22-bookworm-slim AS bundle
WORKDIR /build
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY src ./src
COPY generated/blasto/host.mjs generated/blasto/program.wasm ./generated/blasto/
# The MySQL driver is CommonJS and needs require inside the ESM bundle.
RUN npx --yes esbuild@0.25.12 src/server.ts --bundle --platform=node --conditions=pulse-bundle --loader:.wasm=binary --target=node22 --format=esm --minify --legal-comments=none --banner:js="import{createRequire}from'node:module';const require=createRequire(import.meta.url);" --outfile=pulse.mjs

FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends postgresql-client ca-certificates \
    && rm -rf /var/lib/apt/lists/* && install -d -o node -g node /data
WORKDIR /app
COPY --from=bundle /build/pulse.mjs ./
ENV HOST=0.0.0.0 PORT=8080 SQLITE_PATH=/data/pulse.sqlite OBJECT_STORAGE_PATH=/data/objects
USER node
EXPOSE 8080
CMD ["node", "pulse.mjs"]
