FROM node:24-alpine

WORKDIR /app

COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/tsconfig.json ./packages/shared/
COPY apps/worker/package.json apps/worker/tsconfig.json ./apps/worker/
COPY apps/server/package.json apps/server/tsconfig.json ./apps/server/
COPY apps/web/package.json ./apps/web/

RUN npm ci --ignore-scripts

COPY packages/shared ./packages/shared
COPY apps/worker ./apps/worker
COPY apps/server ./apps/server

RUN npm run build --workspace=packages/shared && npm run build --workspace=apps/worker && npm run build --workspace=apps/server

EXPOSE 4000
CMD ["npm", "run", "start", "--workspace=apps/server"]
