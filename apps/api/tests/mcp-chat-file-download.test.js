import { Readable } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { resolvePublicHostname } from '../src/modules/copilot/copilotExternalListingMedia.js';
import { CHAT_UPLOADS, downloadChatFile } from '../src/modules/mcp/chatFileUpload.js';

vi.hoisted(async () => {
  const { readFileSync } = await import('node:fs');
  const { parse } = await import('dotenv');
  const template = parse(readFileSync(new URL('../../../deploy/env.staging.template', import.meta.url)));
  // Pattern covers oaisdmntpr*; verifiedtestregion is an explicit extra used by these tests.
  const accounts = String(template.MCP_OPENAI_AZURE_FILE_ACCOUNTS || '').trim();
  vi.stubEnv('MCP_OPENAI_AZURE_FILE_ACCOUNTS',
    accounts ? ` verifiedtestregion , ${accounts}` : 'verifiedtestregion');
});

const signedPath = '/file-test?signature=private';
const cdn = 'files-us.oaiusercontent.com';
const centralUs = 'oaisdmntprcentralus.blob.core.windows.net';
const eastUs3 = 'oaisdmntpreastus3.blob.core.windows.net';
const australiaEast = 'oaisdmntpraustraliaeast.blob.core.windows.net';
const indiaSouthCentral = 'oaisdmntprindiasocentral.blob.core.windows.net';
const westUs3 = 'oaisdmntprwestus3.blob.core.windows.net';
const publicAddress = { address: '1.1.1.1', family: 4 };
const pngBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function file(downloadUrl) {
  return { file_id: 'file-test', download_url: downloadUrl, file_name: 'artwork.png', mime_type: 'image/png' };
}

function response(statusCode = 200, headers = {}, body = pngBytes) {
  return Object.assign(Readable.from([body]), { statusCode, headers });
}

describe('ChatGPT file download host policy', () => {
  it.each(['files.oaiusercontent.com', cdn, centralUs, eastUs3, australiaEast, indiaSouthCentral, westUs3,
    'oaisdmntprnortheu.blob.core.windows.net', 'oaisdmntprdenmarkeast.blob.core.windows.net',
    'oaisdmntprotherregion.blob.core.windows.net', 'oaisdmntprnortheu2.blob.core.windows.net',
    'oaisdmntprdenmarkeast2.blob.core.windows.net', 'oaisdmntpreastus30.blob.core.windows.net',
    'verifiedtestregion.blob.core.windows.net'])(
    'downloads from %s using a pinned public address',
    async host => {
      const resolveHost = vi.fn(async () => [publicAddress]);
      const request = vi.fn(async () => response());
      await expect(downloadChatFile(CHAT_UPLOADS.artwork, file('https://' + host + signedPath), {
        resolveHost, request,
      })).resolves.toMatchObject({ buffer: pngBytes, originalname: 'artwork.png', mimetype: 'image/png' });
      expect(resolveHost).toHaveBeenCalledExactlyOnceWith(host);
      const [[url, address, signal]] = request.mock.calls;
      expect(url.href).toBe('https://' + host + signedPath);
      expect(address).toEqual(publicAddress);
      expect(signal.aborted).toBe(false);
    },
  );

  it.each([
    'https://example.org/file',
    'https://oaiusercontent.com/file',
    'https://notoaiusercontent.com/file',
    'https://files.oaiusercontent.com.example.org/file',
    'https://files..oaiusercontent.com/file',
    'https://files.oaiusercontent.com@127.0.0.1/file',
    'https://user:pass@files.oaiusercontent.com/file',
    'https://127.0.0.1/file',
    'https://[::1]/file',
    'http://files.oaiusercontent.com/file',
    'https://files.oaiusercontent.com:8443/file',
    'https://files.oaiusercontent.com/file#fragment',
    'https://anotheraccount.blob.core.windows.net/file',
    'https://oaisdmntprdenmarkeast.blob.core.windows.net.example.org/file',
    'https://oaisdmntprindiasocentral.blob.core.windows.net.example.org/file',
    'https://verifiedtestregion2.blob.core.windows.net/file',
    'https://oaisdmntpreastus3.blob.core.windows.net.example.org/file',
    'https://oaisdmntprcentralus.privatelink.blob.core.windows.net/file',
    'https://oaisdmntprcentralus.blob.core.windows.net.example.org/file',
    'http://oaisdmntprcentralus.blob.core.windows.net/file',
    'https://openaiaccount.blob.core.windows.net/file',
    'https://oaisdmnt.blob.core.windows.net/file',
    // Exceeds Azure's 24-char account limit (oaisdmntpr + suffix must be ≤24).
    'https://oaisdmntprindiasocentral2.blob.core.windows.net/file',
  ])('blocks %s before DNS lookup', async url => {
    const resolveHost = vi.fn();
    const request = vi.fn();
    await expect(downloadChatFile(CHAT_UPLOADS.artwork, file(url), { resolveHost, request }))
      .rejects.toMatchObject({ code: 'FILE_HOST_NOT_ALLOWED' });
    expect(resolveHost).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });

  it('adds only the hostname to diagnostics for a rejected signed URL', async () => {
    await expect(downloadChatFile(CHAT_UPLOADS.artwork, file('https://example.org' + signedPath)))
      .rejects.toMatchObject({ details: { downloadHost: 'example.org' } });
  });

  it.each([
    { address: '127.0.0.1', family: 4 },
    { address: '10.0.0.1', family: 4 },
    { address: '169.254.169.254', family: 4 },
    { address: 'fc00::1', family: 6 },
    { address: '::ffff:127.0.0.1', family: 6 },
  ])('rejects a mixed public and blocked DNS response containing $address', async blocked => {
    const lookup = async () => [publicAddress, blocked];
    const request = vi.fn();
    await expect(downloadChatFile(CHAT_UPLOADS.artwork, file('https://' + eastUs3 + signedPath), {
      resolveHost: host => resolvePublicHostname(host, lookup),
      request,
    })).rejects.toMatchObject({ code: 'FILE_DOWNLOAD_FAILED', details: { stage: 'dns_no_public_address' } });
    expect(request).not.toHaveBeenCalled();
  });

  it.each(['https://files.oaiusercontent.com/file', 'https://169.254.169.254/'])(
    'never follows a redirect to %s',
    async location => {
      const redirected = response(302, { location });
      const request = vi.fn(async () => redirected);
      await expect(downloadChatFile(CHAT_UPLOADS.artwork, file('https://' + eastUs3 + signedPath), {
        resolveHost: async () => [publicAddress], request,
      })).rejects.toMatchObject({ code: 'FILE_DOWNLOAD_FAILED', details: { stage: 'http_response', httpStatus: 302 } });
      expect(redirected.destroyed).toBe(true);
      expect(request).toHaveBeenCalledOnce();
    },
  );

  it.each([[403, 'FILE_LINK_EXPIRED'], [503, 'FILE_DOWNLOAD_FAILED']])('records upstream HTTP %i safely', async (status, code) => {
    await expect(downloadChatFile(CHAT_UPLOADS.artwork, file('https://' + eastUs3 + signedPath), {
      resolveHost: async () => [publicAddress], request: async () => response(status),
    })).rejects.toMatchObject({ code, details: { stage: 'http_response', httpStatus: status } });
  });

  it('separates request errors from HTTP responses without retaining the exception', async () => {
    await expect(downloadChatFile(CHAT_UPLOADS.artwork, file('https://' + eastUs3 + signedPath), {
      resolveHost: async () => [publicAddress], request: async () => { throw new Error(signedPath); },
    })).rejects.toMatchObject({ code: 'FILE_DOWNLOAD_FAILED', details: { stage: 'https_request', timedOut: false } });
  });

  it.each([{ 'content-length': '8' }, {}])('enforces the byte limit with headers %j', async headers => {
    await expect(downloadChatFile({ ...CHAT_UPLOADS.artwork, maxMb: 0.000001 }, file('https://' + cdn + signedPath), {
      resolveHost: async () => [publicAddress], request: async () => response(200, headers),
    })).rejects.toMatchObject({ code: 'FILE_TOO_LARGE' });
  });
});
