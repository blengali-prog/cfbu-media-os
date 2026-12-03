import { z } from "zod";

/**
 * A post spec is everything one draft needs: the format, the copy, the photos with their
 * license details, the sources and the caption. The daily batch (or Sami, on demand) writes a
 * spec; scripts/make-post.ts validates it against the brand rules and renders it.
 */

export const PhotoRef = z.object({
  /** Local path to the image Sami downloaded or supplied. Leave out while the photo is pending. */
  file: z.string().optional(),
  /** Where Sami can grab it (e.g. the Imagn image page) while the photo is pending. */
  link: z.string().url().optional(),
  provider: z.enum(["imagn", "getty", "ap", "team-supplied", "owned"]),
  imageId: z.string().min(1),                         // provider's image number, for the license record
  credit: z.string().min(3),                          // e.g. "Kirby Lee-Imagn Images"
  focusX: z.number().min(0).max(1).optional(),
  focusY: z.number().min(0).max(1).optional(),
});
export type PhotoRef = z.infer<typeof PhotoRef>;

const Source = z.object({ name: z.string().min(2), url: z.string().url().optional() });
const photoKey = z.string();

const CarouselSlide = z.discriminatedUnion("role", [
  z.object({ role: z.literal("cover"), hook: z.string(), photo: photoKey, swipe: z.enum(["left", "right"]).optional() }),
  z.object({ role: z.literal("story"), headline: z.string().optional(), detail: z.string().optional(), photo: photoKey }),
  z.object({ role: z.literal("closer"), form: z.enum(["headline", "headline+detail", "detail"]), headline: z.string().optional(), detail: z.string().optional(), photo: photoKey }),
]);

const Card = z.object({
  form: z.enum(["plain", "branded"]).default("plain"),
  text: z.string(),
  photo: photoKey,
  mediaAspect: z.union([z.number().positive(), z.literal("fill")]).optional(),
  bold: z.boolean().optional(),
});

export const PostSpec = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/, "kebab-case id"),
  story: z.string().min(5),                           // one line: what happened
  sources: z.array(Source),
  photos: z.record(z.string(), PhotoRef).default({}),
  caption: z.string(),
  post: z.discriminatedUnion("format", [
    z.object({ format: z.literal("story-carousel"), slides: z.array(CarouselSlide) }),
    z.object({ format: z.literal("tweet-card"), cards: z.array(Card) }),
    z.object({ format: z.literal("rankings-top25"), teams: z.array(z.string()), label: z.string(), kicker: z.string().optional(), title: z.string().optional() }),
    z.object({ format: z.literal("rankings-watch"), kicker: z.string(), title: z.tuple([z.string(), z.string()]).optional(),
      rows: z.array(z.object({ name: z.string(), team: z.string(), pos: z.string() })), featured: z.object({ photo: photoKey, caption: z.string() }) }),
  ]),
});
export type PostSpec = z.infer<typeof PostSpec>;
