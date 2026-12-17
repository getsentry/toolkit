import http from "node:http";

// A fake carrier API. ZX-90514 is having a bad day.
async function handle(req, res) {
  const id = req.url.split("/").pop();
  await new Promise((r) => setTimeout(r, 180 + Math.random() * 120));
  if (id === "ZX-90514") return res.writeHead(503).end("upstream timeout");
  res.writeHead(200, { "content-type": "application/json" }).end(
    JSON.stringify({
      status: "Out for delivery",
      location: "Oakland, CA",
      eta: "today by 8pm",
    }),
  );
}

http
  .createServer((req, res) => void handle(req, res))
  .listen(Number(process.env.CARRIER_PORT ?? 4000));
