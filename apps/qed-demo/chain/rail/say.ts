/** The wallet service's lines go out through here and nowhere else (ASVS 5.0 V16.4.1): escaped by the one shared function, then printed. */
import { visible } from "../log-safe.ts";

export const say = (level: "info" | "error", line: string): void => { (level === "error" ? console.error : console.log)(visible(line)); };
