FROM node:22-bookworm
WORKDIR /app
RUN apt-get update && apt-get install -y ffmpeg python3-pip fonts-liberation fonts-dejavu-core && pip install --break-system-packages -U "yt-dlp[default]"
COPY package.json ./
RUN npm install --omit=dev
COPY . .
CMD ["node", "index.js"]
