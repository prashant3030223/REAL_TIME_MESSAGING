export type PasswordRequirements = {
  minLength: boolean;
  hasNumber: boolean;
  hasSymbol: boolean;
};

export function getPasswordRequirements(password: string): PasswordRequirements {
  return {
    minLength: password.length >= 8,
    hasNumber: /\d/.test(password),
    hasSymbol: /[^A-Za-z0-9]/.test(password),
  };
}

export function isPasswordStrong(password: string): boolean {
  const requirements = getPasswordRequirements(password);
  return password.length <= 128 &&
    requirements.minLength &&
    requirements.hasNumber &&
    requirements.hasSymbol;
}

export function getPasswordStrength(password: string): {
  score: number;
  label: string;
} {
  if (!password) return { score: 0, label: "" };

  const requirements = getPasswordRequirements(password);
  const metCount = Object.values(requirements).filter(Boolean).length;
  return {
    score: metCount === 3 ? 4 : metCount,
    label: metCount === 0 ? "Weak strength" : metCount === 1 ? "Weak strength" : metCount === 2 ? "Fair strength" : "Strong strength",
  };
}