FROM node:24-alpine
WORKDIR /app
COPY package.json ./
COPY server ./server
COPY web ./web
COPY scripts ./scripts
ENV NODE_ENV=production PORT=8080 DATA_DIR=/app/data
EXPOSE 8080
# Map libraries are served from our own server (no runtime dependency on a third-party CDN). npm checks each package's
# integrity. If the registry is unreachable the build still succeeds and the app falls back to the CDN.
RUN mkdir -p /tmp/vendor /app/web/vendor/leaflet && cd /tmp/vendor && npm init -y >/dev/null \
 && npm install --no-audit --no-fund --omit=dev maplibre-gl@5.24.0 jsqr@1.4.0 leaflet@1.9.4 @mapbox/mapbox-gl-rtl-text@0.3.0 >/dev/null \
 && cp node_modules/maplibre-gl/dist/maplibre-gl.js node_modules/maplibre-gl/dist/maplibre-gl.css /app/web/vendor/ \
 && cp node_modules/@mapbox/mapbox-gl-rtl-text/dist/mapbox-gl-rtl-text.js /app/web/vendor/ \
 && cp -r node_modules/leaflet/dist/. /app/web/vendor/leaflet/ \
 && cp node_modules/jsqr/dist/jsQR.js /app/web/vendor/ \
 && echo "vendor ok: $(ls /app/web/vendor | tr '\n' ' ')" \
 || echo "vendor install failed - maps will load from the CDN"; rm -rf /tmp/vendor
RUN mkdir -p /app/data
CMD ["node", "--disable-warning=ExperimentalWarning", "server/index.js"]
