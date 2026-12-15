// Offline copy of the hosted page. build_preview.py fills in the cache name and the precache list.
const { cache: CACHE, urls: PRECACHE } = {"cache":"zucchini-2e38580d289b","urls":["./","manifest.webmanifest","manifest-spice.webmanifest","icon-192.png","icon-512.png","releases/2e38580d289b/antics.js","releases/2e38580d289b/audio.js","releases/2e38580d289b/game_agility.js","releases/2e38580d289b/game_bath.js","releases/2e38580d289b/game_fetch.js","releases/2e38580d289b/game_squirrel.js","releases/2e38580d289b/game_zoomies.js","releases/2e38580d289b/games.js","releases/2e38580d289b/goals.js","releases/2e38580d289b/goals_board.js","releases/2e38580d289b/lifts.js","releases/2e38580d289b/main.js","releases/2e38580d289b/outings.js","releases/2e38580d289b/paint.js","releases/2e38580d289b/places_layout.js","releases/2e38580d289b/storage.js","releases/2e38580d289b/sync.js","releases/2e38580d289b/zucchini.mjs","releases/2e38580d289b/zucchini.wasm","assets/art-12fae1f37e82/atlas-0.rle","assets/art-12fae1f37e82/atlas-1.rle","assets/art-12fae1f37e82/atlas-2.rle","assets/art-12fae1f37e82/atlas-3.rle","assets/art-12fae1f37e82/atlas-4.rle","assets/art-12fae1f37e82/atlas-5.rle","assets/art-12fae1f37e82/atlas-6.rle","assets/art-12fae1f37e82/atlas.json","assets/art-12fae1f37e82/tables.json","assets/audio-e65c82bd7384/music/room_lofi_01.mp3.part0","assets/audio-e65c82bd7384/music/room_lofi_01.mp3.part1","assets/audio-e65c82bd7384/music/room_lofi_01.mp3.part10","assets/audio-e65c82bd7384/music/room_lofi_01.mp3.part11","assets/audio-e65c82bd7384/music/room_lofi_01.mp3.part12","assets/audio-e65c82bd7384/music/room_lofi_01.mp3.part13","assets/audio-e65c82bd7384/music/room_lofi_01.mp3.part2","assets/audio-e65c82bd7384/music/room_lofi_01.mp3.part3","assets/audio-e65c82bd7384/music/room_lofi_01.mp3.part4","assets/audio-e65c82bd7384/music/room_lofi_01.mp3.part5","assets/audio-e65c82bd7384/music/room_lofi_01.mp3.part6","assets/audio-e65c82bd7384/music/room_lofi_01.mp3.part7","assets/audio-e65c82bd7384/music/room_lofi_01.mp3.part8","assets/audio-e65c82bd7384/music/room_lofi_01.mp3.part9","assets/audio-e65c82bd7384/sfx/ball_bounce.mp3","assets/audio-e65c82bd7384/sfx/bath_splash.mp3","assets/audio-e65c82bd7384/sfx/bird_chirp.mp3","assets/audio-e65c82bd7384/sfx/boof_double.mp3","assets/audio-e65c82bd7384/sfx/boof_single.mp3","assets/audio-e65c82bd7384/sfx/brush_stroke.mp3","assets/audio-e65c82bd7384/sfx/door_knock.mp3","assets/audio-e65c82bd7384/sfx/drink.mp3","assets/audio-e65c82bd7384/sfx/eat.mp3","assets/audio-e65c82bd7384/sfx/grass_kick.mp3","assets/audio-e65c82bd7384/sfx/happy_huff.mp3","assets/audio-e65c82bd7384/sfx/leash_jingle.mp3","assets/audio-e65c82bd7384/sfx/needle_drop.mp3","assets/audio-e65c82bd7384/sfx/paw_run.mp3","assets/audio-e65c82bd7384/sfx/paw_walk.mp3","assets/audio-e65c82bd7384/sfx/play_growl.mp3","assets/audio-e65c82bd7384/sfx/rain_window_loop.mp3.part0","assets/audio-e65c82bd7384/sfx/rain_window_loop.mp3.part1","assets/audio-e65c82bd7384/sfx/settle.mp3","assets/audio-e65c82bd7384/sfx/sneeze.mp3","assets/audio-e65c82bd7384/sfx/sniff.mp3","assets/audio-e65c82bd7384/sfx/treat_catch.mp3","assets/audio-e65c82bd7384/sfx/wake_stretch_shake.mp3","assets/destinations-79edfabf376e/agility.png","assets/destinations-79edfabf376e/beach.png","assets/destinations-79edfabf376e/destinations.json","assets/destinations-79edfabf376e/neighborhood.png","assets/destinations-79edfabf376e/office.png","assets/destinations-79edfabf376e/park.png","assets/destinations-79edfabf376e/treasures.json","assets/destinations-79edfabf376e/treasures.png","assets/destinations-79edfabf376e/treat.png","assets/destinations-79edfabf376e/zuzu.png","pets/spice/releases/13b41cf9938f/zucchini.mjs","pets/spice/releases/13b41cf9938f/zucchini.wasm","pets/spice/assets/art-93bc6d443740/atlas-0.rle","pets/spice/assets/art-93bc6d443740/atlas-1.rle","pets/spice/assets/art-93bc6d443740/atlas-2.rle","pets/spice/assets/art-93bc6d443740/atlas-3.rle","pets/spice/assets/art-93bc6d443740/atlas-4.rle","pets/spice/assets/art-93bc6d443740/atlas-5.rle","pets/spice/assets/art-93bc6d443740/atlas-6.rle","pets/spice/assets/art-93bc6d443740/atlas.json","pets/spice/assets/art-93bc6d443740/inlays/owner_photo_cave_inlay.png","pets/spice/assets/art-93bc6d443740/inlays/owner_photo_couple_inlay.png","pets/spice/assets/art-93bc6d443740/inlays/owner_photo_her_inlay.png","pets/spice/assets/art-93bc6d443740/inlays/owner_photo_him_inlay.png","pets/spice/assets/art-93bc6d443740/inlays/painting_corgi_inlay.png","pets/spice/assets/art-93bc6d443740/inlays/painting_landscape_inlay.png","pets/spice/assets/art-93bc6d443740/tables.json","assets/audio-6d983779b36c/music/room_lofi_01.mp3.part0","assets/audio-6d983779b36c/music/room_lofi_01.mp3.part1","assets/audio-6d983779b36c/music/room_lofi_01.mp3.part10","assets/audio-6d983779b36c/music/room_lofi_01.mp3.part11","assets/audio-6d983779b36c/music/room_lofi_01.mp3.part12","assets/audio-6d983779b36c/music/room_lofi_01.mp3.part13","assets/audio-6d983779b36c/music/room_lofi_01.mp3.part2","assets/audio-6d983779b36c/music/room_lofi_01.mp3.part3","assets/audio-6d983779b36c/music/room_lofi_01.mp3.part4","assets/audio-6d983779b36c/music/room_lofi_01.mp3.part5","assets/audio-6d983779b36c/music/room_lofi_01.mp3.part6","assets/audio-6d983779b36c/music/room_lofi_01.mp3.part7","assets/audio-6d983779b36c/music/room_lofi_01.mp3.part8","assets/audio-6d983779b36c/music/room_lofi_01.mp3.part9","assets/audio-6d983779b36c/sfx/ball_bounce.mp3","assets/audio-6d983779b36c/sfx/bath_splash.mp3","assets/audio-6d983779b36c/sfx/bird_chirp.mp3","assets/audio-6d983779b36c/sfx/boof_double.mp3","assets/audio-6d983779b36c/sfx/boof_single.mp3","assets/audio-6d983779b36c/sfx/box_rustle.mp3","assets/audio-6d983779b36c/sfx/brush_stroke.mp3","assets/audio-6d983779b36c/sfx/cat_crunch.mp3","assets/audio-6d983779b36c/sfx/cat_lap.mp3","assets/audio-6d983779b36c/sfx/cat_yawn.mp3","assets/audio-6d983779b36c/sfx/chatter.mp3","assets/audio-6d983779b36c/sfx/door_knock.mp3","assets/audio-6d983779b36c/sfx/drink.mp3","assets/audio-6d983779b36c/sfx/eat.mp3","assets/audio-6d983779b36c/sfx/grass_kick.mp3","assets/audio-6d983779b36c/sfx/happy_huff.mp3","assets/audio-6d983779b36c/sfx/jump_land.mp3","assets/audio-6d983779b36c/sfx/leash_jingle.mp3","assets/audio-6d983779b36c/sfx/litter_dig.mp3","assets/audio-6d983779b36c/sfx/meow_food.mp3","assets/audio-6d983779b36c/sfx/meow_short.mp3","assets/audio-6d983779b36c/sfx/meow_trill.mp3","assets/audio-6d983779b36c/sfx/mug_clink.mp3","assets/audio-6d983779b36c/sfx/needle_drop.mp3","assets/audio-6d983779b36c/sfx/paw_run.mp3","assets/audio-6d983779b36c/sfx/paw_walk.mp3","assets/audio-6d983779b36c/sfx/play_growl.mp3","assets/audio-6d983779b36c/sfx/purr.mp3","assets/audio-6d983779b36c/sfx/rain_window_loop.mp3.part0","assets/audio-6d983779b36c/sfx/rain_window_loop.mp3.part1","assets/audio-6d983779b36c/sfx/scratch_post.mp3","assets/audio-6d983779b36c/sfx/settle.mp3","assets/audio-6d983779b36c/sfx/sneeze.mp3","assets/audio-6d983779b36c/sfx/sniff.mp3","assets/audio-6d983779b36c/sfx/toy_pounce.mp3","assets/audio-6d983779b36c/sfx/treat_catch.mp3","assets/audio-6d983779b36c/sfx/wake_stretch_shake.mp3"]};

// Decides how a request is served: "page", "immutable", "network-first" or null (leave it to the browser).
function route(url, scope, mode, method, hasRange) {
  const u = new URL(url), s = new URL(scope);
  if (method !== "GET" || hasRange || u.origin !== s.origin || !u.pathname.startsWith(s.pathname)) return null;
  const path = u.pathname.slice(s.pathname.length);
  if (mode === "navigate") return path === "" || path === "index.html" ? "page" : null;
  if (path === "release.json") return null;
  if (/^(pets\/[^/]+\/)?(releases|assets)\//.test(path)) return "immutable";
  return "network-first";
}
self.zucchiniRoute = route;

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(PRECACHE)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(caches.keys()
    .then((names) => Promise.all(names.filter((n) => n.startsWith("zucchini-") && n !== CACHE).map((n) => caches.delete(n))))
    .then(() => self.clients.claim()));
});

const keep = async (key, response) => {
  if (response.ok) await (await caches.open(CACHE)).put(key, response.clone());
  return response;
};

// A slow or missing network falls back to the saved page after 4 seconds.
const page = async (request) => {
  const net = fetch(request).then((r) => keep("./", r));
  net.catch(() => {});
  try {
    return await Promise.race([net, new Promise((_, no) => setTimeout(no, 4000))]);
  } catch {
    return (await caches.match("./")) || net;
  }
};

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const kind = route(request.url, self.registration.scope, request.mode, request.method, request.headers.has("range"));
  if (kind === "page") event.respondWith(page(request));
  else if (kind === "immutable") event.respondWith(caches.match(request).then((hit) => hit || fetch(request).then((r) => keep(request, r))));
  else if (kind === "network-first") event.respondWith(fetch(request).then((r) => keep(request, r)).catch(async () => (await caches.match(request, { ignoreSearch: true })) || Response.error()));
});
