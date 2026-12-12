import { createApp } from "./app.js";
import { config } from "./config.js";
import { mongo, initDb, closeDb } from "./db.js";
import { startAuthMailDelivery } from "./auth-mail.js";
new Intl.DateTimeFormat("en", { timeZone: config.authTimeZone });
await mongo.connect();
await initDb();
const stopMail = startAuthMailDelivery();
const server = createApp().listen(config.port, () =>
  console.log(`Resonance API http://localhost:${config.port}`),
);
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, () =>
    server.close(async () => {
      await stopMail();
      await closeDb();
      process.exit(0);
    }),
  );
