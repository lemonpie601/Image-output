// ──────────────────────────────────────────────
// Character Asset Manager — Marinara Engine full-page Personal Extension
// ──────────────────────────────────────────────
// Adds an "에셋" tab next to Images / Videos in the Character Gallery.
// - Assets are images in the character's own gallery (uploaded through Marinara's gallery API), so they travel
//   with the character card. Each asset has a short description such as "미소 짓는 서진".
// - The asset list is written into a hidden, character-linked lorebook entry (always on). It maps each
//   [img:설명] to the native image markdown ![설명](card://self/gallery/<file>), which Marinara renders in chat.
// - "에셋 자동 사용" ON: the AI places a fitting image by itself. OFF: only when your own prompt rules call [img:...].
// - "자동 이름 붙이기" ON: names each uploaded image for you — by analysis (file name + embedded prompt, no AI) or a vision model.

const MAX_ASSETS = 200;
const MAX_FILE_BYTES = 5 * 1024 * 1024;
const ACCEPTED_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];
const UI_STORAGE_KEY = "marinara-engine-ui";
const ADMIN_SECRET_KEY = "marinara_admin_secret";
const LOREBOOK_ENTRY_NAME = "캐릭터 에셋 이미지 규칙";

const VISION_PRESETS = [
  { label: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1", model: "google/gemini-2.5-flash" },
  { label: "Google Gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", model: "gemini-2.5-flash" },
  { label: "OpenAI", baseUrl: "https://api.openai.com/v1", model: "gpt-4.1-mini" },
  { label: "로컬 (Ollama)", baseUrl: "http://localhost:11434/v1", model: "qwen2.5vl" },
];

// ── Persistent state ─────────────────────────────
const saved = (await marinara.storage.get()) || {};
const store = {
  chars: saved.chars && typeof saved.chars === "object" ? saved.chars : {},
  settings: {
    autoLabel: false,
    // "analyze": no AI — reads emotion keywords from the file name and the prompt embedded in the image.
    // "ai": a vision model (OpenAI-compatible endpoint, can be filled in from a Marinara connection).
    labelMode: "analyze",
    vision: { ...VISION_PRESETS[0], apiKey: "" },
    ...(saved.settings && typeof saved.settings === "object" ? saved.settings : {}),
  },
};
delete store.settings.vision.label;
if (store.settings.labelMode !== "ai") store.settings.labelMode = "analyze";

// Original File objects of fresh uploads, so analysis can read their metadata and real file names.
const uploadedFiles = new Map();

let persistTimer = null;
function persist() {
  clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    marinara.storage.patch({ chars: store.chars, settings: store.settings }).catch((error) => {
      marinara.log.error("Failed to save asset state", error);
    });
  }, 300);
}

function charState(characterId) {
  const existing = store.chars[characterId];
  if (existing) {
    existing.assets ??= [];
    return existing;
  }
  const created = { autoUse: false, assets: [], lorebookId: null, entryId: null };
  store.chars[characterId] = created;
  return created;
}

// ── Marinara API helpers ─────────────────────────
function authHeaders(unsafe) {
  const headers = {};
  try {
    const secret = localStorage.getItem(ADMIN_SECRET_KEY)?.trim();
    if (secret) headers["X-Admin-Secret"] = secret;
  } catch {
    // Storage can be blocked; requests from localhost still work.
  }
  if (unsafe) headers["x-marinara-csrf"] = "1";
  return headers;
}

async function api(path, { method = "GET", json, form } = {}) {
  const unsafe = method !== "GET";
  if (form) await api("/csrf/upload-preflight", { method: "POST" });
  const headers = authHeaders(unsafe);
  let body;
  if (json !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(json);
  } else if (form) {
    body = form;
  }
  const res = await marinara.fetch(`/api${path}`, { method, headers, body, cache: "no-store" });
  if (!res.ok) {
    let message = `${res.status} ${res.statusText}`;
    try {
      const payload = await res.json();
      if (payload?.error) message = String(payload.error);
    } catch {
      // Non-JSON error body.
    }
    throw new Error(message);
  }
  if (res.status === 204) return null;
  const type = res.headers.get("content-type") || "";
  return type.includes("json") ? res.json() : null;
}

function invalidateNativeGallery(characterId) {
  // Refresh the native Images tab when the host namespace is available (it is when agent packages are loaded).
  try {
    globalThis.__MARINARA_HOST__?.queryClient?.invalidateQueries?.({
      predicate: (query) => JSON.stringify(query.queryKey).includes(characterId),
    });
  } catch {
    // Optional nicety only.
  }
}

// ── Small utilities ──────────────────────────────
const fileNameOf = (image) => String(image.filePath || "").split(/[\\/]/).pop() || "";
const stemOf = (name) => name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim();
const cleanDesc = (value) =>
  String(value ?? "")
    .replace(/[\[\]\r\n]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
const assetCall = (asset) => `[img:${asset.desc}]`;
const assetMarkdown = (asset) =>
  `![${asset.desc || "image"}](card://self/gallery/${encodeURIComponent(asset.file)})`;

function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key === "class") el.className = value;
    else if (key === "html") el.innerHTML = value;
    else if (key.startsWith("on") && typeof value === "function") el.addEventListener(key.slice(2), value);
    else if (key === "value") el.value = value;
    else el.setAttribute(key, value === true ? "" : String(value));
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return el;
}

const ICONS = {
  image:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21"/></svg>',
  imagePlus:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 5h6"/><path d="M19 2v6"/><path d="M21 11.5V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7.5"/><path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21"/><circle cx="9" cy="9" r="2"/></svg>',
  sparkles:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9.9 15.5A2 2 0 0 0 8.5 14.1L2.4 12.5a.5.5 0 0 1 0-1l6.1-1.6a2 2 0 0 0 1.4-1.4L11.5 2.4a.5.5 0 0 1 1 0l1.6 6.1a2 2 0 0 0 1.4 1.4l6.1 1.6a.5.5 0 0 1 0 1l-6.1 1.6a2 2 0 0 0-1.4 1.4l-1.6 6.1a.5.5 0 0 1-1 0z"/></svg>',
  settings:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12.2 2h-.4a2 2 0 0 0-2 2v.2a2 2 0 0 1-1 1.7l-.4.3a2 2 0 0 1-2 0l-.2-.1a2 2 0 0 0-2.7.7l-.2.4a2 2 0 0 0 .7 2.7l.2.1a2 2 0 0 1 1 1.7v.5a2 2 0 0 1-1 1.7l-.2.1a2 2 0 0 0-.7 2.7l.2.4a2 2 0 0 0 2.7.7l.2-.1a2 2 0 0 1 2 0l.4.3a2 2 0 0 1 1 1.7v.2a2 2 0 0 0 2 2h.4a2 2 0 0 0 2-2v-.2a2 2 0 0 1 1-1.7l.4-.3a2 2 0 0 1 2 0l.2.1a2 2 0 0 0 2.7-.7l.2-.4a2 2 0 0 0-.7-2.7l-.2-.1a2 2 0 0 1-1-1.7v-.5a2 2 0 0 1 1-1.7l.2-.1a2 2 0 0 0 .7-2.7l-.2-.4a2 2 0 0 0-2.7-.7l-.2.1a2 2 0 0 1-2 0l-.4-.3a2 2 0 0 1-1-1.7V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/></svg>',
  library:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m16 6 4 14"/><path d="M12 6v14"/><path d="M8 8v12"/><path d="M4 4v16"/></svg>',
  copy: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="14" height="14" x="8" y="8" rx="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>',
  code: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m16 18 6-6-6-6"/><path d="m8 6-6 6 6 6"/></svg>',
  trash:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>',
  book: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 7v14"/><path d="M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z"/></svg>',
  info: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/></svg>',
};
const icon = (name) => h("span", { class: "cam-icon", "aria-hidden": "true", html: ICONS[name] });

function toast(message, kind = "info") {
  const sonner = globalThis.__MARINARA_HOST__?.modules?.sonner?.toast;
  if (sonner) {
    (kind === "error" ? sonner.error : kind === "success" ? sonner.success : sonner)(message);
    return;
  }
  if (kind === "error") marinara.log.error(message);
  else marinara.log.info(message);
  status.message = message;
  status.kind = kind;
  render();
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast(`복사했어요: ${text.length > 60 ? `${text.slice(0, 60)}…` : text}`, "success");
  } catch {
    window.prompt("복사해서 사용하세요", text);
  }
}

// ── Character / editor detection ─────────────────
function resolveCharacterId(section) {
  try {
    const id = globalThis.__MARINARA_HOST__?.stores?.ui?.getState?.()?.characterDetailId;
    if (typeof id === "string" && id) return id;
  } catch {
    // Host namespace is optional.
  }
  const img = section?.querySelector('img[src*="/api/characters/"][src*="/gallery/file/"]');
  const match = img?.getAttribute("src")?.match(/\/api\/characters\/([^/]+)\/gallery\/file\//);
  if (match && match[1] !== "personas") return decodeURIComponent(match[1]);
  try {
    const id = JSON.parse(localStorage.getItem(UI_STORAGE_KEY) || "null")?.state?.characterDetailId;
    if (typeof id === "string" && id) return id;
  } catch {
    // Ignore unreadable persistence.
  }
  return null;
}

function findTabRow(section) {
  for (const div of section.querySelectorAll("div")) {
    const buttons = Array.from(div.children).filter((child) => child.tagName === "BUTTON");
    if (buttons.length < 2) continue;
    const labels = buttons.map((button) => button.textContent.trim());
    if (labels.some((t) => t.startsWith("Images")) && labels.some((t) => t.startsWith("Videos"))) return div;
  }
  return null;
}

// Tailwind classes copied from the native gallery tab buttons so the new tab matches them.
const TAB_BASE = "flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition-colors";
const TAB_ON = "bg-[var(--primary)] text-[var(--primary-foreground)] shadow-sm";
const TAB_OFF = "text-[var(--muted-foreground)] hover:bg-[var(--muted)] hover:text-[var(--foreground)]";

// ── View state ───────────────────────────────────
const view = {
  active: false,
  characterId: null,
  characterName: "",
  gallery: [],
  loading: false,
  error: "",
  showSettings: false,
  showPicker: false,
  showGuide: false,
  picked: new Set(),
  labeling: new Set(),
  uploading: 0,
};
const status = { message: "", kind: "info" };
let container = null;
let panel = null;
let tabButton = null;

// ── Lorebook sync (puts the asset list into the prompt) ──
function buildInstruction(state, name) {
  const assets = state.assets.filter((asset) => asset.desc);
  const lines = assets.map((asset) => `- ${assetCall(asset)} → ${assetMarkdown(asset)}`);
  const rules = state.autoUse
    ? [
        `- 장면의 감정·상황이 목록의 에셋과 맞으면, 응답마다 가장 잘 맞는 이미지를 하나 골라 대사나 묘사 바로 앞 줄에 넣는다. 감정·상황이 바뀌었을 때 특히 적극적으로 사용한다.`,
        `- 딱 맞는 에셋이 없으면 이미지를 넣지 않는다.`,
      ]
    : [
        `- 캐릭터 설정이나 출력 지침에 [img:...] 호출 규칙이 있을 때, 그 규칙에 해당하는 상황에서만 이미지를 넣는다. 그런 규칙이 없으면 이미지를 넣지 않는다.`,
      ];
  return [
    `<character_image_assets character="${name}">`,
    `${name}에게는 채팅 중에 보여줄 수 있는 이미지 에셋이 있다.`,
    `이미지를 보여줄 때는 아래 목록에서 설명이 맞는 줄의 오른쪽 마크다운을 한 글자도 바꾸지 말고 그대로 단독 줄로 출력한다.`,
    `[img:설명] 표기는 그 설명에 해당하는 이미지를 뜻한다. [img:설명]을 쓰고 싶을 때는 대신 오른쪽 마크다운을 출력한다.`,
    ``,
    `에셋 목록:`,
    ...lines,
    ``,
    `규칙:`,
    ...rules,
    `- 이 에셋은 ${name}의 응답에서만 사용한다. 목록에 없는 이미지 주소나 파일 이름을 지어내지 않는다.`,
    `</character_image_assets>`,
  ].join("\n");
}

const syncTimers = new Map();
function scheduleSync(characterId) {
  clearTimeout(syncTimers.get(characterId));
  syncTimers.set(
    characterId,
    setTimeout(() => {
      syncTimers.delete(characterId);
      syncLorebook(characterId).catch((error) => {
        marinara.log.error("Asset lorebook sync failed", error);
        toast(`프롬프트 반영 실패: ${error.message}`, "error");
      });
    }, 700),
  );
}

async function syncLorebook(characterId) {
  const state = charState(characterId);
  const name = view.characterId === characterId && view.characterName ? view.characterName : await characterName(characterId);
  const hasAssets = state.assets.some((asset) => asset.desc);
  if (!hasAssets && !state.lorebookId) return;

  const tokenBudget = Math.max(2048, state.assets.length * 60 + 600);
  let lorebook = null;
  if (state.lorebookId) lorebook = await api(`/lorebooks/${state.lorebookId}`).catch(() => null);
  if (!lorebook) {
    lorebook = await api("/lorebooks", {
      method: "POST",
      json: {
        name: `🖼 에셋 · ${name}`,
        description: "Character Asset Manager 확장이 자동으로 관리하는 로어북입니다. 에셋 탭에서 수정하세요.",
        characterIds: [characterId],
        hiddenFromLibrary: true,
        tokenBudget,
      },
    });
    state.lorebookId = lorebook.id;
    state.entryId = null;
  } else if ((lorebook.tokenBudget ?? 0) < tokenBudget) {
    await api(`/lorebooks/${state.lorebookId}`, { method: "PATCH", json: { tokenBudget } });
  }

  const entry = {
    name: LOREBOOK_ENTRY_NAME,
    content: buildInstruction(state, name),
    enabled: hasAssets,
    constant: true,
    position: 2,
    depth: 4,
    role: "system",
  };
  let updated = null;
  if (state.entryId) {
    updated = await api(`/lorebooks/${state.lorebookId}/entries/${state.entryId}`, { method: "PATCH", json: entry }).catch(
      () => null,
    );
  }
  if (!updated) {
    const created = await api(`/lorebooks/${state.lorebookId}/entries`, { method: "POST", json: entry });
    state.entryId = created.id;
  }
  persist();
}

const nameCache = new Map();
async function characterName(characterId) {
  if (nameCache.has(characterId)) return nameCache.get(characterId);
  let name = "캐릭터";
  try {
    const row = await api(`/characters/${characterId}`);
    const data = typeof row?.data === "string" ? JSON.parse(row.data) : row?.data;
    name = data?.name?.trim() || name;
  } catch {
    // Keep the fallback name.
  }
  nameCache.set(characterId, name);
  return name;
}

// ── AI auto-labeling (vision model) ──────────────
async function imageToDataUrl(url, maxSide = 640) {
  const res = await fetch(url, { headers: authHeaders(false), cache: "no-store" });
  if (!res.ok) throw new Error(`이미지를 불러오지 못했어요 (${res.status})`);
  const bitmap = await createImageBitmap(await res.blob());
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close?.();
  return canvas.toDataURL("image/jpeg", 0.85);
}

function readCompletionText(payload) {
  const content = payload?.choices?.[0]?.message?.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((part) => part?.text ?? "").join("");
  return "";
}

async function describeImage(asset, name, takenDescs) {
  const { baseUrl, model, apiKey } = store.settings.vision || {};
  if (!baseUrl || !model) throw new Error("AI 비전 모델 설정(엔드포인트·모델)을 먼저 입력해주세요.");
  const dataUrl = await imageToDataUrl(asset.url);
  const prompt = [
    `이 이미지는 캐릭터 "${name}"의 감정/상황 에셋이야. 표정, 감정, 행동, 상황을 보고 채팅에서 호출할 짧은 한국어 설명을 하나만 지어줘.`,
    `규칙:`,
    `- 4~20자 정도의 명사구. 예: "미소 짓는 ${name}", "얼굴 붉힌 ${name}", "창밖을 바라보는 ${name}", "화난 ${name}"`,
    `- 감정이 잘 드러나게, 구체적으로.`,
    `- 이미 쓰인 설명과 겹치지 않게: ${takenDescs.length ? takenDescs.join(", ") : "없음"}`,
    `- 설명 한 줄만 출력. 따옴표, 마침표, 부연 설명 금지.`,
  ].join("\n");
  const headers = { "Content-Type": "application/json" };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  const res = await marinara.fetch(`${baseUrl.replace(/\/+$/, "")}/chat/completions`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      model,
      temperature: 0.3,
      max_tokens: 300,
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: prompt },
            { type: "image_url", image_url: { url: dataUrl } },
          ],
        },
      ],
    }),
  });
  if (!res.ok) {
    let detail = `${res.status}`;
    try {
      const payload = await res.json();
      detail = payload?.error?.message || payload?.error || detail;
    } catch {
      // Keep status only.
    }
    throw new Error(`AI 응답 오류: ${detail}`);
  }
  const text = readCompletionText(await res.json())
    .split("\n")
    .map((line) => line.trim())
    .find(Boolean);
  const desc = cleanDesc((text || "").replace(/^["'“”‘’「『]+|["'“”‘’」』.。]+$/g, ""));
  if (!desc) throw new Error("AI가 설명을 만들지 못했어요.");
  return desc;
}

// ── Analysis labeling (no AI) ────────────────────
// Ordered by priority: on a tie the earlier rule wins. ASCII words match whole words; Korean matches substrings.
const EMOTION_RULES = [
  { label: "우는", words: ["crying", "tears", "streaming tears", "sobbing", "cry", "울음", "우는", "눈물"] },
  { label: "화난", words: ["angry", "anger", "furious", "rage", "annoyed", "glaring", "clenched teeth", "화남", "화난", "분노", "짜증"] },
  { label: "얼굴 붉힌", words: ["blush", "blushing", "embarrassed", "flustered", "부끄", "홍조", "수줍"] },
  { label: "크게 웃는", words: ["laughing", "laugh", ":d", "웃음", "폭소"] },
  { label: "미소 짓는", words: ["smile", "smiling", "happy", "grin", "grinning", "light smile", "미소", "기쁨", "행복"] },
  { label: "슬픈", words: ["sad", "sorrow", "depressed", "downcast", "슬픔", "슬픈", "우울"] },
  { label: "놀란", words: ["surprised", "shocked", "astonished", "wide-eyed", "놀람", "놀란"] },
  { label: "겁먹은", words: ["scared", "afraid", "fear", "terrified", "공포", "겁먹"] },
  { label: "당황한", words: ["nervous", "sweatdrop", "panicking", "panic", "당황"] },
  { label: "삐친", words: ["pout", "pouting", "sulking", "삐짐", "삐친"] },
  { label: "의기양양한", words: ["smug", "smirk", "의기양양"] },
  { label: "윙크하는", words: ["wink", "one eye closed", "윙크"] },
  { label: "생각에 잠긴", words: ["thinking", "pensive", "hand on own chin", "생각"] },
  { label: "잠든", words: ["sleeping", "asleep", "잠든", "수면"] },
  { label: "졸린", words: ["sleepy", "drowsy", "yawning", "졸림", "졸린"] },
  { label: "지친", words: ["tired", "exhausted", "지친", "피곤"] },
  { label: "설레는", words: ["heart-shaped pupils", "lovestruck", "in love", "설렘", "설레"] },
  { label: "질린", words: ["disgust", "disgusted", "질림", "혐오"] },
  { label: "어리둥절한", words: ["confused", "head tilt", "어리둥절", "갸웃"] },
  { label: "진지한", words: ["serious", "determined", "진지", "결연"] },
  { label: "무표정한", words: ["expressionless", "blank stare", "neutral", "무표정", "기본"] },
];

const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const RULE_MATCHERS = EMOTION_RULES.map((rule) => ({
  label: rule.label,
  tests: rule.words.map((word) =>
    /^[\x00-\x7f]+$/.test(word) && /[a-z]/.test(word)
      ? new RegExp(`(^|[^a-z])${escapeRegExp(word)}([^a-z]|$)`)
      : { test: (text) => text.includes(word) },
  ),
}));

function scoreEmotions(text, weight, scores) {
  const normalized = ` ${String(text || "").toLowerCase().replace(/[_]+/g, " ")} `;
  RULE_MATCHERS.forEach((rule, index) => {
    if (rule.tests.some((test) => test.test(normalized))) scores[index] = (scores[index] || 0) + weight;
  });
}

async function inflateText(bytes) {
  try {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate"));
    return await new Response(stream).text();
  } catch {
    return "";
  }
}

// PNG text chunks: NovelAI (Description / Comment JSON), Stable Diffusion (parameters), others.
async function readPngTexts(buffer) {
  const bytes = new Uint8Array(buffer);
  const texts = [];
  if (bytes.length < 8 || bytes[0] !== 0x89 || bytes[1] !== 0x50 || bytes[2] !== 0x4e || bytes[3] !== 0x47) return texts;
  const view = new DataView(buffer);
  const utf8 = new TextDecoder();
  let pos = 8;
  while (pos + 8 <= bytes.length) {
    const length = view.getUint32(pos);
    const type = String.fromCharCode(...bytes.subarray(pos + 4, pos + 8));
    const data = bytes.subarray(pos + 8, pos + 8 + length);
    if (type === "tEXt") {
      texts.push(utf8.decode(data.subarray(data.indexOf(0) + 1)));
    } else if (type === "zTXt") {
      texts.push(await inflateText(data.subarray(data.indexOf(0) + 2)));
    } else if (type === "iTXt") {
      let index = data.indexOf(0);
      const compressed = data[index + 1] === 1;
      index = data.indexOf(0, index + 3) + 1; // language tag
      index = data.indexOf(0, index) + 1; // translated keyword
      const body = data.subarray(index);
      texts.push(compressed ? await inflateText(body) : utf8.decode(body));
    } else if (type === "IEND") {
      break;
    }
    pos += 12 + length;
  }
  return texts;
}

// Keep only positive prompts: negative prompts mention emotions the image does NOT show.
function positivePromptOf(text) {
  const trimmed = String(text || "").trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("{")) {
    try {
      const data = JSON.parse(trimmed);
      const parts = [];
      if (typeof data.prompt === "string") parts.push(data.prompt);
      for (const caption of data.v4_prompt?.caption?.char_captions ?? []) {
        if (typeof caption?.char_caption === "string") parts.push(caption.char_caption);
      }
      return parts.join(", ");
    } catch {
      return "";
    }
  }
  return trimmed.split(/negative prompt\s*:/i)[0];
}

// Hash-like, camera or screenshot names say nothing about the emotion, so they are not used as descriptions.
const looksRandom = (stem) =>
  !stem ||
  /^[0-9a-f-]{12,}$/i.test(stem.replace(/\s+/g, "")) ||
  /^(img|dsc|dcim|pxl|mvimg|screenshot|screen shot|image|photo|untitled|download|스크린샷|캡처)[\s\d()-]*$/i.test(stem) ||
  !/[a-z가-힣]{2,}/i.test(stem);

function uniqueDesc(desc, taken) {
  if (!desc || !taken.includes(desc)) return desc;
  let n = 2;
  while (taken.includes(`${desc} ${n}`)) n += 1;
  return `${desc} ${n}`;
}

async function analyzeImage(asset, name, takenDescs) {
  const file = uploadedFiles.get(asset.imageId);
  const originalName = asset.origName || file?.name || asset.file;
  const scores = [];
  scoreEmotions(stemOf(originalName), 2, scores);
  const image = view.gallery.find((item) => item.id === asset.imageId);
  if (image?.prompt) scoreEmotions(image.prompt, 1, scores);
  try {
    const buffer = file ? await file.arrayBuffer() : await (await fetch(asset.url, { headers: authHeaders(false) })).arrayBuffer();
    for (const text of await readPngTexts(buffer)) scoreEmotions(positivePromptOf(text), 1, scores);
  } catch (error) {
    marinara.log.debug("Image metadata unreadable", error);
  }
  let best = -1;
  scores.forEach((score, index) => {
    if (score && (best < 0 || score > scores[best])) best = index;
  });
  if (best >= 0) return uniqueDesc(`${EMOTION_RULES[best].label} ${name}`, takenDescs);
  const stem = stemOf(originalName);
  return looksRandom(stem) ? "" : uniqueDesc(cleanDesc(stem), takenDescs);
}

async function autoLabel(characterId, assets) {
  const state = charState(characterId);
  const name = await characterName(characterId);
  const useAi = store.settings.labelMode === "ai";
  let failures = 0;
  for (const asset of assets) {
    view.labeling.add(asset.imageId);
    render();
    try {
      const taken = state.assets.filter((a) => a !== asset && a.desc).map((a) => a.desc);
      const desc = useAi ? await describeImage(asset, name, taken) : await analyzeImage(asset, name, taken);
      if (desc) asset.desc = desc;
      else if (!useAi && assets.length === 1) toast("이 이미지에서는 감정 단서를 찾지 못했어요. 설명을 직접 적어주세요.");
    } catch (error) {
      failures += 1;
      if (!asset.desc && !looksRandom(stemOf(asset.origName || ""))) asset.desc = cleanDesc(stemOf(asset.origName));
      marinara.log.warn("Auto label failed", error);
      if (failures === 1) toast(error.message, "error");
    } finally {
      view.labeling.delete(asset.imageId);
      uploadedFiles.delete(asset.imageId);
    }
    persist();
    scheduleSync(characterId);
    render();
  }
}

// ── Asset operations ─────────────────────────────
async function loadCharacter(characterId) {
  view.loading = true;
  view.error = "";
  render();
  try {
    const [gallery, name] = await Promise.all([api(`/characters/${characterId}/gallery`), characterName(characterId)]);
    if (view.characterId !== characterId) return;
    view.gallery = Array.isArray(gallery) ? gallery : [];
    view.characterName = name;
    // Reconcile: drop assets whose gallery image was deleted, refresh URLs.
    const state = charState(characterId);
    const byId = new Map(view.gallery.map((image) => [image.id, image]));
    const before = state.assets.length;
    state.assets = state.assets.filter((asset) => byId.has(asset.imageId));
    for (const asset of state.assets) {
      const image = byId.get(asset.imageId);
      asset.url = image.url;
      asset.file = fileNameOf(image) || asset.file;
    }
    if (state.assets.length !== before) {
      persist();
      scheduleSync(characterId);
    }
  } catch (error) {
    view.error = error.message;
  } finally {
    view.loading = false;
    render();
  }
}

function addGalleryImagesAsAssets(characterId, images) {
  const state = charState(characterId);
  const room = MAX_ASSETS - state.assets.length;
  const fresh = images.filter((image) => !state.assets.some((asset) => asset.imageId === image.id)).slice(0, room);
  const autoName = store.settings.autoLabel;
  const added = fresh.map((image) => {
    const file = fileNameOf(image);
    const origName = image.origName || file;
    const stem = stemOf(origName);
    return {
      imageId: image.id,
      file,
      origName,
      url: image.url,
      // Without auto naming, a meaningful original file name ("smile.png") is the description.
      desc: autoName || looksRandom(stem) ? "" : cleanDesc(stem),
      addedAt: new Date().toISOString(),
    };
  });
  state.assets.push(...added);
  persist();
  scheduleSync(characterId);
  render();
  if (autoName && added.length) autoLabel(characterId, added);
  return added.length;
}

async function uploadFiles(fileList) {
  const characterId = view.characterId;
  if (!characterId) return;
  const state = charState(characterId);
  const files = Array.from(fileList || []);
  const valid = files.filter((file) => ACCEPTED_TYPES.includes(file.type) && file.size <= MAX_FILE_BYTES);
  const skipped = files.length - valid.length;
  const room = MAX_ASSETS - state.assets.length;
  if (room <= 0) {
    toast(`에셋은 최대 ${MAX_ASSETS}개까지 등록할 수 있어요.`, "error");
    return;
  }
  const batch = valid.slice(0, room);
  if (skipped) toast(`${skipped}개 파일은 형식(PNG/JPG/WebP/GIF) 또는 크기(5MB) 제한으로 건너뛰었어요.`, "error");
  if (!batch.length) return;

  view.uploading += batch.length;
  render();
  const uploaded = [];
  for (const file of batch) {
    try {
      const form = new FormData();
      form.append("file", file);
      const image = await api(`/characters/${characterId}/gallery/upload`, { method: "POST", form });
      // The server renames uploads; keep the original name and bytes for naming/analysis.
      uploadedFiles.set(image.id, file);
      uploaded.push({ ...image, origName: file.name });
    } catch (error) {
      toast(`업로드 실패 (${file.name}): ${error.message}`, "error");
    } finally {
      view.uploading -= 1;
    }
  }
  if (view.characterId === characterId) view.gallery.push(...uploaded);
  invalidateNativeGallery(characterId);
  const count = addGalleryImagesAsAssets(characterId, uploaded);
  if (count) toast(`에셋 ${count}개를 추가했어요.`, "success");
}

function removeAsset(characterId, asset) {
  const state = charState(characterId);
  state.assets = state.assets.filter((item) => item !== asset);
  persist();
  scheduleSync(characterId);
  render();
}

function setDesc(characterId, asset, value) {
  const desc = cleanDesc(value);
  if (desc === asset.desc) return;
  asset.desc = desc;
  persist();
  scheduleSync(characterId);
  render();
}

// ── Rendering ────────────────────────────────────
function switchControl(checked, label, onToggle) {
  return h("button", {
    type: "button",
    class: "cam-switch",
    role: "switch",
    "aria-checked": checked ? "true" : "false",
    "aria-label": label,
    onclick: onToggle,
  });
}

// Marinara chat connections, used only to fill in endpoint + model (their API keys are never exposed to extensions).
const COMPAT_BASE_URLS = {
  openai: "https://api.openai.com/v1",
  openrouter: "https://openrouter.ai/api/v1",
  anthropic: "https://api.anthropic.com/v1",
  google: "https://generativelanguage.googleapis.com/v1beta/openai",
  gemini: "https://generativelanguage.googleapis.com/v1beta/openai",
  deepseek: "https://api.deepseek.com/v1",
  mistral: "https://api.mistral.ai/v1",
  xai: "https://api.x.ai/v1",
};
const NON_CHAT_PROVIDERS = new Set(["image_generation", "video_generation", "audio_generation"]);
let connections = null;
async function loadConnections() {
  try {
    const result = await api("/connections");
    const list = Array.isArray(result) ? result : result?.items || result?.connections || [];
    connections = list.filter((conn) => conn && !NON_CHAT_PROVIDERS.has(conn.provider) && conn.model);
  } catch (error) {
    connections = [];
    marinara.log.warn("Could not list connections", error);
  }
  render();
}

function applyConnection(conn) {
  const vision = store.settings.vision;
  const base = (conn.baseUrl || COMPAT_BASE_URLS[conn.provider] || "").replace(/\/+$/, "");
  vision.baseUrl = conn.provider === "google" && !/\/openai$/.test(base) ? COMPAT_BASE_URLS.google : base;
  vision.model = conn.model;
  vision.connectionName = conn.name;
  persist();
  render();
  toast(`'${conn.name}'의 엔드포인트와 모델을 불러왔어요. API 키는 Marinara가 확장에 넘겨주지 않아서 직접 입력해야 해요.`);
}

function renderSettings() {
  const mode = store.settings.labelMode;
  const modeButton = (value, label) =>
    h(
      "button",
      {
        type: "button",
        class: `cam-btn${mode === value ? " cam-btn-primary" : ""}`,
        "aria-pressed": mode === value ? "true" : "false",
        onclick: () => {
          store.settings.labelMode = value;
          persist();
          render();
        },
      },
      label,
    );
  return h(
    "div",
    { class: "cam-settings" },
    h("div", { class: "cam-presets" }, modeButton("analyze", "분석만 (AI 없음)"), modeButton("ai", "AI 비전 모델")),
    mode === "analyze"
      ? h(
          "p",
          { class: "cam-muted" },
          "파일 이름(예: smile.png, 웃음_01.png)과 이미지에 저장된 생성 프롬프트(NovelAI·Stable Diffusion PNG 메타데이터, Marinara 생성 이미지 프롬프트)에서 감정 단서를 찾아 '미소 짓는 이름'처럼 붙여요. 단서가 없으면 비워두니 직접 적어주세요.",
        )
      : renderAiSettings(),
  );
}

function renderAiSettings() {
  const vision = store.settings.vision;
  if (connections === null) {
    connections = "loading";
    loadConnections();
  }
  const field = (label, key, type = "text", placeholder = "") =>
    h(
      "div",
      { class: "cam-field" },
      h("label", {}, label),
      h("input", {
        class: "cam-input",
        type,
        value: vision[key] || "",
        placeholder,
        autocomplete: "off",
        spellcheck: "false",
        onchange: (event) => {
          vision[key] = event.target.value.trim();
          persist();
        },
      }),
    );
  const connectionOptions = Array.isArray(connections) ? connections : [];
  return h(
    "div",
    { class: "cam-settings", style: "border-top:none;margin-top:0;padding-top:0" },
    h(
      "p",
      { class: "cam-muted" },
      "이미지를 볼 수 있는(비전) 모델의 OpenAI 호환 엔드포인트를 씁니다. 키는 이 확장의 저장소에만 보관되고, 이미지는 여기 입력한 서버로만 전송돼요.",
    ),
    h(
      "div",
      { class: "cam-field" },
      h("label", {}, "Marinara 연결에서 불러오기"),
      h(
        "select",
        {
          class: "cam-input",
          onchange: (event) => {
            const conn = connectionOptions.find((item) => item.id === event.target.value);
            if (conn) applyConnection(conn);
          },
        },
        h("option", { value: "" }, Array.isArray(connections) ? "연결 선택…" : "불러오는 중…"),
        connectionOptions.map((conn) =>
          h(
            "option",
            { value: conn.id, selected: vision.connectionName === conn.name },
            `${conn.name} — ${conn.model}`,
          ),
        ),
      ),
    ),
    h(
      "div",
      { class: "cam-presets" },
      VISION_PRESETS.map((preset) =>
        h(
          "button",
          {
            type: "button",
            class: "cam-btn",
            onclick: () => {
              vision.baseUrl = preset.baseUrl;
              vision.model = preset.model;
              vision.connectionName = "";
              persist();
              render();
            },
          },
          preset.label,
        ),
      ),
    ),
    field("엔드포인트 (Base URL)", "baseUrl", "text", "https://openrouter.ai/api/v1"),
    field("모델", "model", "text", "google/gemini-2.5-flash"),
    field("API 키", "apiKey", "password", "로컬 모델이면 비워두세요"),
  );
}

function renderPicker(state) {
  const available = view.gallery.filter((image) => !state.assets.some((asset) => asset.imageId === image.id));
  return h(
    "div",
    { class: "cam-card" },
    h(
      "div",
      { class: "cam-row" },
      h(
        "div",
        { class: "cam-row-text" },
        h("div", { class: "cam-row-title" }, "캐릭터 갤러리에서 선택"),
        h("p", { class: "cam-muted" }, "이미 갤러리에 있는 이미지를 에셋으로 등록해요."),
      ),
      h(
        "button",
        {
          type: "button",
          class: "cam-btn cam-btn-primary",
          disabled: view.picked.size === 0,
          onclick: () => {
            const images = view.gallery.filter((image) => view.picked.has(image.id));
            view.picked.clear();
            view.showPicker = false;
            const count = addGalleryImagesAsAssets(view.characterId, images);
            if (count) toast(`에셋 ${count}개를 추가했어요.`, "success");
          },
        },
        `${view.picked.size}개 추가`,
      ),
      h(
        "button",
        {
          type: "button",
          class: "cam-btn",
          onclick: () => {
            view.picked.clear();
            view.showPicker = false;
            render();
          },
        },
        "닫기",
      ),
    ),
    available.length
      ? h(
          "div",
          { class: "cam-picker-grid" },
          available.map((image) =>
            h(
              "button",
              {
                type: "button",
                class: "cam-pick",
                "aria-pressed": view.picked.has(image.id) ? "true" : "false",
                title: image.prompt || fileNameOf(image),
                onclick: () => {
                  if (view.picked.has(image.id)) view.picked.delete(image.id);
                  else view.picked.add(image.id);
                  render();
                },
              },
              h("img", { src: image.url, alt: "", loading: "lazy" }),
            ),
          ),
        )
      : h("div", { class: "cam-empty" }, "에셋으로 추가할 수 있는 갤러리 이미지가 없어요."),
  );
}

function renderAsset(characterId, state, asset) {
  const duplicate = asset.desc && state.assets.some((other) => other !== asset && other.desc === asset.desc);
  const labeling = view.labeling.has(asset.imageId);
  return h(
    "div",
    { class: "cam-asset" },
    h(
      "div",
      { class: "cam-asset-thumb" },
      h("img", { src: asset.url, alt: asset.desc || "", loading: "lazy" }),
      labeling
        ? h("span", { class: "cam-badge" }, "AI가 보는 중…")
        : duplicate
          ? h("span", { class: "cam-badge cam-badge-warn" }, "설명 중복")
          : !asset.desc
            ? h("span", { class: "cam-badge cam-badge-warn" }, "설명 필요")
            : null,
    ),
    h(
      "div",
      { class: "cam-asset-body" },
      h("input", {
        class: "cam-input",
        value: asset.desc,
        placeholder: `예: 미소 짓는 ${view.characterName || "캐릭터"}`,
        "aria-label": "에셋 설명",
        disabled: labeling,
        onchange: (event) => setDesc(characterId, asset, event.target.value),
        onkeydown: (event) => {
          if (event.key === "Enter") event.target.blur();
        },
      }),
      h(
        "div",
        { class: "cam-asset-actions" },
        h(
          "button",
          {
            type: "button",
            class: "cam-btn cam-btn-icon",
            title: `호출 문구 복사 ${assetCall(asset)}`,
            disabled: !asset.desc,
            onclick: () => copyText(assetCall(asset)),
          },
          icon("copy"),
        ),
        h(
          "button",
          {
            type: "button",
            class: "cam-btn cam-btn-icon",
            title: "이미지 마크다운 복사 (첫 메시지 등에 직접 넣기)",
            onclick: () => copyText(assetMarkdown(asset)),
          },
          icon("code"),
        ),
        h(
          "button",
          {
            type: "button",
            class: "cam-btn cam-btn-icon",
            title: "설명 자동으로 다시 짓기",
            disabled: labeling,
            onclick: () => autoLabel(characterId, [asset]),
          },
          icon("sparkles"),
        ),
        h(
          "button",
          {
            type: "button",
            class: "cam-btn cam-btn-icon cam-btn-danger",
            title: "에셋에서 제거 (갤러리 이미지는 남아요)",
            onclick: () => removeAsset(characterId, asset),
          },
          icon("trash"),
        ),
      ),
    ),
  );
}

function renderGuide(name) {
  const sample = name || "서진";
  return h(
    "div",
    { class: "cam-card cam-guide" },
    h("h4", {}, "어떻게 작동하나요?"),
    h(
      "p",
      {},
      "등록한 에셋 목록은 이 캐릭터에 연결된 숨김 로어북(항상 켜짐)으로 프롬프트에 들어가요. AI가 [img:설명]에 해당하는 이미지를 쓰면 채팅에 그 이미지가 표시돼요. 정규식이나 채팅별 설정은 필요 없어요.",
    ),
    h("pre", {}, `${sample}: *살짝 입꼬리가 올라간다* "...맛있어요?"\n\n[img:미소 짓는 ${sample}]  →  채팅에는 이미지로 표시`),
    h("h4", {}, "에셋 자동 사용"),
    h("ul", {}, h("li", {}, "켜면: AI가 알아서 장면에 맞는 이미지를 넣어요."), h("li", {}, "끄면(수동 호출만 사용): 프롬프트에 직접 쓴 규칙대로만 이미지를 넣어요.")),
    h("h4", {}, "수동 규칙 예시 (캐릭터 설명이나 출력 지침에 붙여넣기)"),
    h("pre", {}, `## 이미지 규칙\n- ${sample}이(가) 웃을 때: [img:미소 짓는 ${sample}]\n- 생각에 잠길 때: [img:창밖을 바라보는 ${sample}]\n- 기본 상태: [img:기본 ${sample}]`),
    h("h4", {}, "설명 작성 팁"),
    h("pre", {}, `❌ "이미지1"   ❌ "happy"\n⭕ "미소 짓는 ${sample}"   ⭕ "창밖을 바라보며 생각에 잠긴 ${sample}"`),
    h("p", {}, "AI는 이 설명을 보고 이미지를 고르니, 구체적일수록 정확해요. 자동 이름 붙이기를 켜면 업로드할 때 이 설명을 대신 적어줘요."),
    h("h4", {}, "참고"),
    h(
      "ul",
      {},
      h("li", {}, "이미지는 캐릭터 갤러리에 저장돼서 캐릭터 카드와 함께 내보내져요. 에셋에서 제거해도 갤러리 이미지는 남아요."),
      h("li", {}, "그룹 채팅에서는 이 캐릭터가 말할 때만 이 에셋이 사용돼요."),
      h("li", {}, "에셋이 많을수록 프롬프트 토큰이 늘어나요 (에셋당 약 30~50토큰)."),
    ),
  );
}

function render() {
  if (!panel) return;
  if (tabButton) {
    tabButton.className = `cam-tab ${TAB_BASE} ${view.active ? TAB_ON : TAB_OFF}`;
    tabButton.setAttribute("aria-pressed", view.active ? "true" : "false");
    const count = view.characterId ? charState(view.characterId).assets.length : 0;
    tabButton.querySelector(".cam-tab-count").textContent = String(count);
  }
  if (container) container.dataset.camActive = view.active ? "1" : "0";
  if (!view.active) return;

  // Preserve focus/scroll of an input being edited across re-renders.
  const focused = panel.contains(document.activeElement) ? document.activeElement : null;
  if (focused && (focused.tagName === "INPUT" || focused.tagName === "TEXTAREA")) return;

  const characterId = view.characterId;
  panel.replaceChildren();
  if (!characterId) {
    panel.append(h("div", { class: "cam-empty" }, "캐릭터를 먼저 저장하면 에셋을 등록할 수 있어요."));
    return;
  }
  const state = charState(characterId);
  const fileInput = h("input", {
    type: "file",
    accept: ACCEPTED_TYPES.join(","),
    multiple: true,
    hidden: true,
    onchange: (event) => {
      uploadFiles(event.target.files);
      event.target.value = "";
    },
  });

  const unnamed = state.assets.filter((asset) => !asset.desc && !view.labeling.has(asset.imageId));

  const sections = [
    h(
      "div",
      { class: "cam-head" },
      h(
        "div",
        {},
        h("h3", {}, "에셋"),
        h("p", { class: "cam-muted" }, "감정·상황별 이미지를 추가하면 AI가 채팅 중에 맞는 이미지를 보여줄 수 있어요."),
      ),
      h(
        "button",
        {
          type: "button",
          class: "cam-btn",
          onclick: () => {
            view.showGuide = !view.showGuide;
            render();
          },
        },
        icon("book"),
        view.showGuide ? "가이드 닫기" : "가이드",
      ),
    ),
    view.showGuide ? renderGuide(view.characterName) : null,
    h(
      "div",
      { class: "cam-card cam-row" },
      icon("image"),
      h(
        "div",
        { class: "cam-row-text" },
        h("div", { class: "cam-row-title" }, "에셋 자동 사용"),
        h("p", { class: "cam-muted" }, state.autoUse ? "AI가 상황에 맞는 이미지를 알아서 넣어요" : "수동 호출만 사용"),
      ),
      switchControl(state.autoUse, "에셋 자동 사용", () => {
        state.autoUse = !state.autoUse;
        persist();
        scheduleSync(characterId);
        render();
      }),
    ),
    h(
      "div",
      { class: "cam-card" },
      h(
        "div",
        { class: "cam-row" },
        icon("sparkles"),
        h(
          "div",
          { class: "cam-row-text" },
          h("div", { class: "cam-row-title" }, "자동 이름 붙이기"),
          h(
            "p",
            { class: "cam-muted" },
            !store.settings.autoLabel
              ? "꺼짐 — 파일 이름을 설명으로 사용해요"
              : store.settings.labelMode === "ai"
                ? `AI 비전 모델이 이미지를 보고 감정·상황을 적어줘요${store.settings.vision.model ? ` (${store.settings.vision.model})` : ""}`
                : "분석 모드 — 파일 이름과 이미지 프롬프트에서 감정을 찾아 적어줘요 (AI 없음)",
          ),
        ),
        h(
          "button",
          {
            type: "button",
            class: "cam-btn cam-btn-icon",
            title: "AI 설정",
            "aria-expanded": view.showSettings ? "true" : "false",
            onclick: () => {
              view.showSettings = !view.showSettings;
              render();
            },
          },
          icon("settings"),
        ),
        switchControl(store.settings.autoLabel, "자동 이름 붙이기", () => {
          store.settings.autoLabel = !store.settings.autoLabel;
          if (store.settings.autoLabel) view.showSettings = true;
          persist();
          render();
        }),
      ),
      view.showSettings ? renderSettings() : null,
    ),
    view.error ? h("div", { class: "cam-card cam-muted" }, `불러오기 실패: ${view.error}`) : null,
    status.message ? h("div", { class: "cam-muted" }, status.message) : null,
    h(
      "div",
      { class: "cam-section-title" },
      icon("image"),
      "감정/상황 에셋",
      unnamed.length
        ? h(
            "button",
            { type: "button", class: "cam-btn", onclick: () => autoLabel(characterId, unnamed) },
            icon("sparkles"),
            `설명 없는 ${unnamed.length}개 자동으로 채우기`,
          )
        : null,
      h("span", { class: "cam-count" }, `${state.assets.length} / ${MAX_ASSETS}`),
    ),
    h(
      "div",
      {
        class: "cam-drop",
        role: "button",
        tabindex: "0",
        onclick: (event) => {
          if (event.target.closest("button")) return;
          fileInput.click();
        },
        onkeydown: (event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            fileInput.click();
          }
        },
        ondragover: (event) => {
          event.preventDefault();
          event.currentTarget.classList.add("cam-dragover");
        },
        ondragleave: (event) => event.currentTarget.classList.remove("cam-dragover"),
        ondrop: (event) => {
          event.preventDefault();
          event.currentTarget.classList.remove("cam-dragover");
          uploadFiles(event.dataTransfer?.files);
        },
      },
      icon("imagePlus"),
      h(
        "div",
        { class: "cam-drop-title" },
        view.uploading ? `업로드 중… (${view.uploading})` : "이미지를 드래그하거나 클릭해서 업로드 (다중 선택 가능)",
      ),
      h("div", { class: "cam-muted" }, "PNG, JPG, WebP, GIF (최대 5MB)"),
      h(
        "div",
        { class: "cam-drop-actions" },
        h(
          "button",
          {
            type: "button",
            class: "cam-btn",
            onclick: () => {
              view.showPicker = !view.showPicker;
              view.picked.clear();
              render();
            },
          },
          icon("library"),
          "갤러리에서 선택",
        ),
      ),
      fileInput,
    ),
    view.showPicker ? renderPicker(state) : null,
    view.loading
      ? h("div", { class: "cam-empty" }, "불러오는 중…")
      : state.assets.length
        ? h(
            "div",
            { class: "cam-grid" },
            state.assets.map((asset) => renderAsset(characterId, state, asset)),
          )
        : null,
    h(
      "div",
      { class: "cam-card cam-row" },
      icon("info"),
      h(
        "div",
        { class: "cam-row-text" },
        h("div", { class: "cam-row-title" }, "권장 사양"),
        h("p", { class: "cam-muted" }, "비율 1:1 (1024 × 1024 이상) · 최대 5MB · jpg/png/webp"),
      ),
    ),
  ];
  // Native append() prints null as the text "null"; drop the hidden sections first.
  panel.append(...sections.filter(Boolean));
}

// ── Injection into the Character Gallery ─────────
function setActive(active) {
  view.active = active;
  render();
}

function inject() {
  const section = document.querySelector('section[data-editor-section="gallery"]');
  const tabRow = section ? findTabRow(section) : null;
  if (!tabRow) {
    if (container && !container.isConnected) {
      container = null;
      panel = null;
      tabButton = null;
    }
    return;
  }

  let changed = false;
  const nextContainer = tabRow.parentElement;
  if (container !== nextContainer || !tabButton?.isConnected || !panel?.isConnected) {
    container = nextContainer;
    tabRow.setAttribute("data-cam-tabrow", "");
    // Keep the section header and the tab row visible while the asset tab is active.
    for (const child of container.children) {
      child.setAttribute("data-cam-keep", "");
      if (child === tabRow) break;
    }
    tabButton = h(
      "button",
      { type: "button", class: `cam-tab ${TAB_BASE} ${TAB_OFF}`, "aria-pressed": "false" },
      h("span", { class: "cam-icon", style: "width:0.8rem;height:0.8rem;color:inherit", html: ICONS.image }),
      h("span", {}, "에셋"),
      h("span", { class: "cam-tab-count", style: "font-size:0.65rem;opacity:0.7" }, "0"),
    );
    tabButton.addEventListener("click", () => setActive(true));
    tabRow.appendChild(tabButton);
    tabRow.addEventListener(
      "click",
      (event) => {
        const button = event.target.closest("button");
        if (button && button !== tabButton && view.active) setActive(false);
      },
      true,
    );
    panel = h("div", { class: "cam-panel" });
    container.appendChild(panel);
    view.active = false;
    changed = true;
  }

  const characterId = resolveCharacterId(section);
  if (characterId !== view.characterId) {
    view.characterId = characterId;
    view.gallery = [];
    view.characterName = "";
    view.showPicker = false;
    view.picked.clear();
    status.message = "";
    if (characterId) loadCharacter(characterId);
    changed = true;
  }
  // Only redraw when the tab was (re)attached or the character changed; render() itself mutates the DOM.
  if (changed) render();
}

const isOwnNode = (node) =>
  node instanceof Element && (node.closest(".cam-panel") || node.closest(".cam-tab"));

let scheduled = false;
const observer = new MutationObserver((mutations) => {
  // Ignore our own redraws so they cannot retrigger inject() in a loop.
  if (mutations.every((mutation) => isOwnNode(mutation.target))) return;
  if (scheduled) return;
  scheduled = true;
  requestAnimationFrame(() => {
    scheduled = false;
    inject();
  });
});
observer.observe(document.body, { childList: true, subtree: true });
// The persisted character id can lag the UI by up to a second; re-check periodically.
const heartbeat = setInterval(inject, 1500);
inject();

marinara.onCleanup(() => {
  observer.disconnect();
  clearInterval(heartbeat);
  clearTimeout(persistTimer);
  for (const timer of syncTimers.values()) clearTimeout(timer);
  tabButton?.remove();
  panel?.remove();
  if (container) {
    delete container.dataset.camActive;
    for (const child of container.children) child.removeAttribute("data-cam-keep");
    container.querySelector("[data-cam-tabrow]")?.removeAttribute("data-cam-tabrow");
  }
});

marinara.log.info("Character Asset Manager loaded");
