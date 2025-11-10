FROM node:22.12-alpine

WORKDIR /app

COPY . .

RUN npm install

RUN npm run compile

EXPOSE 8080

CMD ["npm", "start", "8080", "boards/ab.txt"]
