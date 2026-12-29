const http = require("node:http");

const message = process.env.MESSAGE || "Ajoute une variable MESSAGE dans Skiff.";

http
  .createServer((req, res) => {
    res.setHeader("content-type", "text/plain; charset=utf-8");
    res.end(`Bonjour depuis Node.js.\n${message}\n`);
  })
  .listen(process.env.PORT || 3000, "0.0.0.0", () => console.log("prêt"));
