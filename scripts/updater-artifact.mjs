import { inflateRawSync, crc32 } from 'node:zlib';
import { createHash } from 'node:crypto';
import { appendFile, mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { context, LIMITS, parseProposal, requireSafe } from './updater-proposal.mjs';
import { githubApi } from './updater-transport.mjs';

// This is deliberately NOT a general ZIP extractor. No archive path is ever written.
// The upload-artifact ZIP contract here is exactly one regular proposal.json member.
export function unpackProposal(bytes) {
  try {
    requireSafe(Buffer.isBuffer(bytes) && bytes.length >= 98 && bytes.length <= LIMITS.zip);
    const end = bytes.length - 22;
    requireSafe(bytes.readUInt32LE(end) === 0x06054b50 && bytes.readUInt16LE(end + 20) === 0);
    requireSafe(
      bytes.readUInt16LE(end + 4) === 0 &&
        bytes.readUInt16LE(end + 6) === 0 &&
        bytes.readUInt16LE(end + 8) === 1 &&
        bytes.readUInt16LE(end + 10) === 1
    );
    const central = bytes.readUInt32LE(end + 16);
    const length = bytes.readUInt32LE(end + 12);
    requireSafe(central > 30 && central + length === end && bytes.readUInt32LE(central) === 0x02014b50);
    const flags = bytes.readUInt16LE(central + 8);
    const method = bytes.readUInt16LE(central + 10);
    const checksum = bytes.readUInt32LE(central + 16);
    const compressed = bytes.readUInt32LE(central + 20);
    const size = bytes.readUInt32LE(central + 24);
    const nameLength = bytes.readUInt16LE(central + 28);
    const extraLength = bytes.readUInt16LE(central + 30);
    const commentLength = bytes.readUInt16LE(central + 32);
    const attributes = bytes.readUInt32LE(central + 38);
    const mode = attributes >>> 16;
    requireSafe([0, 0o100600, 0o100644].includes(mode) && !(attributes & 0x10));
    requireSafe(bytes.readUInt16LE(central + 34) === 0 && bytes.readUInt32LE(central + 42) === 0);
    requireSafe(46 + nameLength + extraLength + commentLength === length && extraLength <= 1024 && commentLength === 0);
    const filename = bytes.subarray(central + 46, central + 46 + nameLength);
    requireSafe(filename.equals(Buffer.from('proposal.json')) && (flags & ~0x808) === 0 && [0, 8].includes(method));
    requireSafe(size > 0 && size <= LIMITS.json && compressed > 0 && compressed <= LIMITS.zip);
    requireSafe(
      bytes.readUInt32LE(0) === 0x04034b50 &&
        bytes.readUInt16LE(4) <= 20 &&
        bytes.readUInt16LE(6) === flags &&
        bytes.readUInt16LE(8) === method
    );
    const localNameLength = bytes.readUInt16LE(26);
    const localExtraLength = bytes.readUInt16LE(28);
    requireSafe(
      localNameLength === nameLength && localExtraLength <= 1024 && bytes.subarray(30, 30 + nameLength).equals(filename)
    );
    const start = 30 + nameLength + localExtraLength;
    const stop = start + compressed;
    requireSafe(stop <= central);
    if (flags & 8) {
      let descriptor = stop;
      if (bytes.readUInt32LE(descriptor) === 0x08074b50) {
        descriptor += 4;
      }
      requireSafe(
        descriptor + 12 === central &&
          bytes.readUInt32LE(descriptor) === checksum &&
          bytes.readUInt32LE(descriptor + 4) === compressed &&
          bytes.readUInt32LE(descriptor + 8) === size
      );
    } else {
      requireSafe(
        stop === central &&
          bytes.readUInt32LE(14) === checksum &&
          bytes.readUInt32LE(18) === compressed &&
          bytes.readUInt32LE(22) === size
      );
    }
    const output =
      method === 8
        ? inflateRawSync(bytes.subarray(start, stop), { maxOutputLength: LIMITS.json })
        : bytes.subarray(start, stop);
    requireSafe(output.length === size && crc32(output) === checksum);
    return output;
  } catch {
    throw new Error('Updater artifact rejected.');
  }
}
export async function receiveProposal(expected, api, download) {
  try {
    context(expected);
    const prefix = `/repos/${expected.repository}/actions`;
    const run = await api('GET', `${prefix}/runs/${expected.run}`);
    requireSafe(
      run?.head_sha === expected.base &&
        run.head_branch === 'main' &&
        run.path === '.github/workflows/cp-update.yml' &&
        ['schedule', 'workflow_dispatch'].includes(run.event)
    );
    const result = await api('GET', `${prefix}/runs/${expected.run}/artifacts?per_page=100`);
    requireSafe(
      Number.isInteger(result?.total_count) &&
        result.total_count <= 20 &&
        Array.isArray(result.artifacts) &&
        result.artifacts.length === result.total_count
    );
    const artifacts = result.artifacts.filter((artifact) => artifact.name === 'create-plugin-proposal');
    requireSafe(artifacts.length === 1);
    const artifact = artifacts[0];
    requireSafe(
      Number.isSafeInteger(artifact.id) &&
        artifact.id > 0 &&
        artifact.expired === false &&
        Number.isInteger(artifact.size_in_bytes) &&
        artifact.size_in_bytes > 0 &&
        artifact.size_in_bytes <= LIMITS.zip
    );
    requireSafe(String(artifact.workflow_run?.id) === expected.run && artifact.workflow_run.head_sha === expected.base);
    requireSafe(typeof artifact.digest === 'string' && /^sha256:[a-f0-9]{64}$/.test(artifact.digest));
    const archive = await download(`${prefix}/artifacts/${artifact.id}/zip`);
    requireSafe(
      Buffer.isBuffer(archive) &&
        archive.length <= LIMITS.zip &&
        `sha256:${createHash('sha256').update(archive).digest('hex')}` === artifact.digest
    );
    const bytes = unpackProposal(archive);
    parseProposal(bytes, expected);
    return bytes;
  } catch {
    throw new Error('Updater artifact rejected.');
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  (async () => {
    const expected = context({
      repository: process.env.EXPECTED_REPOSITORY,
      base: process.env.EXPECTED_BASE,
      run: process.env.EXPECTED_RUN,
    });
    const api = githubApi(process.env.GITHUB_TOKEN);
    const bytes = await receiveProposal(expected, api, api.download);
    const parsed = parseProposal(bytes, expected);
    await mkdir(dirname(process.env.PROPOSAL_FILE));
    await writeFile(process.env.PROPOSAL_FILE, bytes, { mode: 0o600, flag: 'wx' });
    await appendFile(process.env.GITHUB_OUTPUT, `changed=${parsed.changes.length > 0 ? 'true' : 'false'}\n`);
    console.log('Updater artifact: validated data only.');
  })().catch(() => {
    console.error('Updater artifact rejected; no generated files were extracted.');
    process.exitCode = 1;
  });
}
