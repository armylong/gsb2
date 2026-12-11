// Control build entry: the earlier behaviour, where the footage bundle was
// part of the visitor's first screen.
//
// The `reels` and `createEngine` imports are intentionally retained even
// though this page never plays video: they are what makes the control build's
// first screen co-load the player and reel data, which is the byte baseline
// `npm run measure` compares against. It is a measurement fixture, not a
// deployment target — the lean build is production.
import { start } from './main.js';
import * as guide from '../guide/guide-copy.js';
import * as reels from '../host/reel-catalog.js';
import { createEngine } from '../host/video-engine.js';

start({ guide, reels, createEngine });
