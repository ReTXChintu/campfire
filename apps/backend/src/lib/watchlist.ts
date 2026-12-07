import { getDb } from "./mongodb";
import { titleCard, type ExploreItem, type TmdbType } from "./explore";
import { libraryMatches } from "./tmdbSearch";

/**
 * My list: films and series a viewer saved to watch later, in the library or not. Kept by TMDb id
 * like their opinions (lib/opinions.ts), so a title stays on the list when its file is replaced.
 * Each entry keeps the title's card (name, poster, year…) from when it was saved, so reading the
 * list never waits on TMDb; a card that couldn't be had then is filled in on a later read.
 */
type Card = Omit<ExploreItem, "inLibrary">;

type SavedDoc = {
  _id: string; // `${userId}|${type}:${id}`
  userId: string;
  type: TmdbType;
  id: string;
  savedAt: Date;
  card: Card | null;
  /** Set once its arrival in the library has been dealt with (lib/airings.ts): true from the
   * start for a title already there when saved, so only a later arrival is news. */
  arrivalChecked?: boolean;
};

const MAX_SAVED = 500;

async function collection() {
  return (await getDb()).collection<SavedDoc>("watchlist");
}

export async function ensureIndexes(): Promise<void> {
  await (await collection()).createIndex({ userId: 1, savedAt: -1 });
}

const docId = (userId: string, type: TmdbType, id: string) => `${userId}|${type}:${id}`;

/** Saves a title, or takes it off the list. False when the list is full. */
export async function setSaved(userId: string, type: TmdbType, id: string, saved: boolean): Promise<boolean> {
  const col = await collection();
  const _id = docId(userId, type, id);
  if (!saved) {
    await col.deleteOne({ _id });
    return true;
  }
  if (!(await col.findOne({ _id })) && (await col.countDocuments({ userId })) >= MAX_SAVED) return false;
  const [card, library] = await Promise.all([
    titleCard(type, id).catch(() => null),
    libraryMatches([{ tmdbType: type, tmdbId: id }]),
  ]);
  await col.updateOne(
    { _id },
    {
      $set: card ? { card } : {},
      $setOnInsert: {
        userId,
        type,
        id,
        savedAt: new Date(),
        arrivalChecked: library.has(`${type}:${id}`),
        ...(card ? {} : { card: null }),
      },
    },
    { upsert: true },
  );
  return true;
}

/** The titles on a viewer's list ("movie:603"), for anything that only needs to know which. */
export async function savedKeys(userId: string): Promise<Set<string>> {
  const docs = await (await collection()).find({ userId }, { projection: { type: 1, id: 1 } }).toArray();
  return new Set(docs.map((d) => `${d.type}:${d.id}`));
}

/** The list, newest first, each title saying whether it's in the library. */
export async function listSaved(userId: string): Promise<(ExploreItem & { savedAt: string })[]> {
  const col = await collection();
  const docs = await col.find({ userId }).sort({ savedAt: -1 }).limit(MAX_SAVED).toArray();
  // Cards TMDb didn't give when the title was saved: asked for again, a few at a time.
  await Promise.all(
    docs
      .filter((d) => !d.card)
      .slice(0, 6)
      .map(async (d) => {
        d.card = await titleCard(d.type, d.id).catch(() => null);
        if (d.card) await col.updateOne({ _id: d._id }, { $set: { card: d.card } });
      }),
  );
  const cards = docs.flatMap((d) => (d.card ? [{ ...d.card, savedAt: d.savedAt.toISOString() }] : []));
  const library = await libraryMatches(cards);
  return cards.map((c) => ({ ...c, inLibrary: library.get(`${c.tmdbType}:${c.tmdbId}`) ?? null }));
}
