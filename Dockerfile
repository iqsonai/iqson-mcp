# IQ Son MCP server (stdio). https://www.npmjs.com/package/iqson-mcp
FROM node:22-alpine
ARG IQSON_MCP_VERSION=1.0.2
LABEL org.opencontainers.image.title="IQ Son MCP server" \
      org.opencontainers.image.description="MCP server for IQ Son: ask IQ Son models, hand coding tasks to the IQ Son Coder agent, check your wallet." \
      org.opencontainers.image.url="https://iqson.ai/developer" \
      org.opencontainers.image.source="https://github.com/iqsonai/iqson-mcp" \
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.version="${IQSON_MCP_VERSION}"
RUN npm install -g --omit=dev iqson-mcp@${IQSON_MCP_VERSION} && npm cache clean --force
USER node
WORKDIR /home/node
ENTRYPOINT ["iqson-mcp"]
