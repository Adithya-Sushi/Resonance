/** The same eligibility rule used by the application's listening catalog. */
export const playableSongFilter = {
  status: "active",
  fixtureOnly: { $ne: true },
};

export function isPlayableSong(song: {
  status?: string;
  fixtureOnly?: boolean;
}) {
  return song.status === "active" && song.fixtureOnly !== true;
}

/** Join current catalog data before counting or paginating listening sessions. */
export function playableSessionStages() {
  return [
    {
      $lookup: {
        from: "songs",
        localField: "songId",
        foreignField: "songId",
        as: "song",
      },
    },
    { $unwind: "$song" },
    {
      $match: {
        "song.status": playableSongFilter.status,
        "song.fixtureOnly": playableSongFilter.fixtureOnly,
      },
    },
  ];
}
