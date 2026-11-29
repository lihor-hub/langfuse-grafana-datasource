import { checkTool, requireSafe } from './updater-proposal.mjs';

export async function responseBytes(response, limit) {
  requireSafe(response.ok && response.body);
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      size += value.length;
      requireSafe(size <= limit);
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks);
  } finally {
    await reader.cancel().catch(() => {});
  }
}
export async function boundedFetch(url, limit, options = {}) {
  try {
    return await responseBytes(
      await fetch(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(30_000) }),
      limit
    );
  } catch {
    throw new Error('Updater network request failed.');
  }
}
export function registryPackage(input = 'latest') {
  if (typeof input === 'object') {
    requireSafe(input?.name === '@grafana/create-plugin');
    const result = { version: input.version, tarball: input.dist?.tarball, integrity: input.dist?.integrity };
    checkTool(result);
    return result;
  }
  requireSafe(input === 'latest' || /^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(input));
  return boundedFetch(`https://registry.npmjs.org/@grafana%2fcreate-plugin/${input}`, 256 * 1024)
    .then((bytes) => registryPackage(JSON.parse(bytes.toString('utf8'))))
    .then((result) => {
      requireSafe(input === 'latest' || result.version === input);
      return result;
    });
}
export function githubApi(token, fetcher = fetch) {
  requireSafe(typeof token === 'string' && token.length > 0);
  const api = async (method, path, body) => {
    try {
      requireSafe(
        ['GET', 'POST'].includes(method) &&
          /^\/(?:repos\/[A-Za-z0-9_./-]+(?:\?[^\s]*)?|graphql)$/.test(path) &&
          !path.includes('..')
      );
      const response = await fetcher(`https://api.github.com${path}`, {
        method,
        redirect: 'error',
        signal: AbortSignal.timeout(30_000),
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          'Content-Type': 'application/json',
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      if (response.status === 404 && method === 'GET') {
        return null;
      }
      return JSON.parse((await responseBytes(response, 8 * 1024 * 1024)).toString('utf8'));
    } catch {
      throw new Error('Updater GitHub request failed.');
    }
  };
  api.download = async (path) => {
    try {
      requireSafe(/^\/repos\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/actions\/artifacts\/[1-9][0-9]*\/zip$/.test(path));
      const response = await fetcher(`https://api.github.com${path}`, {
        redirect: 'manual',
        signal: AbortSignal.timeout(30_000),
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json' },
      });
      requireSafe(response.status === 302);
      const destination = new URL(response.headers.get('location'));
      requireSafe(
        destination.protocol === 'https:' &&
          !destination.username &&
          !destination.password &&
          /(?:\.blob\.core\.windows\.net|\.githubusercontent\.com|\.actions\.githubusercontent\.com)$/.test(
            destination.hostname
          )
      );
      // Signed transport URL is never logged; do not forward the API token to it.
      return await responseBytes(
        await fetcher(destination, { redirect: 'error', signal: AbortSignal.timeout(30_000) }),
        4 * 1024 * 1024
      );
    } catch {
      throw new Error('Updater artifact request failed.');
    }
  };
  return api;
}
