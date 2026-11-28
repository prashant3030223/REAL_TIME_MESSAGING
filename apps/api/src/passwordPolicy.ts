export function isPasswordStrong(password: string): boolean {
  return password.length >= 8 &&
    password.length <= 128 &&
    /\d/.test(password) &&
    /[^A-Za-z0-9]/.test(password);
}