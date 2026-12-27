# A copy of Agent Pool to develop with, apart from the app installed on this computer. See docs/development.md.
FROM node:22-slim

# socat: see CMD. ps and curl: the app and its hooks call them. git, python3 and unzip: some tests use them.
RUN apt-get update && apt-get install -y --no-install-recommends socat procps curl git python3 unzip \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json package-lock.json ./
# Without install scripts, which would fetch the desktop tooling's binaries.
RUN npm ci --ignore-scripts
COPY . .
# A checkout on Windows may have CRLF, and a script whose first line ends in it does not run.
RUN grep -rlI --exclude-dir=node_modules "$(printf '\r')" . | xargs -r sed -i 's/\r$//'

ENV AP_DATA_DIR=/data UI_PORT=4800 TC_PORT=3470
RUN mkdir /data && chown node:node /data
USER node

# The page and the proxy listen on 127.0.0.1 only, which Docker cannot publish. socat passes on what arrives at the
# address of the container, so the app itself opens nothing more than it does elsewhere.
CMD ["sh", "-c", "ip=$(hostname -i); for p in $UI_PORT $TC_PORT; do socat TCP-LISTEN:$p,bind=$ip,fork,reuseaddr TCP:127.0.0.1:$p & done; exec node src/server/server.mjs"]
