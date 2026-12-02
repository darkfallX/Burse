# The public demo: the Burse server as one long-running process (it queues the agent's Diana
# transactions one at a time and appends its signed journal, so it must not be split up).
# Runs on a Hugging Face Docker Space; keys come from the host's secrets, never from this file.
FROM node:22.13-slim
ENV NODE_ENV=production PORT=7860
WORKDIR /app
COPY --chown=node:node package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --chown=node:node . .
RUN mkdir -p .data && chown -R node:node /app
USER node
EXPOSE 7860
CMD ["node", "server/index.mjs"]
