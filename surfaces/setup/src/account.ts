/** What the server asks of a first account, said before it is sent. The server judges it again. */
const PASSWORD_LEAST = 15;
const PASSWORD_MOST = 128;

export const isEmail = (text: string): boolean =>
  text.length <= 254 && /^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/u.test(text);

/** Characters as a person counts them, as the server does. */
const lengthOf = (password: string): number => [...password.normalize("NFKC")].length;

export function passwordLength(password: string): "good" | "long" | "short" {
  const length = lengthOf(password);
  return length < PASSWORD_LEAST ? "short" : length > PASSWORD_MOST ? "long" : "good";
}
