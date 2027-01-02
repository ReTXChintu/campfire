import "dotenv/config";
import express from "express";
import cors from "cors";
import { createServer as createHttpServer } from "node:http";
import { env } from "./config/env";
import { seedAdminUser } from "./lib/users";
import { ensureIndexes as ensureDevicePairingIndexes } from "./lib/devicePairings";
import { ensureIndexes as ensureMediaRequestIndexes } from "./lib/mediaRequests";
import { ensureIndexes as ensureSourceIndexes, startSourceSync } from "./lib/videoSources";
import { ensureIndexes as ensureOpinionIndexes } from "./lib/opinions";
import { ensureIndexes as ensureWatchlistIndexes } from "./lib/watchlist";
import { ensureIndexes as ensureFeedIndexes } from "./lib/feed";
// Music is switched off until a better source than 30-second previews turns up (lib/music.ts, routes/music.ts).
// import { startMusicRefresh } from "./lib/music";
import { ensureIndexes as ensureAnimeMapIndexes, startAnimeMapRefresh } from "./lib/animeMap";
import { startRenditionQueue } from "./lib/renditionQueue";

import authRoutes from "./routes/auth";
import mediaTokenRoutes from "./routes/media-token";
import catalogRoutes from "./routes/catalog";
import streamRoutes from "./routes/stream";
import subtitleRoutes from "./routes/subtitle";
import thumbnailRoutes, { folderThumbnailRouter, castImageRouter } from "./routes/thumbnail";
import trickplayRoutes from "./routes/trickplay";
import progressRoutes from "./routes/progress";
import probeRoutes from "./routes/probe";
import healthRoutes from "./routes/health";
import appVersionRoutes from "./routes/appVersion";
import watchPartyRoutes from "./routes/watchParties";
import requestRoutes, { requestImageRouter } from "./routes/requests";
import exploreRoutes from "./routes/explore";
// import musicRoutes from "./routes/music";
import feedRoutes from "./routes/feed";
import titleRoutes from "./routes/title";
import opinionRoutes from "./routes/opinions";
import watchlistRoutes from "./routes/watchlist";
import notificationRoutes from "./routes/notifications";
import trackingRoutes from "./routes/tracking";
import recapRoutes from "./routes/recap";
import traktRoutes from "./routes/trakt";
import { startTraktSync } from "./lib/trakt";
import { ensureIndexes as ensureTrackingIndexes } from "./lib/tracking";
import { ensureIndexes as ensureNotificationIndexes } from "./lib/notifications";
import { startAiringChecks } from "./lib/airings";
import sourceRoutes from "./routes/sources";
import sourceStreamRoutes from "./routes/sourceStream";
import webStreamRoutes from "./routes/webStream";
import downloadRoutes from "./routes/downloads";

import adminScanRoutes from "./routes/admin/scan";
import adminOverviewRoutes from "./routes/admin/overview";
import adminCatalogFolderRoutes from "./routes/admin/catalogFolder";
import adminCatalogVideoRoutes from "./routes/admin/catalogVideo";
import adminSubtitleSetRoutes from "./routes/admin/subtitleSets";
import adminRequestRoutes from "./routes/admin/requests";
import adminArtworkRoutes from "./routes/admin/artwork";
import adminTrackRoutes from "./routes/admin/tracks";
import adminEmbedRoutes from "./routes/admin/embeds";
import adminSourceRoutes from "./routes/admin/sources";
import adminAnilistRoutes from "./routes/admin/anilist";
import adminResetRoutes from "./routes/admin/resets";
import adminDriveRoutes from "./routes/admin/drive";
import adminUploadRoutes from "./routes/admin/uploads";
import { queueStaleTrackReads } from "./lib/mediaTracks";
import { queueStaleEdges } from "./lib/driveEdges";
import { matchCatalog } from "./lib/episodeArtwork";

const app = express();

app.use(cors({ origin: env.frontendOrigins }));
// Only parses bodies whose Content-Type is application/json — binary uploads (stage) and raw-text
// uploads (subtitles) declare other content types and pass through untouched.
app.use(express.json({ limit: "5mb" }));

app.use("/auth", authRoutes);
app.use("/api/media-token", mediaTokenRoutes);
app.use("/api", catalogRoutes);
app.use("/api/stream", streamRoutes);
app.use("/api/subtitle", subtitleRoutes);
app.use("/api/thumbnail", thumbnailRoutes);
app.use("/api/trickplay", trickplayRoutes);
app.use("/api/thumbnail-folder", folderThumbnailRouter);
app.use("/api/cast-image", castImageRouter);
app.use("/api/progress", progressRoutes);
app.use("/api/probe", probeRoutes);
app.use("/api/health", healthRoutes);
app.use("/api/app-version", appVersionRoutes);
app.use("/api/watch-parties", watchPartyRoutes);
app.use("/api/requests", requestRoutes);
app.use("/api/request-image", requestImageRouter);
app.use("/api/explore", exploreRoutes);
app.use("/api/feed", feedRoutes);
// app.use("/api/music", musicRoutes); // Music is switched off (see the import above).
app.use("/api/title", titleRoutes);
app.use("/api/opinions", opinionRoutes);
app.use("/api/watchlist", watchlistRoutes);
app.use("/api/notifications", notificationRoutes);
app.use("/api/tracking", trackingRoutes);
app.use("/api/recap", recapRoutes);
app.use("/api/trakt", traktRoutes);
app.use("/api/sources", sourceRoutes);
app.use("/api/source-stream", sourceStreamRoutes);
app.use("/api/web-stream", webStreamRoutes);
app.use("/api/downloads", downloadRoutes);

app.use("/api/admin/scan", adminScanRoutes);
app.use("/api/admin/catalog/overview", adminOverviewRoutes);
app.use("/api/admin/catalog/folder", adminCatalogFolderRoutes);
app.use("/api/admin/catalog/video", adminCatalogVideoRoutes);
app.use("/api/admin/subtitle-sets", adminSubtitleSetRoutes);
app.use("/api/admin/requests", adminRequestRoutes);
app.use("/api/admin/catalog/artwork", adminArtworkRoutes);
app.use("/api/admin/catalog/tracks", adminTrackRoutes);
app.use("/api/admin/embeds", adminEmbedRoutes);
app.use("/api/admin/sources", adminSourceRoutes);
app.use("/api/admin/anilist", adminAnilistRoutes);
app.use("/api/admin/password-resets", adminResetRoutes);
app.use("/api/admin/drive", adminDriveRoutes);
app.use("/api/admin/uploads", adminUploadRoutes);

app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error(err);
  res.status(500).json({ error: "Internal server error" });
});

const server = createHttpServer(app);

Promise.all([
  seedAdminUser(env.adminEmail, env.adminPassword),
  ensureDevicePairingIndexes(),
  ensureMediaRequestIndexes(),
  ensureSourceIndexes(),
  ensureOpinionIndexes(),
  ensureWatchlistIndexes(),
  ensureNotificationIndexes(),
  ensureTrackingIndexes(),
  ensureFeedIndexes(),
  ensureAnimeMapIndexes(),
])
  .then(() => {
    startRenditionQueue();
    startSourceSync();
    startAnimeMapRefresh();
    startAiringChecks();
    startTraktSync();
    // startMusicRefresh(); // Music is switched off.
    server.listen(env.port, () => {
      console.log(`Campfire backend listening on http://0.0.0.0:${env.port}`);
    });
    // Titles already in the library before artwork existed (or added while the key was unset)
    // are matched once on startup. Anything that misses is not retried until its title changes.
    matchCatalog()
      .then((r) => {
        const parts = [
          r.matched.length > 0 ? `matched ${r.matched.length} title(s)` : null,
          r.enriched > 0 ? `topped up ${r.enriched}` : null,
          r.renamed.length > 0 ? `renamed ${r.renamed.length}` : null,
          r.episodes.matched > 0 ? `named ${r.episodes.matched} episode(s)` : null,
        ].filter(Boolean);
        if (parts.length > 0) console.log(`Artwork: ${parts.join(", ")} on TMDb`);
      })
      .catch((error) => console.error("Artwork auto-match failed:", error));
    // Audio/subtitle tracks of every file not read yet (or replaced since), in the background.
    queueStaleTrackReads()
      .then((n) => {
        if (n > 0) console.log(`Tracks: reading ${n} file(s) in the background`);
      })
      .catch((error) => console.error("Track reading failed to start:", error));
    // …and the start and index of each, kept on this disk so a video opens and jumps quickly.
    queueStaleEdges()
      .then((n) => {
        if (n > 0) console.log(`File starts: reading ${n} file(s) in the background`);
      })
      .catch((error) => console.error("Reading file starts failed to start:", error));
  })
  .catch((error) => {
    console.error("Failed to seed admin user:", error);
    process.exit(1);
  });
