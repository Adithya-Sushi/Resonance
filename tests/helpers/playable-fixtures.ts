import { seedData } from "../../apps/api/src/seed-data.js";

/** Deterministic catalog for query tests, eligible under the listening rules. */
export function playableFixtures(now = new Date("2026-09-18")) {
  const data = seedData(true, "non-login-fixture", now);
  return {
    ...data,
    songs: data.songs.map((song, i) => ({
      ...song,
      fixtureOnly: false,
      media: { provider: "youtube", videoId: String(i).padStart(11, "0") },
    })),
  };
}
