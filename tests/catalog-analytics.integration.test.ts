import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import argon2 from "argon2";
import { randomUUID } from "node:crypto";
import { playableFixtures } from "./helpers/playable-fixtures.js";

process.env.MONGO_DB = "resonance_catalog_analytics_" + process.pid;
const { collection, initDb, closeDb, db } = await import(
  "../apps/api/src/db.js"
);
const { aggregate } = await import("../apps/api/src/analytics.js");
const { createApp, recommendations } = await import("../apps/api/src/app.js");
const { listSongs } = await import("../apps/api/src/catalog.js");

describe.skipIf(process.env.INTEGRATION !== "1")(
  "reports and history use only the current playable catalog",
  () => {
    const now = new Date("2026-09-18");
    const data = playableFixtures(now);
    const [active, retired, fixture, missing] = data.songs;
    const userId = data.users[0].userId;
    let admin: ReturnType<typeof request.agent>;
    let listener: ReturnType<typeof request.agent>;
    let token = "";

    beforeAll(async () => {
      await initDb();
      data.users[0].passwordHash = await argon2.hash("ResonanceDemo!2026");
      data.users[1].passwordHash = data.users[0].passwordHash;
      retired.status = "retired";
      fixture.fixtureOnly = true;
      data.songs = data.songs.filter((s) => s.songId !== missing.songId);
      Object.assign(data.playlists[1], {
        ownerUserId: userId,
        visibility: "public",
        tracks: [active, retired, fixture, missing, active].map((song, i) => ({
          entryId: randomUUID(),
          songId: song.songId,
          position: i + 1,
          addedAt: now,
        })),
      });
      const template = data.playback_sessions[0];
      data.playback_sessions = [active, retired, fixture, missing].flatMap(
        (song, group) =>
          Array.from({ length: group === 0 ? 35 : 40 }, (_, i) => ({
            ...template,
            sessionId: randomUUID(),
            userId: group === 0 ? userId : data.users[1].userId,
            songId: song.songId,
            startedAt: new Date(
              +(group === 0 ? new Date("2026-08-01") : new Date("2026-09-01")) +
                i * 1000,
            ),
            playedSeconds: 100,
            durationSecSnapshot: 200,
            completionRatio: 0.5,
            endReason: "stopped",
            context: {
              type: "playlist",
              playlistId: data.playlists[1].playlistId,
            },
          })),
      );
      for (const [name, rows] of Object.entries(data))
        await collection(name).insertMany(rows);
      admin = request.agent(createApp());
      const init = await admin.get("/api/v1/auth/me");
      const login = await admin
        .post("/api/v1/auth/login")
        .set("X-CSRF-Token", init.body.csrfToken)
        .send({
          email: "admin@resonance.local",
          password: "ResonanceDemo!2026",
        });
      expect(login.status).toBe(200);
      token = login.body.csrfToken;
      listener = request.agent(createApp());
      const listenerInit = await listener.get("/api/v1/auth/me");
      const listenerLogin = await listener
        .post("/api/v1/auth/login")
        .set("X-CSRF-Token", listenerInit.body.csrfToken)
        .send({
          email: "listener@resonance.local",
          password: "ResonanceDemo!2026",
        });
      expect(listenerLogin.status).toBe(200);
    });

    afterAll(async () => {
      await db.dropDatabase();
      await closeDb();
    });

    it("excludes retired, fixture and missing songs before ranking Top songs", async () => {
      const catalog = await listSongs({ limit: 50 });
      const result = await admin.get("/api/v1/admin/analytics/A1");
      expect(result.status).toBe(200);
      expect(result.body.rows).toEqual([
        { _id: active.songId, name: active.title, plays: 35, listeners: 1 },
      ]);
      expect(
        catalog.items.some((s) => s.songId === result.body.rows[0]._id),
      ).toBe(true);
      expect(result.body.scope).toContain("Active playable catalog only");
    });

    it("uses the same eligible sessions for summaries, genres, playlists and listeners", async () => {
      const run = (id: string, listener = userId) =>
        aggregate(id, listener, new Date(0), now);
      const summary = await run("A2");
      expect(summary.rows[0]).toMatchObject({
        sessions: 35,
        playedSeconds: 3500,
        qualifiedPlays: 35,
        skips: 0,
      });
      expect((await run("A2", data.users[1].userId)).rows).toEqual([]);
      const genres = await run("A3");
      expect(genres.rows.reduce((n, r) => n + r.seconds, 0)).toBeCloseTo(3500);
      expect((await run("A4")).rows).toEqual([
        {
          _id: data.playlists[1].playlistId,
          name: data.playlists[1].name,
          sessions: 35,
          playedSeconds: 3500,
        },
      ]);
      expect((await run("A6")).rows).toEqual([
        { _id: "2026-08", listeners: 1 },
      ]);
    });

    it("calculates artist coverage from active non-fixture songs only", async () => {
      const { rows } = await aggregate("A5", userId);
      const expected = new Map<string, number>();
      for (const song of data.songs.filter(
        (s) => s.status === "active" && !s.fixtureOnly,
      ))
        for (const credit of song.artistCredits)
          expected.set(
            credit.artistId,
            (expected.get(credit.artistId) || 0) + 1,
          );
      expect(new Map(rows.map((r) => [r._id, r.creditedSongs]))).toEqual(
        expected,
      );
    });

    it("filters history before pagination and counts only playable sessions", async () => {
      const first = await admin.get("/api/v1/history");
      const second = await admin.get("/api/v1/history?page=2");
      expect(first.status).toBe(200);
      expect(second.status).toBe(200);
      expect(first.body.total).toBe(35);
      expect(second.body.total).toBe(35);
      expect(first.body.items).toHaveLength(30);
      expect(second.body.items).toHaveLength(5);
      const items = [...first.body.items, ...second.body.items];
      expect(new Set(items.map((s) => s.sessionId)).size).toBe(35);
      expect(items.every((s) => s.song.songId === active.songId)).toBe(true);
      expect(await collection("playback_sessions").countDocuments()).toBe(155);
    });

    it("hides unavailable songs from catalog lists, filters, detail URLs and availability", async () => {
      for (const agent of [admin, listener]) {
        const catalog = await agent.get(
          "/api/v1/songs?includeRetired=true&limit=50",
        );
        expect(catalog.status).toBe(200);
        expect(catalog.body.total).toBe(117);
        expect(
          catalog.body.items.every(
            (s: any) => s.status === "active" && !s.fixtureOnly,
          ),
        ).toBe(true);
        for (const song of [retired, fixture, missing]) {
          expect((await agent.get(`/api/v1/songs/${song.songId}`)).status).toBe(
            404,
          );
          const search = await agent.get(
            `/api/v1/songs?q=${encodeURIComponent(song.title)}&includeRetired=true`,
          );
          expect(
            search.body.items.some((s: any) => s.songId === song.songId),
          ).toBe(false);
        }
        expect((await agent.get(`/api/v1/songs/${active.songId}`)).status).toBe(
          200,
        );
        const available = await agent.get("/api/v1/songs/availability");
        expect(available.body.songIds).toHaveLength(117);
        expect(available.body.songIds).not.toEqual(
          expect.arrayContaining([retired.songId]),
        );
      }
    });

    it("filters playlist lists and details while preserving repeated active songs and duration", async () => {
      for (const agent of [admin, listener]) {
        const lists = await agent.get("/api/v1/playlists");
        expect(lists.status).toBe(200);
        const listed = lists.body.find(
          (p: any) => p.playlistId === data.playlists[1].playlistId,
        );
        const detail = await agent.get(
          `/api/v1/playlists/${listed.playlistId}`,
        );
        expect(detail.status).toBe(200);
        for (const playlist of [listed, detail.body]) {
          expect(playlist.tracks.map((t: any) => t.songId)).toEqual([
            active.songId,
            active.songId,
          ]);
          expect(playlist.tracks.map((t: any) => t.position)).toEqual([1, 2]);
          expect(playlist.tracks.map((t: any) => t.entryId)).toEqual([
            data.playlists[1].tracks[0].entryId,
            data.playlists[1].tracks[4].entryId,
          ]);
        }
        expect(detail.body.totalDuration).toBe(active.durationSec * 2);
        expect(
          detail.body.tracks.every(
            (t: any) => t.song.status === "active" && !t.unavailable,
          ),
        ).toBe(true);
      }
      expect(
        (
          await collection("playlists").findOne({
            playlistId: data.playlists[1].playlistId,
          })
        )?.tracks,
      ).toHaveLength(5);
    });

    it("keeps playlist editing working after hidden entries are removed", async () => {
      const created = await admin
        .post("/api/v1/playlists")
        .set("X-CSRF-Token", token)
        .send({ name: "Filtered editing", visibility: "private" });
      expect(created.status).toBe(201);
      const id = created.body.playlistId;
      try {
        await collection("playlists").updateOne(
          { playlistId: id },
          { $set: { tracks: data.playlists[1].tracks } },
        );
        const detail = await admin.get(`/api/v1/playlists/${id}`);
        const updated = await admin
          .put(`/api/v1/playlists/${id}`)
          .set("X-CSRF-Token", token)
          .send({
            ...detail.body,
            tracks: [detail.body.tracks[1]].map(
              ({ song, unavailable, ...t }: any) => ({ ...t, position: 1 }),
            ),
          });
        expect(updated.status).toBe(200);
        const saved = await admin.get(`/api/v1/playlists/${id}`);
        expect(saved.body.tracks).toHaveLength(1);
        expect(saved.body.tracks[0].entryId).toBe(
          data.playlists[1].tracks[4].entryId,
        );
        const invalid = await admin
          .put(`/api/v1/playlists/${id}`)
          .set("X-CSRF-Token", token)
          .send({
            ...saved.body,
            tracks: [
              {
                entryId: randomUUID(),
                songId: fixture.songId,
                position: 1,
                addedAt: now.toISOString(),
              },
            ],
          });
        expect(invalid.status).toBe(400);
      } finally {
        await collection("playlists").deleteOne({ playlistId: id });
      }
    });

    it("excludes unavailable songs from recommendations and personal listening endpoints", async () => {
      const ids = new Set(
        data.songs
          .filter((s) => s.status === "active" && !s.fixtureOnly)
          .map((s) => s.songId),
      );
      for (const optIn of [true, false]) {
        const result = await recommendations({
          ...data.users[1],
          privacy: { recommendationOptIn: optIn },
        });
        expect(result.items.length).toBeGreaterThan(0);
        expect(result.items.every((s: any) => ids.has(s.songId))).toBe(true);
      }
      const result = await listener.get("/api/v1/recommendations");
      expect(result.body.items.every((s: any) => ids.has(s.songId))).toBe(true);
      const summary = await admin.get("/api/v1/summary");
      expect(summary.body.rows[0]).toMatchObject({
        sessions: 35,
        playedSeconds: 3500,
      });
      expect((await listener.get("/api/v1/summary")).body.rows).toEqual([]);
      expect((await listener.get("/api/v1/history")).body.total).toBe(0);
    });

    it("rejects retired or fixture playback even when replaying an old session ID", async () => {
      for (const song of [retired, fixture, missing]) {
        const session = data.playback_sessions.find(
          (s) => s.songId === song.songId,
        )!;
        const result = await admin
          .post("/api/v1/playback")
          .set("X-CSRF-Token", token)
          .send({
            sessionId: session.sessionId,
            songId: song.songId,
            context: { type: "catalog" },
          });
        expect(result.status).toBe(400);
      }
    });

    it("updates reports immediately when a previously playable song is retired", async () => {
      await collection("songs").updateOne(
        { songId: active.songId },
        { $set: { status: "retired" } },
      );
      try {
        expect((await aggregate("A1", userId)).rows).toEqual([]);
        const history = await admin.get("/api/v1/history");
        expect(history.body.items).toEqual([]);
        expect(history.body.total).toBe(0);
        const playlist = await admin.get(
          `/api/v1/playlists/${data.playlists[1].playlistId}`,
        );
        expect(playlist.body.tracks).toEqual([]);
        expect(playlist.body.totalDuration).toBe(0);
        expect((await admin.get(`/api/v1/songs/${active.songId}`)).status).toBe(
          404,
        );
      } finally {
        await collection("songs").updateOne(
          { songId: active.songId },
          { $set: { status: "active" } },
        );
      }
    });
  },
);
