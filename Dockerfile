# The image holds the browser build that matches the pinned Playwright version.
FROM mcr.microsoft.com/playwright:v1.63.0-noble
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY bin ./bin
COPY src ./src
RUN mkdir -p /data && chown pwuser /data
USER pwuser
ENV NODE_ENV=production HOST=0.0.0.0 PORT=4747 TWINFRAME_OUT=/data TWINFRAME_BLOCK_PRIVATE=1 TWINFRAME_COPY_PORTS=4750-4759
EXPOSE 4747 4750-4759
VOLUME /data
HEALTHCHECK --interval=30s --timeout=5s CMD ["node", "-e", "fetch('http://127.0.0.1:'+process.env.PORT+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "src/server.js"]
