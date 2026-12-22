/**
 * What makes a password acceptable. Nothing here needs Node, so the page uses
 * the same rules to show them as someone types.
 */

/** Passwords people pick most often, which guessing tools try first. */
const COMMON = new Set([
  "password", "password1", "password12", "password123", "123456789", "1234567890", "qwertyuiop", "iloveyou", "11111111",
  "12345678", "qwerty123", "1q2w3e4r5t", "letmein123", "welcome123", "admin12345", "abc1234567", "passw0rd12", "football12",
  "monkey1234", "dragon1234", "sunshine12", "princess12", "baseball12", "superman12", "trustno1234", "specialise",
]);

export const MIN_LENGTH = 10;
export const MAX_LENGTH = 200;

export interface PasswordRule {
  id: "length" | "common" | "email";
  /** Written so it reads as a rule before it's met, and as done after. */
  text: string;
  met: boolean;
}

const easy = (password: string): boolean => {
  const lower = password.toLowerCase();
  return COMMON.has(lower) || /^(.)\1+$/.test(password) || /^(0123456789|1234567890|abcdefghij)/.test(lower);
};

const hasEmail = (password: string, email: string): boolean => {
  const local = email.trim().split("@")[0]?.toLowerCase() ?? "";
  return local.length >= 4 && password.toLowerCase().includes(local);
};

/** Each rule and whether the password meets it, for showing beside the field. */
export function passwordRules(password: string, email = ""): PasswordRule[] {
  return [
    { id: "length", text: `At least ${MIN_LENGTH} characters`, met: password.length >= MIN_LENGTH && password.length <= MAX_LENGTH },
    { id: "common", text: "Not a common password", met: password.length > 0 && !easy(password) },
    { id: "email", text: "Doesn't include your email address", met: password.length > 0 && !hasEmail(password, email) },
  ];
}

/** What's wrong with a password, in a sentence, or null if it's fine. */
export function passwordProblem(password: string, email = ""): string | null {
  if (password.length < MIN_LENGTH) return `Use at least ${MIN_LENGTH} characters.`;
  if (password.length > MAX_LENGTH) return `Use ${MAX_LENGTH} characters or fewer.`;
  if (easy(password)) return "That password is too easy to guess.";
  if (hasEmail(password, email)) return "Don't include your email address in the password.";
  return null;
}
