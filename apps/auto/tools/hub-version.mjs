#!/usr/bin/env node
// mobile-deploy-hub runs this hook from the repository root and owns git/release transactions.
import { readFileSync, writeFileSync } from 'node:fs';

const authority = 'apps/auto/app/build.gradle.kts';
const semver = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

try {
  const args = process.argv.slice(2);
  const bump = args.length === 2 && args[0] === 'bump' && ['patch', 'minor', 'major'].includes(args[1]);
  if (args.length && !bump) throw new Error('usage: hub-version.mjs [bump patch|minor|major]');
  const source = readFileSync(authority, 'utf8');
  const names = [...source.matchAll(/^(\s*versionName\s*=\s*)"([^"\r\n]*)"\s*$/gm)];
  const codes = [...source.matchAll(/^(\s*versionCode\s*=\s*)(\d+)\s*$/gm)];
  if (names.length !== 1 || codes.length !== 1) throw new Error('expected one literal versionName and versionCode in Auto Gradle authority');
  let version = names[0][2];
  let android_code = Number(codes[0][2]);
  if (!semver.test(version)) throw new Error('Auto versionName must be exactly X.Y.Z; normalize suffixes explicitly in source, never in the hook');
  const parts = version.split('.').map(Number);
  if (parts.some(n => !Number.isSafeInteger(n)) || !Number.isSafeInteger(android_code) || android_code < 1 || android_code > 2100000000) {
    throw new Error('Auto version or Android code is out of range');
  }
  if (bump) {
    const index = { major: 0, minor: 1, patch: 2 }[args[1]];
    parts[index] += 1;
    for (let i = index + 1; i < parts.length; i++) parts[i] = 0;
    android_code += 1;
    if (parts.some(n => !Number.isSafeInteger(n)) || android_code > 2100000000) throw new Error('Auto version or Android code would overflow');
    version = parts.join('.');
    const updated = source.replace(names[0][0], match => match.replace(`"${names[0][2]}"`, `"${version}"`))
      .replace(codes[0][0], match => match.replace(/\d+(\s*)$/, `${android_code}$1`));
    writeFileSync(authority, updated);
  }
  console.log(JSON.stringify({ version, android_code, ...(bump ? { files: [authority] } : {}) }));
} catch (error) {
  console.error(`hub-version: ${error.message}`);
  process.exitCode = 1;
}
