export type MemojiAvatar = {
  id: string;
  label: string;
  url: string;
};

export const MEMOJI_AVATARS: MemojiAvatar[] = [
  { id: "boy", label: "Boy", url: "/avatars/boy.png" },
  { id: "mouse", label: "Mouse", url: "/avatars/mouse.png" },
  { id: "octopus", label: "Octopus", url: "/avatars/octopus.png" },
  { id: "cow", label: "Cow", url: "/avatars/cow.png" },
  { id: "giraffe", label: "Giraffe", url: "/avatars/giraffe.png" },
  { id: "shark", label: "Shark", url: "/avatars/shark.png" },
  { id: "owl", label: "Owl", url: "/avatars/owl.png" },
  { id: "boar", label: "Boar", url: "/avatars/boar.png" },
  { id: "monkey", label: "Monkey", url: "/avatars/monkey.png" },
  { id: "robot", label: "Robot", url: "/avatars/robot.png" },
  { id: "cat", label: "Cat", url: "/avatars/cat.png" },
  { id: "dog", label: "Dog", url: "/avatars/dog.png" },
  { id: "alien", label: "Alien", url: "/avatars/alien.png" },
  { id: "fox", label: "Fox", url: "/avatars/fox.png" },
  { id: "poop", label: "Poop", url: "/avatars/poop.png" },
  { id: "pig", label: "Pig", url: "/avatars/pig.png" },
  { id: "panda", label: "Panda", url: "/avatars/panda.png" },
  { id: "rabbit", label: "Rabbit", url: "/avatars/rabbit.png" },
  { id: "chicken", label: "Chicken", url: "/avatars/chicken.png" },
  { id: "unicorn", label: "Unicorn", url: "/avatars/unicorn.png" },
  { id: "lion", label: "Lion", url: "/avatars/lion.png" },
  { id: "dragon", label: "Dragon", url: "/avatars/dragon.png" },
  { id: "skull", label: "Skull", url: "/avatars/skull.png" },
  { id: "bear", label: "Bear", url: "/avatars/bear.png" },
  { id: "tiger", label: "Tiger", url: "/avatars/tiger.png" },
  { id: "koala", label: "Koala", url: "/avatars/koala.png" },
  { id: "dino", label: "Dino", url: "/avatars/dino.png" },
  { id: "ghost", label: "Ghost", url: "/avatars/ghost.png" },
];

export let DEFAULT_AVATAR = "/avatars/boy.png";

function createAvatarDataUrl(id: string): string {
  const emojiById: Record<string, string> = {
    boy: "👦",
    mouse: "🐭",
    octopus: "🐙",
    cow: "🐮",
    giraffe: "🦒",
    shark: "🦈",
    owl: "🦉",
    boar: "🐗",
    monkey: "🐵",
    robot: "🤖",
    cat: "🐱",
    dog: "🐶",
    alien: "👽",
    fox: "🦊",
    poop: "💩",
    pig: "🐷",
    panda: "🐼",
    rabbit: "🐰",
    chicken: "🐔",
    unicorn: "🦄",
    lion: "🦁",
    dragon: "🐉",
    skull: "💀",
    bear: "🐻",
    tiger: "🐯",
    koala: "🐨",
    dino: "🦖",
    ghost: "👻",
  };
  const emoji = emojiById[id] ?? "🙂";
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="160" height="160" viewBox="0 0 160 160">
    <text x="80" y="128" text-anchor="middle" font-family="Apple Color Emoji, Segoe UI Emoji, Noto Color Emoji, sans-serif" font-size="112">${emoji}</text>
  </svg>`;
  return `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`;
}

for (const avatar of MEMOJI_AVATARS) {
  avatar.url = createAvatarDataUrl(avatar.id);
}
DEFAULT_AVATAR = MEMOJI_AVATARS[0]!.url;
export const AVATAR_PRESETS = MEMOJI_AVATARS.map((avatar) => avatar.url);

export function getSafeAvatar(avatarUrl?: string | null, nameSeed?: string): string {
  if (avatarUrl?.startsWith("/avatars/")) {
    const id = avatarUrl.split("/").pop()?.replace(".png", "").replace(".svg", "");
    return MEMOJI_AVATARS.find((avatar) => avatar.id === id)?.url ?? MEMOJI_AVATARS[0]!.url;
  }
  if (!avatarUrl || avatarUrl.includes("unsplash.com")) {
    if (nameSeed) {
      let hash = 0;
      for (let i = 0; i < nameSeed.length; i++) {
        hash = (hash << 5) - hash + nameSeed.charCodeAt(i);
        hash |= 0;
      }
      const index = Math.abs(hash) % MEMOJI_AVATARS.length;
      return MEMOJI_AVATARS[index]!.url;
    }
    return MEMOJI_AVATARS[0]!.url;
  }
  return avatarUrl;
}
