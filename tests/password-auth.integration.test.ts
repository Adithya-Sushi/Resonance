import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const enabled = process.env.INTEGRATION === "1";
const email = "sierra@example.test";
const original = "ForestTrail!2026";
const sent = async (dir: string) =>
  Promise.all(
    (await readdir(dir))
      .sort()
      .map((name) => readFile(path.join(dir, name), "utf8")),
  );

describe.skipIf(!enabled)("password security with MongoDB", () => {
  let mailbox: string;
  let app: ReturnType<typeof import("../apps/api/src/app.js").createApp>;
  let api: typeof import("../apps/api/src/app.js");
  let database: typeof import("../apps/api/src/db.js");
  let deliver: typeof import("../apps/api/src/auth-mail.js").deliverNextAuthEmail;

  beforeAll(async () => {
    mailbox = await mkdtemp(path.join(tmpdir(), "resonance-auth-"));
    process.env.MONGO_DB = "resonance_password_test_" + process.pid;
    process.env.AUTH_MAIL_DIR = mailbox;
    process.env.AUTH_TIME_ZONE = "Asia/Kolkata";
    process.env.SMTP_URL = "";
    api = await import("../apps/api/src/app.js");
    database = await import("../apps/api/src/db.js");
    ({ deliverNextAuthEmail: deliver } = await import(
      "../apps/api/src/auth-mail.js"
    ));
    await database.initDb();
  });

  beforeEach(async () => {
    await database.collection("users").deleteMany({});
    await database.collection("auth_mail").deleteMany({});
    await Promise.all(
      (await readdir(mailbox)).map((name) => rm(path.join(mailbox, name))),
    );
    app = api.createApp();
  });

  afterAll(async () => {
    await database?.db.dropDatabase();
    await database?.closeDb();
    if (mailbox) await rm(mailbox, { recursive: true });
  });

  async function browser() {
    const agent = request.agent(app);
    let { csrfToken } = (await agent.get("/api/v1/auth/me")).body;
    return {
      agent,
      async post(route: string, body: object) {
        const response = await agent
          .post("/api/v1/auth/" + route)
          .set("X-CSRF-Token", csrfToken)
          .send({ email, ...body });
        csrfToken = response.body.csrfToken ?? csrfToken;
        return response;
      },
    };
  }

  async function latestCode() {
    const messages = await sent(mailbox);
    const code = messages.at(-1)?.match(/Your code is ([0-9]{6})/)?.[1];
    expect(code).toBeDefined();
    return code!;
  }

  it("validates registration and creates a safe authenticated account", async () => {
    const session = await browser();
    for (const password of [
      "TooShort!3",
      "Forest Trail!2026",
      "Forest\tTrail!2026",
      "foresttrail!2026",
      "FORESTTRAIL!2026",
      "ForestTrail!none",
      "ForestTrail2026",
      "SIERRA!rocks2026",
    ]) {
      const response = await session.post("register", {
        password,
        displayName: "Sierra",
      });
      expect(response.status, password).toBe(400);
    }
    const response = await session.post("register", {
      password: original,
      displayName: "Sierra",
    });
    expect(response.status).toBe(201);
    expect(response.body.user).toMatchObject({ emailNormalized: email });
    expect(response.body.user).not.toHaveProperty("passwordHash");
    expect(response.body.user).not.toHaveProperty("security");
    expect((await session.agent.get("/api/v1/auth/me")).body.user.userId).toBe(
      response.body.user.userId,
    );
  });

  it("counts concurrent failures, sends every alert, and unlocks at local midnight", async () => {
    const session = await browser();
    expect(
      (
        await session.post("register", {
          password: original,
          displayName: "Sierra",
        })
      ).status,
    ).toBe(201);
    expect((await session.post("login", { password: "bad" })).status).toBe(401);
    expect((await session.post("login", { password: original })).status).toBe(
      200,
    );
    const failures = await Promise.all(
      ["a", "b", "c"].map((password) => session.post("login", { password })),
    );
    expect(failures.map((response) => response.status).sort()).toEqual([
      401, 401, 423,
    ]);
    expect(
      (await session.post("login", { password: original })).body.code,
    ).toBe("ACCOUNT_LOCKED");

    const user = await database
      .collection("users")
      .findOne({ emailNormalized: email });
    const lock = user?.security.lockedUntil as Date;
    const localTime = new Intl.DateTimeFormat("en-GB", {
      timeZone: "Asia/Kolkata",
      hour: "2-digit",
      minute: "2-digit",
    });
    expect(localTime.format(lock)).toBe("00:00");
    expect(+lock).toBeGreaterThan(Date.now());
    expect(+lock - Date.now()).toBeLessThanOrEqual(86400000);
    while (await deliver()) {}
    expect(await sent(mailbox)).toHaveLength(5);
    expect(
      (await sent(mailbox)).every(
        (message) =>
          message.includes("To: " + email) &&
          message.includes("Unsuccessful Resonance sign-in"),
      ),
    ).toBe(true);

    await database.collection("users").updateOne(
      { emailNormalized: email },
      {
        $set: { "security.lockedUntil": new Date(Date.now() - 1000) },
      },
    );
    expect((await session.post("login", { password: "wrong" })).status).toBe(
      401,
    );
    expect((await session.post("login", { password: original })).status).toBe(
      200,
    );
  });

  it("expires legacy passwords, emails a one-time code, and rejects the last five passwords", async () => {
    const session = await browser();
    expect(
      (
        await session.post("register", {
          password: original,
          displayName: "Sierra",
        })
      ).status,
    ).toBe(201);
    await database.collection("users").updateOne(
      { emailNormalized: email },
      {
        $unset: { security: "" },
        $set: { createdAt: new Date(Date.now() - 90 * 86400000) },
      },
    );
    expect((await session.agent.get("/api/v1/auth/me")).body.user).toBeNull();
    expect(
      (await session.post("login", { password: original })).body.code,
    ).toBe("PASSWORD_EXPIRED");
    expect(
      (await session.post("forgot-password", { email: "unknown@example.test" }))
        .status,
    ).toBe(202);
    expect(
      await database
        .collection("auth_mail")
        .countDocuments({ kind: "password-reset" }),
    ).toBe(0);

    const passwords = [
      original,
      ...Array.from({ length: 5 }, (_, i) => `SummerHills!${2030 + i}`),
    ];
    for (let index = 1; index < passwords.length; index++) {
      expect((await session.post("forgot-password", {})).status).toBe(202);
      while (await deliver()) {}
      const code = await latestCode();
      if (index === 1) {
        const wrongCode = code === "123456" ? "123457" : "123456";
        expect(
          (
            await session.post("reset-password", {
              code: wrongCode,
              password: passwords[index],
            })
          ).status,
        ).toBe(400);
        expect(
          (await session.post("reset-password", { code, password: "Short!12" }))
            .status,
        ).toBe(400);
      }
      if (index === 5) {
        for (const password of passwords.slice(0, index))
          expect(
            (await session.post("reset-password", { code, password })).body
              .error,
          ).toContain("last five passwords");
      }
      expect(
        (
          await session.post("reset-password", {
            code,
            password: passwords[index],
          })
        ).status,
      ).toBe(200);
      if (index === 1)
        expect(
          (
            await session.post("reset-password", {
              code,
              password: passwords[2],
            })
          ).status,
        ).toBe(400);
    }
    expect((await session.post("forgot-password", {})).status).toBe(202);
    while (await deliver()) {}
    expect(
      (
        await session.post("reset-password", {
          code: await latestCode(),
          password: original,
        })
      ).status,
    ).toBe(200);
    expect((await session.post("login", { password: original })).status).toBe(
      200,
    );
  });

  it("ends other sessions on reset and limits expired codes and guesses", async () => {
    const session = await browser();
    expect(
      (
        await session.post("register", {
          password: original,
          displayName: "Sierra",
        })
      ).status,
    ).toBe(201);
    const recovery = await browser();
    const password = "AnotherTrail!2027";
    expect((await recovery.post("forgot-password", {})).status).toBe(202);
    expect(await deliver()).toBe(true);
    const oldCode = await latestCode();
    await database.collection("users").updateOne(
      { emailNormalized: email },
      {
        $set: {
          "security.passwordReset.createdAt": new Date(Date.now() - 700000),
          "security.passwordReset.expiresAt": new Date(Date.now() - 1000),
        },
      },
    );
    expect(
      (await recovery.post("reset-password", { code: oldCode, password }))
        .status,
    ).toBe(400);
    expect((await recovery.post("forgot-password", {})).status).toBe(202);
    expect(await deliver()).toBe(true);
    const code = await latestCode();
    const wrongCode = code === "123456" ? "123457" : "123456";
    for (let i = 0; i < 5; i++)
      expect(
        (await recovery.post("reset-password", { code: wrongCode, password }))
          .status,
      ).toBe(400);
    expect(
      (await recovery.post("reset-password", { code, password })).status,
    ).toBe(400);

    await database.collection("users").updateOne(
      { emailNormalized: email },
      {
        $set: {
          "security.passwordReset.createdAt": new Date(Date.now() - 61000),
        },
      },
    );
    expect((await recovery.post("forgot-password", {})).status).toBe(202);
    expect(await deliver()).toBe(true);
    expect(
      (
        await recovery.post("reset-password", {
          code: await latestCode(),
          password,
        })
      ).status,
    ).toBe(200);
    expect((await session.agent.get("/api/v1/auth/me")).body.user).toBeNull();
    expect((await recovery.post("login", { password })).status).toBe(200);
  });
});
