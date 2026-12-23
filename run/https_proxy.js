// XinXinXR - HTTPS 反向代理（8443 -> 127.0.0.1:6006）
// 目的：浏览器仅在 https/localhost 下开放摄像头 API，局域网访问者需经此代理。
// 零第三方依赖：仅用内置 Node（runtime\node\node.exe）的 https/http 模块。
// SSE 流式聊天：upstream.pipe(res) 逐块透传，不缓冲，天然支持流式响应。
const fs = require("fs");
const http = require("http");
const https = require("https");
const path = require("path");

const LISTEN_PORT = 8443;
const UPSTREAM = { host: "127.0.0.1", port: 6006 };
const CERT_DIR = path.join(__dirname, "cert");

const tlsOptions = {
  key: fs.readFileSync(path.join(CERT_DIR, "server.key")),
  cert: fs.readFileSync(path.join(CERT_DIR, "server.crt")),
};

const server = https.createServer(tlsOptions, (req, res) => {
  const proxyReq = http.request(
    {
      host: UPSTREAM.host,
      port: UPSTREAM.port,
      path: req.url,
      method: req.method,
      // host 头改写为上游地址，避免 Next 依据外部 host 生成错误的资源前缀
      headers: { ...req.headers, host: `${UPSTREAM.host}:${UPSTREAM.port}` },
    },
    (upstream) => {
      res.writeHead(upstream.statusCode, upstream.headers);
      upstream.pipe(res);
    }
  );
  proxyReq.on("error", (err) => {
    if (!res.headersSent) res.writeHead(502, { "Content-Type": "text/plain; charset=utf-8" });
    res.end(`Bad gateway: ${err.message}`);
  });
  req.pipe(proxyReq);
});

server.listen(LISTEN_PORT, "0.0.0.0", () => {
  console.log(`[OK] HTTPS proxy listening on :${LISTEN_PORT} -> http://${UPSTREAM.host}:${UPSTREAM.port}`);
});
