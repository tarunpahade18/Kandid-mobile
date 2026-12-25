# Build from the repository root: docker build -f apps/worker/Dockerfile .
FROM node:22-slim
WORKDIR /repo

COPY package.json package-lock.json ./
COPY apps/worker/package.json apps/worker/
COPY packages/db/package.json packages/db/
RUN npm ci --workspace=@swipe-jobs/worker --workspace=@swipe-jobs/db --include=dev

COPY apps/worker/tsconfig.json apps/worker/
COPY apps/worker/src/ apps/worker/src/
COPY packages/db/tsconfig.json packages/db/
COPY packages/db/src/ packages/db/src/

ENV NODE_ENV=production
RUN chown -R node:node /repo
USER node
CMD ["npm", "run", "start", "-w", "@swipe-jobs/worker"]