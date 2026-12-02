// PageReader contract: one page image in, sentences, illustration notes and warnings out.
import type { PageReadResult } from '@wonderpages/shared';

export interface PageImage {
  bytes: Uint8Array;
  /** `image/jpeg`, `image/png` or `image/webp`. */
  mimeType: string;
}

export interface PageReadOptions {
  signal?: AbortSignal;
}

export interface PageReader {
  /** The model id that reads pages (reported by the status route). */
  readonly model: string;
  read(image: PageImage, opts?: PageReadOptions): Promise<PageReadResult>;
}

export type PageReaderErrorCode =
  | 'PAGE_READER_UNAVAILABLE' // no key configured
  | 'PAGE_READER_AUTH' // the provider rejected the key
  | 'PAGE_READER_REQUEST_REJECTED' // 4xx other than auth/rate limit (definite)
  | 'PAGE_READER_RATE_LIMITED' // 429 after the retry (transient)
  | 'PAGE_READER_UPSTREAM' // 5xx after the retry (transient)
  | 'PAGE_READER_TIMEOUT' // transient
  | 'PAGE_READER_NETWORK' // transient
  | 'PAGE_READER_BLOCKED' // the provider declined to read the image (definite)
  | 'PAGE_READER_INVALID_RESPONSE'; // not valid JSON or not the agreed shape (definite)

/** A scrubbed failure. `transient` tells the caller that retrying later may succeed. */
export class PageReaderError extends Error {
  constructor(
    readonly code: PageReaderErrorCode,
    message: string,
    readonly transient: boolean,
    readonly httpStatus?: number,
  ) {
    super(message);
    this.name = 'PageReaderError';
  }
}
