# Build stage
FROM node:22-alpine AS builder
WORKDIR /app

# Install dependencies needed for Prisma/Native builds and Next.js SWC
RUN apk add --no-cache openssl libc6-compat

COPY package*.json ./
RUN npm install --legacy-peer-deps && rm -rf /root/.npm

COPY . .

# Generate Prisma Client
RUN npx prisma generate

# Build the application and prune devDependencies for a slim production runtime
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm run build \
  && npm prune --omit=dev --legacy-peer-deps \
  && ./node_modules/.bin/prisma generate \
  && rm -rf /root/.npm

# Production stage
FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1

# Install openssl for Prisma and libc6-compat for Next.js/Prisma binaries
RUN apk add --no-cache openssl libc6-compat

COPY --from=builder /app/public ./public
COPY --from=builder /app/.next/standalone ./
COPY --from=builder /app/.next/static ./.next/static

# Copy pruned production node_modules (keeps Prisma CLI/engines & runtime deps without devDependencies)
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/prisma ./prisma
COPY --from=builder /app/prisma.config.js ./
COPY --from=builder /app/package.json ./

# Copy and setup startup script
COPY start.sh ./
RUN sed -i 's/\r$//' start.sh && chmod +x start.sh && mkdir -p /app/data/uploads && rm -rf /root/.npm

EXPOSE 3000
CMD ["./start.sh"]
