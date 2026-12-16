/** Which version of a film a file is, read from its name: "Extended", "Director's Cut", "Encore".
 * Pure text, no database: lib/versions.ts groups the versions of one film, lib/artwork.ts looks a
 * film up without them. */

type Edition = { label: string | ((m: RegExpMatchArray) => string); pattern: string };

const KIND = "(?: (?:cut|edition|version|release))";
const TERMS: Edition[] = [
  { label: "Extended", pattern: `extended${KIND}?` },
  { label: "Director's Cut", pattern: "director'?s?'? cut" },
  { label: "Theatrical", pattern: `theatrical${KIND}?` },
  { label: "OTT", pattern: `ott${KIND}?` },
  { label: "Unrated", pattern: `unrated${KIND}?` },
  { label: "Uncut", pattern: `uncut${KIND}?` },
  { label: "Uncensored", pattern: `uncensored${KIND}?` },
  { label: "Final Cut", pattern: "(?:the )?final cut" },
  { label: "Ultimate", pattern: `ultimate${KIND}` },
  { label: "Special Edition", pattern: `special${KIND}` },
  { label: "International", pattern: `international${KIND}` },
  { label: "Alternate", pattern: `alternat(?:e|ive)(?: (?:ending|cut|version))` },
  { label: "Anniversary Edition", pattern: "(?:\\d+(?:st|nd|rd|th) )?anniversary(?: edition)?" },
  { label: "Remastered", pattern: "remaster(?:ed)?" },
  { label: "Reloaded", pattern: `reloaded${KIND}?` },
  { label: "Redux", pattern: "redux" },
  { label: "Encore", pattern: "encore" },
  { label: "IMAX", pattern: `imax${KIND}?` },
  { label: "Open Matte", pattern: "open matte" },
  { label: (m) => `Version ${(m[1] ?? m[2]).toUpperCase()}`, pattern: "(?:(?:version|ver)[ -]?([a-d1-9])|cut[ -]?([a-d]))" },
];
const EDITIONS = TERMS.map((e) => ({ ...e, pattern: `(?<![a-z0-9])${e.pattern}(?![a-z0-9'])` }));

/** "{edition-Family Cut}", the way media servers have a version named outright. */
const NAMED = /\{edition-([^}]{1,40})\}/i;

const plain = (raw: string) => raw.replace(/[’‘]/g, "'").replace(/[._]+/g, " ").replace(/\s+/g, " ");

/** The version a name says it is, or null. A word that belongs to the film's own title isn't one:
 * "Uncut Gems" is no uncut version, and "The Matrix Reloaded" isn't a reloaded Matrix. */
export function editionOf(raw: string | null | undefined, title?: string | null): string | null {
  if (!raw) return null;
  const named = raw.match(NAMED)?.[1].trim();
  if (named) return named;
  const text = plain(raw);
  const own = title ? plain(title) : "";
  const found = EDITIONS.flatMap(({ label, pattern }) => {
    const m = text.match(new RegExp(pattern, "i"));
    if (!m || new RegExp(pattern, "i").test(own)) return [];
    return [{ at: m.index!, label: typeof label === "string" ? label : label(m) }];
  });
  return found.sort((a, b) => a.at - b.at).map((f) => f.label).join(" ") || null;
}

/** A title to search for without the version in it: "Weapons Extended Cut" → "Weapons". The same
 * text back when it names none, or when there's nothing else to it. */
export function withoutEdition(query: string): string {
  let text = plain(query.replace(NAMED, " "));
  for (const { pattern } of EDITIONS) text = text.replace(new RegExp(pattern, "gi"), " ");
  text = text.replace(/\s+/g, " ").replace(/^[\s:–-]+|[\s:–-]+$/g, "");
  return text || query;
}

const QUALITIES: [RegExp, string][] = [
  [/(?<![a-z0-9])(?:2160p|4k|uhd)(?![a-z0-9])/i, "4K"],
  [/(?<![a-z0-9])1080p(?![a-z0-9])/i, "1080p"],
  [/(?<![a-z0-9])720p(?![a-z0-9])/i, "720p"],
  [/(?<![a-z0-9])(?:480p|576p)(?![a-z0-9])/i, "480p"],
];
const LANGUAGES = ["Hindi", "Tamil", "Telugu", "Malayalam", "Kannada", "Bengali", "Marathi", "Punjabi", "English", "Korean", "Japanese"];

/** What else in a file's name tells two copies of one film apart, when neither says which version
 * it is: where the copy is from, its size, its languages. */
export const FILE_TRAITS: ((driveName: string) => string | null)[] = [
  (name) =>
    /(?<![a-z0-9])web[ .-]?(?:dl|rip)(?![a-z0-9])/i.test(name) ? "OTT" : /(?<![a-z0-9])(?:blu[ .-]?ray|brrip|bdrip|bdremux)(?![a-z0-9])/i.test(name) ? "Blu-ray" : null,
  (name) => QUALITIES.find(([pattern]) => pattern.test(name))?.[1] ?? null,
  (name) => LANGUAGES.filter((l) => new RegExp(`(?<![a-z])${l}(?![a-z])`, "i").test(name)).join(" + ") || null,
];
