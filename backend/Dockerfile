FROM node:20-slim AS frontend-builder
ARG FRONTEND_BUST=1
WORKDIR /frontend
COPY frontend/package.json frontend/package-lock.json* ./
RUN npm install
COPY frontend/ .
RUN npx vite build --outDir /out --emptyOutDir

FROM python:3.12-slim
# Deno: the JavaScript runtime yt-dlp uses to solve YouTube's player challenges
# (admin → 題庫 → 從 YouTube 下載音檔).
COPY --from=denoland/deno:bin-2.5.6 /deno /usr/local/bin/deno
# ffmpeg (static build): yt-dlp uses it to turn YouTube's fragmented m4a into
# a normal m4a, and so does games/sing_guess/audiofix.py for uploads. Without
# it, Apple devices see each song as twice as long (minutes of silence at the end).
COPY --from=mwader/static-ffmpeg:7.1 /ffmpeg /usr/local/bin/ffmpeg
WORKDIR /app
COPY backend/requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY backend/ .
COPY --from=frontend-builder /out ./static

# Render injects $PORT; default to 8000 for docker-compose.
ENV PORT=8000
EXPOSE 8000
CMD ["sh", "-c", "uvicorn main:app --host 0.0.0.0 --port ${PORT} --proxy-headers --forwarded-allow-ips='*'"]
