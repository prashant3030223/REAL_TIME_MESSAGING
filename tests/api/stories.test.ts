import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { Readable } from "node:stream";
import { createServer, request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import type { Pool } from "pg";
import pino from "pino";
import { createApp } from "../../apps/api/src/app.js";
import { SESSION_COOKIE_NAME } from "../../apps/api/src/auth.js";
import type { R2AttachmentStorage } from "../../apps/api/src/objectStorage.js";

test("authenticated stories persist and are returned after a fresh load", async () => {
  const sessionToken = randomBytes(32).toString("base64url");
  const userId = "00000000-0000-4000-8000-000000000091";
  const storyId = "00000000-0000-4000-8000-000000000092";
  const videoData = `data:video/mp4;base64,${"A".repeat(6 * 1024 * 1024)}`;
  let savedStory: Record<string, unknown> | null = null;
  const database = {
    query: async (sql: string, values: unknown[] = []) => {
      if (sql.includes("SELECT user_id FROM app_sessions")) {
        return { rows: [{ user_id: userId }] };
      }
      if (sql.includes("FROM app_stories") && sql.includes("WHERE id = $1")) {
        const story = savedStory?.story as { video?: string } | undefined;
        return {
          rows: savedStory && story?.video
            ? [{ ownerId: userId, audience: "close_friends", video: story.video }]
            : [],
        };
      }
      if (sql.includes("INSERT INTO app_stories")) {
        savedStory = {
          id: values[0],
          ownerId: values[1],
          story: JSON.parse(String(values[2])),
          createdAt: new Date().toISOString(),
          expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
        };
        return { rows: [savedStory] };
      }
      if (sql.includes("DELETE FROM app_stories")) {
        return { rows: [] };
      }
      if (sql.includes("FROM app_stories story")) {
        assert.match(sql, /story\.expires_at > now\(\)/);
        assert.match(sql, /AND story\.owner_user_id = \$1/);
        return {
          rows: savedStory
            ? [{
                id: savedStory.id,
                ownerId: savedStory.ownerId,
                ownerName: "Story Owner",
                username: "story_owner",
                story: savedStory.story,
                createdAt: savedStory.createdAt,
                seen: false,
              }]
            : [],
        };
      }
      throw new Error(`Unexpected story query: ${sql}`);
    },
  } as unknown as Pool;
  const app = createApp({ logger: pino({ enabled: false }), database });
  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    const cookie = `${SESSION_COOKIE_NAME}=${sessionToken}`;
    const createResponse = await fetch(`${baseUrl}/api/stories`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie,
      },
      body: JSON.stringify({
        id: storyId,
        story: {
          t: "Persistent story",
          textPosition: { x: 32, y: 68 },
          bg: 1,
          ago: "now",
          audience: "close_friends",
          video: videoData,
          filter: "warm",
          adjustments: { brightness: 112, contrast: 104, saturation: 118 },
          textLayers: [{
            id: "00000000-0000-4000-8000-000000000093",
            text: "On the road",
            x: 50,
            y: 40,
            rotation: 8,
            scale: 1.2,
            fontSize: 28,
            color: "#ffffff",
            background: "transparent",
            alignment: "center",
            bold: true,
            italic: false,
          }],
          stickers: [{
            id: "00000000-0000-4000-8000-000000000094",
            type: "location",
            text: "Toronto",
            x: 50,
            y: 70,
            rotation: 0,
            scale: 1,
          }],
          music: {
            title: "Free track",
            artist: "Artist",
            audioUrl: "https://audio.example.test/track.mp3",
            startSeconds: 12,
            durationSeconds: 15,
            license: "CC BY 4.0",
            licenseUrl: "https://creativecommons.org/licenses/by/4.0/",
            sourceUrl: "https://audio.example.test/source",
          },
        },
      }),
    });
    assert.equal(createResponse.status, 201);

    const reloadResponse = await fetch(`${baseUrl}/api/stories`, {
      headers: { cookie },
    });
    assert.equal(reloadResponse.status, 200);
    const result = await reloadResponse.json() as {
      stories: Array<{
        id: string;
        story: {
          t?: string;
          textPosition?: { x: number; y: number };
          filter?: string;
          audience?: string;
          video?: string;
          textLayers?: Array<{ text: string }>;
          stickers?: Array<{ text: string }>;
          music?: { startSeconds?: number };
        };
        ownerId: string;
      }>;
    };
    assert.equal(result.stories.length, 1);
    assert.equal(result.stories[0]?.id, storyId);
    assert.equal(result.stories[0]?.ownerId, userId);
    assert.equal(result.stories[0]?.story.t, "Persistent story");
    assert.deepEqual(result.stories[0]?.story.textPosition, { x: 32, y: 68 });
    assert.equal(result.stories[0]?.story.filter, "warm");
    assert.equal(result.stories[0]?.story.audience, "close_friends");
    assert.equal(result.stories[0]?.story.video, `/api/stories/legacy-media/${storyId}`);
    assert.equal(result.stories[0]?.story.textLayers?.[0]?.text, "On the road");
    assert.equal(result.stories[0]?.story.stickers?.[0]?.text, "Toronto");
    assert.equal(result.stories[0]?.story.music?.startSeconds, 12);

    const legacyMediaResponse = await fetch(`${baseUrl}/api/stories/legacy-media/${storyId}`, {
      headers: { cookie, range: "bytes=0-3" },
    });
    assert.equal(legacyMediaResponse.status, 206);
    assert.equal(legacyMediaResponse.headers.get("content-range"), "bytes 0-3/4718592");
    assert.deepEqual(Buffer.from(await legacyMediaResponse.arrayBuffer()), Buffer.alloc(4));
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }
});

test("story videos upload to object storage and redirect authorized ranges to signed URLs", async () => {
  const sessionToken = randomBytes(32).toString("base64url");
  const userId = "00000000-0000-4000-8000-000000000101";
  const storyId = "00000000-0000-4000-8000-000000000102";
  const mediaId = "00000000-0000-4000-8000-000000000103";
  const videoBytes = Buffer.from("video-data");
  const videoUrl = `/api/stories/media/${userId}/${mediaId}`;
  let savedStory: { ownerId: string; story: Record<string, unknown> } | null = null;
  const objects = new Map<string, {
    body: Buffer;
    contentType: string;
    metadata: Record<string, string>;
  }>();
  let headObjectCalls = 0;
  const attachmentStorage: R2AttachmentStorage = {
    async uploadObject(key, body, contentType, metadata) {
      const chunks: Buffer[] = [];
      for await (const chunk of body) chunks.push(Buffer.from(chunk));
      objects.set(key, { body: Buffer.concat(chunks), contentType, metadata });
    },
    async headObject(key) {
      headObjectCalls++;
      const object = objects.get(key);
      if (!object) throw new Error("Missing test object");
      return {
        contentLength: object.body.length,
        contentType: object.contentType,
        metadata: object.metadata,
      };
    },
    async getObject(key, range) {
      const object = objects.get(key);
      if (!object) throw new Error("Missing test object");
      if (!range) {
        return {
          body: Readable.from(object.body),
          contentLength: object.body.length,
          contentType: object.contentType,
        };
      }
      const matchedRange = /^bytes=(\d*)-(\d*)$/.exec(range);
      assert.ok(matchedRange);
      const start = matchedRange[1] ? Number(matchedRange[1]) : 0;
      const end = matchedRange[2] ? Number(matchedRange[2]) : object.body.length - 1;
      const body = object.body.subarray(start, end + 1);
      return {
        body: Readable.from(body),
        contentLength: body.length,
        contentType: object.contentType,
        contentRange: `bytes ${start}-${end}/${object.body.length}`,
        statusCode: 206,
      };
    },
    async getPresignedObjectUrl(key, expiresInSeconds) {
      assert.equal(expiresInSeconds, 5 * 60);
      return `https://r2.example.test/${key}?signature=test`;
    },
    async deleteObject(key) {
      objects.delete(key);
    },
  };
  const database = {
    query: async (sql: string, values: unknown[] = []) => {
      if (sql.includes("SELECT user_id FROM app_sessions")) {
        return { rows: [{ user_id: userId }] };
      }
      if (sql.includes("INSERT INTO app_stories")) {
        savedStory = {
          ownerId: userId,
          story: JSON.parse(String(values[2])),
        };
        return { rows: [{ ownerId: userId, story: savedStory.story }] };
      }
      if (sql.includes("content->>'video' = $1")) {
        return {
          rows: savedStory?.story.video === values[0]
            ? [{ ownerId: savedStory.ownerId, audience: "connections" }]
            : [],
        };
      }
      if (sql.includes("DELETE FROM app_stories")) return { rows: [] };
      if (sql.includes("FROM app_stories story")) {
        return {
          rows: savedStory
            ? [{
                id: storyId,
                ownerId: savedStory.ownerId,
                ownerName: "Story owner",
                ownerAvatar: null,
                username: "story_owner",
                story: savedStory.story,
                createdAt: new Date(),
                seen: false,
                viewers: [],
              }]
            : [],
        };
      }
      throw new Error(`Unexpected story media query: ${sql}`);
    },
  } as unknown as Pool;
  const app = createApp({
    logger: pino({ enabled: false }),
    database,
    attachmentStorage,
  });
  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const cookie = `${SESSION_COOKIE_NAME}=${sessionToken}`;

  try {
    const uploadResponse = await fetch(`${baseUrl}/api/stories/media/${mediaId}`, {
      method: "POST",
      headers: { "content-type": "video/mp4", cookie },
      body: videoBytes,
    });
    assert.equal(uploadResponse.status, 201);
    const uploadResult = await uploadResponse.json() as { media: { url: string; sizeBytes: number } };
    assert.equal(uploadResult.media.url, videoUrl);
    assert.equal(uploadResult.media.sizeBytes, videoBytes.length);

    const previewResponse = await fetch(`${baseUrl}${videoUrl}`, {
      headers: { cookie },
      redirect: "manual",
    });
    assert.equal(previewResponse.status, 302);
    assert.equal(
      previewResponse.headers.get("location"),
      `https://r2.example.test/stories/${userId}/${mediaId}?signature=test`,
    );
    assert.equal(previewResponse.headers.get("cache-control"), "private, max-age=5");
    assert.equal(headObjectCalls, 1, "unpublished owner previews still validate object metadata");

    const createResponse = await fetch(`${baseUrl}/api/stories`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({
        id: storyId,
        story: { bg: 0, video: videoUrl, videoDurationSeconds: 60 },
      }),
    });
    assert.equal(createResponse.status, 201);
    const createResult = await createResponse.json() as { playbackUrl?: string };
    assert.equal(
      createResult.playbackUrl,
      `https://r2.example.test/stories/${userId}/${mediaId}?signature=test`,
    );

    const storiesResponse = await fetch(`${baseUrl}/api/stories`, { headers: { cookie } });
    assert.equal(storiesResponse.status, 200);
    const storiesResult = await storiesResponse.json() as {
      stories: Array<{ playbackUrl?: string }>;
    };
    assert.equal(
      storiesResult.stories[0]?.playbackUrl,
      `https://r2.example.test/stories/${userId}/${mediaId}?signature=test`,
    );

    const overlongStoryResponse = await fetch(`${baseUrl}/api/stories`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({
        id: "00000000-0000-4000-8000-000000000104",
        story: { bg: 0, video: videoUrl, videoDurationSeconds: 61 },
      }),
    });
    assert.equal(overlongStoryResponse.status, 400);

    const rangeResponse = await fetch(`${baseUrl}${videoUrl}`, {
      headers: { cookie, range: "bytes=2-5" },
      redirect: "manual",
    });
    assert.equal(rangeResponse.status, 302);
    assert.equal(
      rangeResponse.headers.get("location"),
      `https://r2.example.test/stories/${userId}/${mediaId}?signature=test`,
    );
    assert.equal(headObjectCalls, 1, "published story range reads avoid the redundant metadata request");
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }
});

test("story video upload accepts exactly 50 MiB", async () => {
  const sessionToken = randomBytes(32).toString("base64url");
  const userId = "00000000-0000-4000-8000-000000000111";
  const mediaId = "00000000-0000-4000-8000-000000000112";
  const maxBytes = 50 * 1024 * 1024;
  let uploadedBytes = 0;
  const attachmentStorage: R2AttachmentStorage = {
    async uploadObject(_key, body) {
      uploadedBytes = 0;
      for await (const chunk of body) uploadedBytes += Buffer.byteLength(chunk);
    },
    async headObject() {
      throw new Error("Not expected in this test");
    },
    async getObject() {
      throw new Error("Not expected in this test");
    },
    async getPresignedObjectUrl() {
      throw new Error("Not expected in this test");
    },
    async deleteObject() {},
  };
  const database = {
    query: async (sql: string) => {
      if (sql.includes("SELECT user_id FROM app_sessions")) {
        return { rows: [{ user_id: userId }] };
      }
      throw new Error(`Unexpected story upload query: ${sql}`);
    },
  } as unknown as Pool;
  const app = createApp({
    logger: pino({ enabled: false }),
    database,
    attachmentStorage,
  });
  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;

  try {
    const result = await new Promise<{ statusCode?: number; body: string }>((resolve, reject) => {
      const request = httpRequest(
        {
          hostname: "127.0.0.1",
          port: address.port,
          path: `/api/stories/media/${mediaId}`,
          method: "POST",
          headers: {
            cookie: `${SESSION_COOKIE_NAME}=${sessionToken}`,
            "content-type": "video/mp4",
            "content-length": String(maxBytes),
          },
        },
        (response) => {
          let body = "";
          response.setEncoding("utf8");
          response.on("data", (chunk: string) => { body += chunk; });
          response.on("end", () => resolve({ statusCode: response.statusCode, body }));
        },
      );
      request.on("error", reject);
      const chunk = Buffer.alloc(256 * 1024);
      let written = 0;
      const writeChunk = () => {
        while (written < maxBytes) {
          const nextChunk = chunk.subarray(0, Math.min(chunk.length, maxBytes - written));
          written += nextChunk.length;
          if (!request.write(nextChunk)) {
            request.once("drain", writeChunk);
            return;
          }
        }
        request.end();
      };
      writeChunk();
    });

    assert.equal(result.statusCode, 201);
    assert.equal(uploadedBytes, maxBytes);
    const payload = JSON.parse(result.body) as { media: { sizeBytes: number } };
    assert.equal(payload.media.sizeBytes, maxBytes);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }
});

test("music search uses the Indian Apple storefront for regional artists", async () => {
  const app = createApp({ logger: pino({ enabled: false }) });
  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  const originalFetch = globalThis.fetch;
  const originalRapidApiKey = process.env.RAPIDAPI_KEY;
  const originalSpotifyRapidApiKey = process.env.SPOTIFY_RAPIDAPI_KEY;
  delete process.env.RAPIDAPI_KEY;
  delete process.env.SPOTIFY_RAPIDAPI_KEY;
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    assert.equal(url.hostname, "itunes.apple.com");
    assert.equal(url.searchParams.get("term"), "elvish yadav");
    assert.equal(url.searchParams.get("country"), "IN");
    return new Response(JSON.stringify({
      results: [{
        trackId: 123,
        trackName: "Bawli",
        artistName: "DG IMMORTALS & Elvish Yadav",
        artworkUrl100: "https://music.example.test/100x100bb.jpg",
        previewUrl: "https://music.example.test/preview.m4a",
      }],
    }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    const result = await new Promise<{ statusCode?: number; body: string }>((resolve, reject) => {
      const request = httpRequest(
        `http://127.0.0.1:${address.port}/api/stories/music/search?q=elvish%20yadav&category=foryou`,
        (response) => {
          let body = "";
          response.setEncoding("utf8");
          response.on("data", (chunk: string) => { body += chunk; });
          response.on("end", () => resolve({ statusCode: response.statusCode, body }));
        },
      );
      request.on("error", reject);
      request.end();
    });

    assert.equal(result.statusCode, 200);
    const payload = JSON.parse(result.body) as { tracks: Array<{ title: string }> };
    assert.equal(payload.tracks[0]?.title, "Bawli");
  } finally {
    globalThis.fetch = originalFetch;
    if (originalRapidApiKey === undefined) delete process.env.RAPIDAPI_KEY;
    else process.env.RAPIDAPI_KEY = originalRapidApiKey;
    if (originalSpotifyRapidApiKey === undefined) delete process.env.SPOTIFY_RAPIDAPI_KEY;
    else process.env.SPOTIFY_RAPIDAPI_KEY = originalSpotifyRapidApiKey;
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }
});
