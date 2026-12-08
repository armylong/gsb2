#!/usr/bin/env node
// One-time asset build: synthesize word + example-sentence audio for each entry.
// Requires macOS `say` and `afconvert`. Output goes to public/audio/.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const root = path.dirname(path.dirname(new URL(import.meta.url).pathname));
const data = JSON.parse(fs.readFileSync(path.join(root, "data/entries.json"), "utf8"));
const outDir = path.join(root, "public/audio");
fs.mkdirSync(outDir, { recursive: true });
const tmpDir = fs.mkdtempSync("/tmp/entry-audio-");

function render(text, dest) {
  const wav = path.join(tmpDir, "tmp.wav");
  execFileSync("say", ["-v", "Samantha", "--data-format=LEI16@22050", "-o", wav, text]);
  execFileSync("afconvert", ["-f", "m4af", "-d", "aac", "-b", "32000", wav, dest]);
}

let made = 0;
for (const e of data.entries) {
  const wordDest = path.join(outDir, `${e.id}-word.m4a`);
  const sentenceDest = path.join(outDir, `${e.id}-sentence.m4a`);
  if (!fs.existsSync(wordDest)) { render(e.title, wordDest); made++; }
  if (!fs.existsSync(sentenceDest)) { render(e.example, sentenceDest); made++; }
}
console.log(`wrote ${made} audio files to public/audio`);
