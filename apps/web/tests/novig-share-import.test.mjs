import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
// #178 retires the ticket OCR parser, so test its removal rather than a dead UI.
const html = readFileSync(new URL('../public/live-monitor.html', import.meta.url), 'utf8');
test('retired Live Monitor contains no ticket parsing, OCR, storage mutation, or polling scripts', () => {
 assert.match(html, /Live Monitor retired/);
 assert.doesNotMatch(html, /<script\b|<form\b|<input\b|parseNovig|Tesseract|localStorage|setInterval|\/api\/live-monitor/i);
 assert.match(html, /href="\/"/);
});
