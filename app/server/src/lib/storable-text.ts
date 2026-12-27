/**
 * Text Postgres cannot store: the NUL character, and half of a surrogate pair.
 * JSON, URLs and Excel files can all carry them, and the query then fails as a
 * 500 (#187, #188). A request that holds one is refused
 * (middlewares/unstorable-text.ts); a cell or file name is cleaned.
 */

// With the u flag a whole pair is one character, so Cs matches only a lone half.
const UNSTORABLE = /[\0\p{Cs}]/u
const EVERY_UNSTORABLE = new RegExp(UNSTORABLE, "gu")

export const isStorable = (text: string) => !UNSTORABLE.test(text)

/** For text out of an uploaded file, where the rest of it is still good. */
export const storable = (text: string) => text.replace(EVERY_UNSTORABLE, "")
