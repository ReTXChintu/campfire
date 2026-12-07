import { ObjectId } from "mongodb";
import { getDb } from "./mongodb";

/**
 * A viewer's inbox: things that happened while they weren't looking — a request of theirs was
 * added or declined, a series they follow has a new episode, something on their list arrived in
 * the library (lib/airings.ts makes the last two). Shown under the bell on the web and in the
 * apps, which ask for it now and then; nothing is pushed to a device.
 *
 * Every notification has a `dedupeKey`, unique per viewer, so the code that makes them can run
 * again (a restart, an overlapping check) without anyone being told twice.
 */
export type NotificationKind = "request-added" | "request-declined" | "new-episode" | "list-arrived";

/** Where pressing a notification goes; each client turns it into its own route. */
export type NotificationTarget =
  | { kind: "folder" | "video"; id: string }
  | { kind: "title"; type: "movie" | "tv"; id: string }
  | { kind: "requests"; id: string };

type NotificationDoc = {
  _id: ObjectId;
  userId: string;
  kind: NotificationKind;
  title: string;
  body: string | null;
  imageUrl: string | null;
  target: NotificationTarget;
  dedupeKey: string;
  createdAt: Date;
  readAt: Date | null;
};

export type NotificationInput = Pick<NotificationDoc, "kind" | "title" | "body" | "imageUrl" | "target" | "dedupeKey">;

const KEPT_DAYS = 60;
const LISTED = 40;

async function collection() {
  return (await getDb()).collection<NotificationDoc>("notifications");
}

export async function ensureIndexes(): Promise<void> {
  const col = await collection();
  await col.createIndex({ userId: 1, dedupeKey: 1 }, { unique: true });
  await col.createIndex({ userId: 1, createdAt: -1 });
  await col.createIndex({ createdAt: 1 }, { expireAfterSeconds: KEPT_DAYS * 24 * 60 * 60 });
}

/** Tells each of `userIds` once; someone already told (same dedupeKey) isn't told again. */
export async function notify(userIds: Iterable<string>, input: NotificationInput): Promise<void> {
  const ids = [...new Set(userIds)];
  if (ids.length === 0) return;
  const now = new Date();
  await (await collection()).bulkWrite(
    ids.map((userId) => ({
      updateOne: {
        filter: { userId, dedupeKey: input.dedupeKey },
        update: { $setOnInsert: { userId, ...input, createdAt: now, readAt: null } },
        upsert: true,
      },
    })),
    { ordered: false },
  );
}

export async function listNotifications(userId: string) {
  const col = await collection();
  const [docs, unread] = await Promise.all([
    col.find({ userId }).sort({ createdAt: -1 }).limit(LISTED).toArray(),
    col.countDocuments({ userId, readAt: null }),
  ]);
  return {
    unread,
    items: docs.map((d) => ({
      id: d._id.toHexString(),
      kind: d.kind,
      title: d.title,
      body: d.body,
      imageUrl: d.imageUrl,
      target: d.target,
      createdAt: d.createdAt.toISOString(),
      read: d.readAt !== null,
    })),
  };
}

/** Marks the given notifications read, or all of the viewer's when none are named. */
export async function markRead(userId: string, ids?: string[]): Promise<void> {
  const only = ids?.filter((id) => ObjectId.isValid(id)).map((id) => new ObjectId(id));
  await (await collection()).updateMany(
    { userId, readAt: null, ...(only ? { _id: { $in: only } } : {}) },
    { $set: { readAt: new Date() } },
  );
}
