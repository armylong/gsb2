'use strict';

/**
 * Command-line front-end for the streaming importer.
 *
 *   wslip-import [options] <file>        read one file ("-" reads stdin)
 *
 * Reads the input in bounded chunks and writes one NDJSON line per event
 * (records and diagnostics, interleaved in stream order).  Nothing is
 * buffered beyond the current record, so a multi-hundred-megabyte file can
 * be imported in constant memory.
 *
 * Options:
 *   --format dot-decimal|comma-decimal|auto   number dialect (default auto)
 *   --records-only                            suppress diagnostics
 *   --diagnostics-only                        suppress records
 *   --chunk-bytes N                           read granularity (default 65536)
 *   --max-record-bytes N                      per-record cap (default 4 MiB)
 *   --pretty                                  pretty-print JSON
 */

const fs = require('fs');
const { createImporter } = require('./importer');

function usage(stream) {
  stream.write(`usage: wslip-import [options] <file|->\n` +
    `  --format auto|dot-decimal|comma-decimal\n` +
    `  --records-only | --diagnostics-only\n` +
    `  --chunk-bytes N   (default 65536)\n` +
    `  --max-record-bytes N   (default 4194304)\n` +
    `  --pretty\n`);
}

function parseArgs(argv) {
  const opts = {
    format: 'auto',
    recordsOnly: false,
    diagnosticsOnly: false,
    chunkBytes: 65536,
    maxRecordBytes: 4 * 1024 * 1024,
    pretty: false,
    file: null,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--format') opts.format = argv[++i];
    else if (a === '--records-only') opts.recordsOnly = true;
    else if (a === '--diagnostics-only') opts.diagnosticsOnly = true;
    else if (a === '--chunk-bytes') opts.chunkBytes = Number(argv[++i]);
    else if (a === '--max-record-bytes') opts.maxRecordBytes = Number(argv[++i]);
    else if (a === '--pretty') opts.pretty = true;
    else if (a === '-h' || a === '--help') {
      usage(process.stdout);
      process.exit(0);
    } else if (a === '-') opts.file = '-';
    else if (a.startsWith('-') && a !== '-') throw new Error(`unknown option ${a}`);
    else if (opts.file === null) opts.file = a;
    else throw new Error(`unexpected argument ${a}`);
  }
  if (opts.file === null) throw new Error('missing input file (use "-" for stdin)');
  return opts;
}

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    usage(process.stderr);
    process.stderr.write(`${err.message}\n`);
    process.exit(2);
  }

  const importer = createImporter({
    numberFormat: opts.format,
    maxRecordBytes: opts.maxRecordBytes,
  });

  const write = (event) => {
    if (opts.recordsOnly && event.type !== 'record') return;
    if (opts.diagnosticsOnly && event.type !== 'diagnostic') return;
    process.stdout.write(JSON.stringify(event, null, opts.pretty ? 2 : 0) + '\n');
  };

  const source = opts.file === '-' ? process.stdin : fs.createReadStream(opts.file, {
    highWaterMark: opts.chunkBytes,
  });

  for await (const chunk of source) {
    for (const event of importer.push(chunk)) write(event);
  }
  for (const event of importer.end()) write(event);
}

if (require.main === module) {
  main().catch((err) => {
    process.stderr.write(`${err.stack || err}\n`);
    process.exit(1);
  });
}

module.exports = { parseArgs };
