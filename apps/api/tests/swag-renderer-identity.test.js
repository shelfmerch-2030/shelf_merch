import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';

const spawn = vi.fn();
vi.mock('node:child_process', () => ({ spawn: (...args) => spawn(...args) }));

const {
  chromiumIdentity,
  chromeEnvironment,
  chromeSpawnOptions,
  ownRendererProfile,
  withSwagRenderer,
} = await import('../src/modules/copilot/swagRenderer.service.js');

const previous = {
  executable: process.env.SWAG_RENDERER_EXECUTABLE,
  uid: process.env.SWAG_RENDERER_UID,
  gid: process.env.SWAG_RENDERER_GID,
  home: process.env.SWAG_RENDERER_HOME,
  user: process.env.SWAG_RENDERER_USER,
  nodeEnv: process.env.NODE_ENV,
};
const rendererDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../renderer');

function fakeChild({ stderrText = '' } = {}) {
  const child = new EventEmitter();
  child.stderr = new EventEmitter();
  child.kill = vi.fn(() => {
    child.exitCode = 1;
    child.emit('exit', 1);
  });
  child.exitCode = null;
  queueMicrotask(() => {
    if (stderrText) child.stderr.emit('data', Buffer.from(stderrText));
    child.exitCode = 1;
    child.emit('exit', 1);
  });
  return child;
}

beforeAll(async () => {
  await fs.mkdir(rendererDirectory, { recursive: true });
  const bundle = 'globalThis.ShelfMerchSwagRenderer={};\n';
  const hash = crypto.createHash('sha256').update(bundle).digest('hex');
  await fs.writeFile(path.join(rendererDirectory, 'swag-renderer.js'), bundle);
  await fs.writeFile(path.join(rendererDirectory, 'manifest.json'), JSON.stringify({ bundleHash: hash, sources: {} }));
});

afterAll(async () => {
  await fs.rm(rendererDirectory, { recursive: true, force: true });
});

beforeEach(() => {
  spawn.mockReset();
  process.env.SWAG_RENDERER_EXECUTABLE = '/opt/shelfmerch-renderer/chrome-145/chrome';
  delete process.env.SWAG_RENDERER_UID;
  delete process.env.SWAG_RENDERER_GID;
  delete process.env.SWAG_RENDERER_HOME;
  delete process.env.SWAG_RENDERER_USER;
  process.env.NODE_ENV = 'production';
});

afterEach(() => {
  if (previous.executable === undefined) delete process.env.SWAG_RENDERER_EXECUTABLE;
  else process.env.SWAG_RENDERER_EXECUTABLE = previous.executable;
  if (previous.uid === undefined) delete process.env.SWAG_RENDERER_UID;
  else process.env.SWAG_RENDERER_UID = previous.uid;
  if (previous.gid === undefined) delete process.env.SWAG_RENDERER_GID;
  else process.env.SWAG_RENDERER_GID = previous.gid;
  if (previous.home === undefined) delete process.env.SWAG_RENDERER_HOME;
  else process.env.SWAG_RENDERER_HOME = previous.home;
  if (previous.user === undefined) delete process.env.SWAG_RENDERER_USER;
  else process.env.SWAG_RENDERER_USER = previous.user;
  process.env.NODE_ENV = previous.nodeEnv;
  vi.restoreAllMocks();
});

describe('chromiumIdentity', () => {
  it('uses shelfmerch-renderer UID/GID only when the API process is root on POSIX', () => {
    expect(chromiumIdentity({ platform: 'linux', getuid: () => 0 })).toEqual({ uid: 999, gid: 987 });
    expect(chromiumIdentity({ platform: 'linux', getuid: () => 1000 })).toBeNull();
    expect(chromiumIdentity({ platform: 'win32', getuid: () => 0 })).toBeNull();
    expect(chromiumIdentity({ platform: 'linux', getuid: null })).toBeNull();
  });

  it('honors explicit renderer UID/GID overrides under root', () => {
    expect(chromiumIdentity({
      platform: 'linux',
      getuid: () => 0,
      env: { SWAG_RENDERER_UID: '1234', SWAG_RENDERER_GID: '5678' },
    })).toEqual({ uid: 1234, gid: 5678 });
  });
});

describe('profile ownership and spawn options', () => {
  it('chowns the temporary profile for the renderer identity and leaves it alone otherwise', async () => {
    const profile = await fs.mkdtemp(path.join(path.resolve(await import('node:os').then((os) => os.tmpdir())), 'shelfmerch-render-'));
    const chown = vi.spyOn(fs, 'chown').mockResolvedValue();
    await ownRendererProfile(profile, { uid: 999, gid: 987 });
    expect(chown).toHaveBeenCalledWith(profile, 999, 987);
    chown.mockClear();
    await ownRendererProfile(profile, null);
    expect(chown).not.toHaveBeenCalled();
    await fs.rm(profile, { recursive: true, force: true });
  });

  it('adds uid/gid to Chrome spawn options only when dropping privileges', () => {
    expect(chromeSpawnOptions({ uid: 999, gid: 987 })).toMatchObject({
      windowsHide: true,
      uid: 999,
      gid: 987,
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    expect(chromeSpawnOptions(null)).toEqual({
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'pipe'],
    });
  });

  it('gives privilege-dropped Chromium a minimal home environment without root session or secrets', () => {
    const env = chromeEnvironment({ uid: 999, gid: 987 }, {
      HOME: '/root',
      USER: 'root',
      LOGNAME: 'root',
      XDG_RUNTIME_DIR: '/run/user/0',
      DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/0/bus',
      MONGO_URL: 'mongodb://secret',
      MONGODB_URI: 'mongodb://secret',
      OPENAI_API_KEY: 'sk-test',
      PATH: '/usr/bin',
      LANG: 'en_US.UTF-8',
    });
    expect(env).toEqual({
      HOME: '/var/lib/shelfmerch-renderer',
      USER: 'shelfmerch-renderer',
      LOGNAME: 'shelfmerch-renderer',
      PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
      LANG: 'C.UTF-8',
    });
    expect(env).not.toHaveProperty('XDG_RUNTIME_DIR');
    expect(env).not.toHaveProperty('DBUS_SESSION_BUS_ADDRESS');
    expect(env).not.toHaveProperty('MONGO_URL');
    expect(env).not.toHaveProperty('OPENAI_API_KEY');
    expect(chromeEnvironment(null)).toBeUndefined();
    expect(chromeSpawnOptions({ uid: 999, gid: 987 }).env).toEqual({
      HOME: '/var/lib/shelfmerch-renderer',
      USER: 'shelfmerch-renderer',
      LOGNAME: 'shelfmerch-renderer',
      PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
      LANG: 'C.UTF-8',
    });
    expect(chromeSpawnOptions(null).env).toBeUndefined();
  });
});

describe('withSwagRenderer startup and cleanup', () => {
  it('launches Chromium as the renderer user with an owned profile and without --no-sandbox', async () => {
    const chown = vi.spyOn(fs, 'chown').mockResolvedValue();
    let profile;
    spawn.mockImplementation((_executable, args, options) => {
      expect(args).not.toContain('--no-sandbox');
      expect(args).toEqual(expect.arrayContaining([
        '--headless=new',
        '--remote-debugging-address=127.0.0.1',
        '--remote-debugging-port=0',
      ]));
      profile = String(args.find((arg) => String(arg).startsWith('--user-data-dir='))).slice('--user-data-dir='.length);
      expect(options).toMatchObject({
        uid: 999,
        gid: 987,
        env: {
          HOME: '/var/lib/shelfmerch-renderer',
          USER: 'shelfmerch-renderer',
          LOGNAME: 'shelfmerch-renderer',
          PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
          LANG: 'C.UTF-8',
        },
      });
      expect(options.env).not.toHaveProperty('XDG_RUNTIME_DIR');
      expect(options.env).not.toHaveProperty('DBUS_SESSION_BUS_ADDRESS');
      expect(chown).toHaveBeenCalledWith(profile, 999, 987);
      return fakeChild({ stderrText: 'chrome_crashpad_handler: --database is required\n' });
    });

    const failure = await withSwagRenderer(async () => {}, { identity: { uid: 999, gid: 987 } }).then(
      () => { throw new Error('expected renderer startup failure'); },
      (error) => error,
    );
    expect(failure).toMatchObject({ code: 'SWAG_RENDERER_UNAVAILABLE' });
    expect(String(failure.cause?.message || failure.message)).toMatch(/crashpad|no-sandbox|exited before completion|sandbox enabled/i);
    expect(spawn).toHaveBeenCalledOnce();
    await expect(fs.access(profile)).rejects.toThrow();
  });

  it('keeps the current non-root identity, preserves sandbox flags, and cleans up after startup failure', async () => {
    const chown = vi.spyOn(fs, 'chown');
    let profile;
    spawn.mockImplementation((_executable, args, options) => {
      profile = String(args.find((arg) => String(arg).startsWith('--user-data-dir='))).slice('--user-data-dir='.length);
      expect(options.uid).toBeUndefined();
      expect(options.gid).toBeUndefined();
      expect(options.env).toBeUndefined();
      expect(args).not.toContain('--no-sandbox');
      return fakeChild({ stderrText: 'chrome failed to start\n' });
    });

    await expect(withSwagRenderer(async () => {}, { identity: null })).rejects.toMatchObject({
      code: 'SWAG_RENDERER_UNAVAILABLE',
    });
    expect(chown).not.toHaveBeenCalled();
    await expect(fs.access(profile)).rejects.toThrow();
  });
});