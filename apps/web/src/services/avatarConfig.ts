export type AvatarConfig = {
  version: 1;
  faceShape: "oval" | "round" | "square";
  skinTone: string;
  freckles: "none" | "light" | "dense";
  eyeStyle: "round" | "almond" | "sleepy";
  eyeColor: string;
  noseStyle: "button" | "small" | "long";
  eyebrowStyle: "soft" | "arched" | "bold";
  mouthStyle: "smile" | "full" | "thin";
  earStyle: "round" | "pointed" | "long";
  hairStyle: number;
  hairColor: string;
  facialHair: "none" | "stubble" | "beard" | "mustache";
  glasses: "none" | "round" | "square" | "sunglasses";
  earrings: "none" | "studs" | "hoops";
  cap: "none" | "baseball" | "beanie";
  clothing: "tshirt" | "shirt" | "hoodie";
  clothingColor: string;
  bodyShape: "slim" | "regular" | "broad";
  expression: "happy" | "sad" | "angry" | "laughing" | "surprised";
};

export const DEFAULT_AVATAR_CONFIG: AvatarConfig = {
  version: 1,
  faceShape: "oval",
  skinTone: "#d99b72",
  freckles: "none",
  eyeStyle: "round",
  eyeColor: "#3b241b",
  noseStyle: "small",
  eyebrowStyle: "soft",
  mouthStyle: "smile",
  earStyle: "round",
  hairStyle: 4,
  hairColor: "#30201d",
  facialHair: "none",
  glasses: "none",
  earrings: "none",
  cap: "none",
  clothing: "hoodie",
  clothingColor: "#6366f1",
  bodyShape: "regular",
  expression: "happy",
};
