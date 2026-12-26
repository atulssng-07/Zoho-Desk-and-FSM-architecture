/**
 * Guard: real secrets must never be committed. .env.example may hold only empty values
 * (or the obvious placeholder "change-this-password"); .env must stay ignored by git.
 * (Added after ERPNext keys were once committed to .env.example — Dec 2026.)
 */
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const PLACEHOLDERS = new Set(['', 'change-this-password']);

describe('secrets guard', () => {
  it('.env.example has no secret values', () => {
    const filled = readFileSync('.env.example', 'utf8')
      .split('\n')
      .map((l) => /^([A-Z0-9_]*(KEY|SECRET|PASS|TOKEN|PASSWORD)[A-Z0-9_]*)=(.*)$/.exec(l.trim()))
      .filter((m): m is RegExpExecArray => !!m && !PLACEHOLDERS.has(m[3]!.trim()))
      .map((m) => m[1]); // names only — never print the value
    expect(filled, `Put real values in .env (not committed), not in .env.example: ${filled.join(', ')}`).toEqual([]);
  });

  it('.env and other secret files are ignored by git', () => {
    let out = '';
    try {
      out = execSync('git check-ignore .env .env.production secrets/x.json server.key', { encoding: 'utf8' });
    } catch (e) {
      out = String((e as { stdout?: string }).stdout ?? '');
    }
    expect(out.split('\n').filter(Boolean).sort()).toEqual(['.env', '.env.production', 'secrets/x.json', 'server.key']);
  });
});
