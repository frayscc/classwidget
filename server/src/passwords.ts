import {argon2Sync, randomBytes, timingSafeEqual} from "node:crypto";

const derive = (password: string, salt: Buffer) => argon2Sync("argon2id", {
  message: password, nonce: salt, parallelism: 1, tagLength: 32, memory: 32768, passes: 3
});
export const passwords = {
  hash(password: string): string {
    const salt = randomBytes(16);
    return ["argon2id-v1", salt.toString("base64url"), derive(password, salt).toString("base64url")].join("$");
  },
  verify(password: string, stored?: string): boolean {
    const [algorithm, encodedSalt, encodedHash] = stored?.split("$") ?? [];
    const parsed = Buffer.from(encodedSalt ?? "", "base64url");
    const valid = algorithm === "argon2id-v1" && parsed.length === 16;
    const actual = derive(password, valid ? parsed : Buffer.alloc(16));
    const expected = Buffer.from(encodedHash ?? "", "base64url");
    return valid && actual.length === expected.length && timingSafeEqual(actual, expected);
  }
};
