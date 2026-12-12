import { createHmac } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { ClientSession } from "mongodb";
import nodemailer from "nodemailer";
import { config } from "./config.js";
import { collection, db } from "./db.js";

type AuthEmail = { recipient: string } & (
  | { kind: "login-failure"; lockedUntil?: Date }
  | { kind: "password-reset"; challengeId: string }
);
const mail = db.collection<
  AuthEmail & {
    expiresAt: Date;
    createdAt: Date;
    nextAttemptAt: Date;
    attempts: number;
  }
>("auth_mail");

export function resetCode(challengeId: string) {
  const digest = createHmac("sha256", config.secret)
    .update("password-reset:" + challengeId)
    .digest();
  return (digest.readUInt32BE() % 1000000).toString().padStart(6, "0");
}

export async function queueAuthEmail(
  session: ClientSession,
  email: AuthEmail & { expiresAt?: Date },
  now: Date,
) {
  await mail.insertOne(
    {
      ...email,
      expiresAt: email.expiresAt ?? new Date(now.getTime() + 7 * 86400000),
      createdAt: now,
      nextAttemptAt: now,
      attempts: 0,
    },
    { session, ignoreUndefined: true },
  );
}

const localTransport = nodemailer.createTransport({
  streamTransport: true,
  buffer: true,
});
const smtp = config.smtpUrl
  ? nodemailer.createTransport({
      url: config.smtpUrl,
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 20000,
    })
  : null;

export async function deliverNextAuthEmail() {
  const now = new Date();
  const lease = new Date(now.getTime() + 120000);
  const message = await mail.findOneAndUpdate(
    { nextAttemptAt: { $lte: now }, expiresAt: { $gt: now } },
    { $set: { nextAttemptAt: lease }, $inc: { attempts: 1 } },
    { sort: { nextAttemptAt: 1 }, returnDocument: "after" },
  );
  if (!message) return false;

  const claimed = { _id: message._id, nextAttemptAt: lease };
  try {
    let subject: string;
    let text: string;
    if (message.kind === "password-reset") {
      const active = await collection("users").findOne(
        {
          emailNormalized: message.recipient,
          status: "active",
          "security.passwordReset.id": message.challengeId,
          "security.passwordReset.expiresAt": { $gt: new Date() },
        },
        { projection: { _id: 1 } },
      );
      if (!active) {
        await mail.deleteOne(claimed);
        return true;
      }
      subject = "Your Resonance password reset code";
      text = `Your code is ${resetCode(message.challengeId)}. It is valid for 10 minutes from your request and can be used once. If you did not request a reset, you can ignore this email.`;
    } else {
      subject = "Unsuccessful Resonance sign-in";
      text = `A sign-in attempt on your Resonance account was unsuccessful at ${message.createdAt.toISOString()}.\n`;
      if (message.lockedUntil && message.lockedUntil > message.createdAt)
        text += `Your account is locked until midnight (${config.authTimeZone}).\n`;
      text +=
        "If you did not make this attempt, use Forgot password in Resonance to reset your password.";
    }
    const options = {
      from: config.authMailFrom,
      to: message.recipient,
      messageId: `<${message._id}@resonance.local>`,
      subject,
      text,
    };
    // The seeded .local demo accounts use the local mailbox when available.
    if (
      smtp &&
      (!config.authMailDir || !message.recipient.endsWith("@resonance.local"))
    ) {
      await smtp.sendMail(options);
    } else {
      const generated = await localTransport.sendMail(options);
      await mkdir(config.authMailDir, { recursive: true, mode: 0o700 });
      await writeFile(
        path.join(config.authMailDir, `${message._id}.eml`),
        generated.message,
        { mode: 0o600 },
      );
    }
    await mail.deleteOne(claimed);
  } catch (error) {
    const delay = Math.min(2 ** message.attempts * 1000, 60000);
    await mail.updateOne(claimed, {
      $set: { nextAttemptAt: new Date(Date.now() + delay) },
    });
    // Provider errors can contain recipient addresses. Log only the error code.
    console.error(
      "Auth email delivery failed; will retry",
      (error as { code?: string }).code ?? "",
    );
  }
  return true;
}

export function startAuthMailDelivery() {
  if (!smtp && !config.authMailDir)
    throw new Error(
      "Set SMTP_URL or AUTH_MAIL_DIR to enable account email delivery",
    );
  let active = true;
  let timer: NodeJS.Timeout | undefined;
  let delivery: Promise<void>;
  const poll = () => {
    delivery = (async () => {
      try {
        for (let i = 0; active && i < 10; i++)
          if (!(await deliverNextAuthEmail())) break;
      } catch {
        console.error("Could not process the auth email queue; will retry");
      }
      if (active) timer = setTimeout(poll, 1000).unref();
    })();
  };
  poll();
  return async () => {
    active = false;
    clearTimeout(timer);
    await delivery;
  };
}
