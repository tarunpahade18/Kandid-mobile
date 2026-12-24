# Kandid API — Express + BullMQ producer. Build from repo root:
#   docker build -f apps/api/Dockerfile .
FROM node:22-slim
WORKDIR /repo
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY packages/db/package.json packages/db/
COPY packages/shared/package.json packages/shared/
RUN npm install --workspace=@swipe-jobs/api --include-workspace-root=false 2>/dev/null \
    || npm install
COPY apps/api apps/api
COPY packages packages
ENV PORT=4000 NODE_ENV=production
EXPOSE 4000
CMD ["npm", "run", "start", "-w", "@swipe-jobs/api"]
