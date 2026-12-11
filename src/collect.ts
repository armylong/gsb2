/**
 * Whole-input helpers for tests, previews and small logs.
 *
 * These collect events into a document. For large logs, drive
 * `KilnTrialParser` directly with `onEvent` so nothing is retained.
 */

import { KilnTrialParser } from './parser';
import type {
  Diagnostic,
  KilnPreview,
  ParseEvent,
  ParserOptions,
  PreviewSnapshot,
  RecipeEvent,
  SampleEvent,
  KilnEndEvent,
  KilnStartEvent,
} from './types';

export interface KilnDocument {
  kilns: DocumentKiln[];
  diagnostics: Diagnostic[];
  /** The final preview, as `preview()` would report it after `end()`. */
  preview: PreviewSnapshot;
}

export interface DocumentKiln {
  index: number;
  kilnNo: string;
  status: 'ok' | 'damaged' | 'missing';
  samples: SampleEvent[];
  recipes: RecipeEvent[];
  confirmedTemperatures: number[];
}

export interface CollectOptions extends ParserOptions {
  /** Feed the bytes in slices of this size. Default: one slice. */
  chunkBytes?: number;
}

export function collect(
  input: Uint8Array | string | Iterable<Uint8Array>,
  options: CollectOptions = {},
): KilnDocument {
  const kilns: DocumentKiln[] = [];
  const diagnostics: Diagnostic[] = [];
  const byIndex = new Map<number, DocumentKiln>();

  const parser = new KilnTrialParser({
    ...options,
    onEvent: (event) => {
      options.onEvent?.(event);
      switch (event.type) {
        case 'kiln-start': {
          const kiln: DocumentKiln = {
            index: event.kilnIndex,
            kilnNo: event.kilnNo,
            status: 'missing',
            samples: [],
            recipes: [],
            confirmedTemperatures: [],
          };
          kilns.push(kiln);
          byIndex.set(event.kilnIndex, kiln);
          break;
        }
        case 'sample': {
          byIndex.get(event.kilnIndex)?.samples.push(event);
          break;
        }
        case 'recipe': {
          byIndex.get(event.kilnIndex)?.recipes.push(event);
          break;
        }
        case 'kiln-end': {
          const kiln = byIndex.get(event.kilnIndex);
          if (kiln) {
            kiln.status = event.status;
            kiln.confirmedTemperatures = event.confirmedTemperatures;
          }
          break;
        }
        case 'diagnostic':
          diagnostics.push(event.diagnostic);
          break;
        default:
          break;
      }
    },
  });

  if (typeof input === 'string' || input instanceof Uint8Array) {
    const bytes = typeof input === 'string' ? Buffer.from(input, 'utf8') : input;
    const step = Math.max(1, options.chunkBytes ?? bytes.length);
    if (step >= bytes.length) {
      parser.write(bytes);
    } else {
      for (let at = 0; at < bytes.length; at += step) {
        parser.write(bytes.subarray(at, Math.min(bytes.length, at + step)));
      }
    }
  } else {
    for (const chunk of input) parser.write(chunk);
  }
  parser.end();

  return { kilns, diagnostics, preview: parser.preview() };
}

export async function collectAsync(
  source: AsyncIterable<Uint8Array>,
  options: CollectOptions = {},
): Promise<KilnDocument> {
  const events: ParseEvent[] = [];
  const parser = new KilnTrialParser({
    ...options,
    onEvent: (event) => {
      options.onEvent?.(event);
      events.push(event);
    },
  });
  for await (const chunk of source) parser.write(chunk);
  parser.end();
  return summarize(events, parser.preview());
}

/** Rebuild a document from a finished event list. */
export function summarize(events: ParseEvent[], preview: PreviewSnapshot): KilnDocument {
  const kilns: DocumentKiln[] = [];
  const diagnostics: Diagnostic[] = [];
  const byIndex = new Map<number, DocumentKiln>();
  for (const event of events) {
    switch (event.type) {
      case 'kiln-start': {
        const kiln: DocumentKiln = {
          index: (event as KilnStartEvent).kilnIndex,
          kilnNo: event.kilnNo,
          status: 'missing',
          samples: [],
          recipes: [],
          confirmedTemperatures: [],
        };
        kilns.push(kiln);
        byIndex.set(kiln.index, kiln);
        break;
      }
      case 'sample':
        byIndex.get(event.kilnIndex)?.samples.push(event);
        break;
      case 'recipe':
        byIndex.get(event.kilnIndex)?.recipes.push(event);
        break;
      case 'kiln-end': {
        const kiln = byIndex.get((event as KilnEndEvent).kilnIndex);
        if (kiln) {
          kiln.status = event.status;
          kiln.confirmedTemperatures = event.confirmedTemperatures;
        }
        break;
      }
      case 'diagnostic':
        diagnostics.push(event.diagnostic);
        break;
      default:
        break;
    }
  }
  return { kilns, diagnostics, preview };
}

export type { KilnPreview, SampleEvent, RecipeEvent, KilnEndEvent, KilnStartEvent };
