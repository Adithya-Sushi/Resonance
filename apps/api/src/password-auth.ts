import argon2 from "argon2";
import { randomUUID, timingSafeEqual } from "node:crypto";
import type { User } from "@resonance/shared";
import { config } from "./config.js";
import { db, transaction } from "./db.js";
import { HttpError } from "./errors.js";
import { queueAuthEmail, resetCode } from "./auth-mail.js";

const passwordLifetime = 90 * 24 * 60 * 60 * 1000;
const loginAttemptLimit = 3;
const resetLifetime = 10 * 60 * 1000;
const resetCooldown = 60 * 1000;
const resetAttemptLimit = 5;
const previousPasswordCount = 5;

type Account = User & {
  status: string;
  createdAt: Date;
  passwordHash: string;
  security?: {
    passwordChangedAt?: Date;
    passwordVersion?: number;
    passwordHistory?: string[];
    loginFailures?: number;
    lockedUntil?: Date;
    passwordReset?: {
      id: string;
      createdAt: Date;
      expiresAt: Date;
      attempts: number;
    };
  };
};

export const accounts = db.collection<Account>("users");

export const hashPassword = (password: string) =>
  argon2.hash(password, { type: argon2.argon2id });

export function passwordExpired(user: Account, now = new Date()) {
  const changedAt = user.security?.passwordChangedAt ?? user.createdAt;
  return !changedAt || now.getTime() - changedAt.getTime() >= passwordLifetime;
}

export async function checkLogin(email: string, password: string) {
  const invalidCredentials = new HttpError(401, "Incorrect email or password");
  const result = await transaction(async (session) => {
    const user = await accounts.findOne(
      { emailNormalized: email, status: "active" },
      { session },
    );
    if (!user) return invalidCredentials;

    const now = new Date();
    const lock = user.security?.lockedUntil;
    let lockedUntil = lock && lock > now ? lock : undefined;
    if (!lockedUntil) {
      const valid =
        password.length <= 256 &&
        (await argon2.verify(user.passwordHash, password));
      if (valid && !passwordExpired(user, now)) {
        if (user.security?.loginFailures || lock)
          await accounts.updateOne(
            { _id: user._id },
            {
              $unset: {
                "security.loginFailures": "",
                "security.lockedUntil": "",
              },
            },
            { session },
          );
        return user;
      }
      if (valid) {
        await queueAuthEmail(
          session,
          { kind: "login-failure", recipient: email },
          now,
        );
        return new HttpError(
          403,
          "Your password has expired. Reset it to sign in.",
          "PASSWORD_EXPIRED",
        );
      }

      const failures = (lock ? 0 : (user.security?.loginFailures ?? 0)) + 1;
      if (failures >= loginAttemptLimit) {
        const updated = await accounts.findOneAndUpdate(
          { _id: user._id },
          [
            {
              $set: {
                "security.loginFailures": failures,
                "security.lockedUntil": {
                  $dateAdd: {
                    startDate: {
                      $dateTrunc: {
                        date: now,
                        unit: "day",
                        timezone: config.authTimeZone,
                      },
                    },
                    unit: "day",
                    amount: 1,
                    timezone: config.authTimeZone,
                  },
                },
              },
            },
          ],
          { session, returnDocument: "after" },
        );
        lockedUntil = updated?.security?.lockedUntil;
      } else {
        await accounts.updateOne(
          { _id: user._id },
          {
            $set: { "security.loginFailures": failures },
            $unset: { "security.lockedUntil": "" },
          },
          { session },
        );
      }
    }

    await queueAuthEmail(
      session,
      { kind: "login-failure", recipient: email, lockedUntil },
      now,
    );
    return lockedUntil
      ? new HttpError(
          423,
          `Account locked until midnight (${config.authTimeZone}).`,
          "ACCOUNT_LOCKED",
        )
      : invalidCredentials;
  });
  if (result instanceof HttpError) throw result;
  return result;
}

export async function requestPasswordReset(email: string) {
  await transaction(async (session) => {
    const user = await accounts.findOne(
      { emailNormalized: email, status: "active" },
      { session },
    );
    if (!user) return;
    const now = new Date();
    const current = user.security?.passwordReset;
    if (current && now.getTime() - current.createdAt.getTime() < resetCooldown)
      return;

    const challenge = {
      id: randomUUID(),
      createdAt: now,
      expiresAt: new Date(now.getTime() + resetLifetime),
      attempts: 0,
    };
    await accounts.updateOne(
      { _id: user._id },
      { $set: { "security.passwordReset": challenge } },
      { session },
    );
    await queueAuthEmail(
      session,
      {
        kind: "password-reset",
        recipient: email,
        challengeId: challenge.id,
        expiresAt: challenge.expiresAt,
      },
      now,
    );
  });
}

export async function completePasswordReset(
  email: string,
  code: string,
  password: string,
) {
  const invalidCode = new HttpError(
    400,
    "The code is invalid or has expired. Request a new code if needed.",
  );
  const result = await transaction(async (session) => {
    const user = await accounts.findOne(
      { emailNormalized: email, status: "active" },
      { session },
    );
    const challenge = user?.security?.passwordReset;
    if (
      !user ||
      !challenge ||
      challenge.expiresAt <= new Date() ||
      challenge.attempts >= resetAttemptLimit
    )
      return invalidCode;

    if (
      !timingSafeEqual(Buffer.from(code), Buffer.from(resetCode(challenge.id)))
    ) {
      await accounts.updateOne(
        { _id: user._id },
        { $inc: { "security.passwordReset.attempts": 1 } },
        { session },
      );
      return invalidCode;
    }

    const recentHashes = [
      user.passwordHash,
      ...(user.security?.passwordHistory ?? []),
    ].slice(0, previousPasswordCount);
    for (const hash of recentHashes)
      if (await argon2.verify(hash, password))
        return new HttpError(
          400,
          "Choose a password you have not used as one of your last five passwords.",
        );

    const passwordHash = await hashPassword(password);
    const now = new Date();
    if (challenge.expiresAt <= now) return invalidCode;
    await accounts.updateOne(
      { _id: user._id },
      {
        $set: {
          passwordHash,
          "security.passwordChangedAt": now,
          "security.passwordHistory": recentHashes.slice(
            0,
            previousPasswordCount - 1,
          ),
        },
        $inc: { "security.passwordVersion": 1 },
        $unset: { "security.passwordReset": "", "security.loginFailures": "" },
      },
      { session },
    );
    return null;
  });
  if (result) throw result;
}
