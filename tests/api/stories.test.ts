import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createServer, request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import type { Pool } from "pg";
import pino from "pino";
import { createApp } from "../../apps/api/src/app.js";
import { SESSION_COOKIE_NAME } from "../../apps/api/src/auth.js";

test("authenticated stories persist and are returned after a fresh load", async () => {
  const sessionToken = randomBytes(32).toString("base64url");
  const userId = "00000000-0000-4000-8000-000000000091";
  const storyId = "00000000-0000-4000-8000-000000000092";
  let savedStory: Record<string, unknown> | null = null;
  const database = {
    query: async (sql: string, values: unknown[] = []) => {
      if (sql.includes("SELECT user_id FROM app_sessions")) {
        return { rows: [{ user_id: userId }] };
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
    assert.equal(result.stories[0]?.story.textLayers?.[0]?.text, "On the road");
    assert.equal(result.stories[0]?.story.stickers?.[0]?.text, "Toronto");
    assert.equal(result.stories[0]?.story.music?.startSeconds, 12);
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
