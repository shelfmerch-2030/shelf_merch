import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const nodemailerMock = vi.hoisted(() => {
  const transports = [];
  const createTransport = vi.fn((config) => {
    const sendMail = vi.fn(async (mail) => ({ messageId: `msg-${transports.length + 1}`, mail, config }));
    const entry = { config, sendMail };
    transports.push(entry);
    return { sendMail };
  });
  return { transports, createTransport };
});

vi.mock('nodemailer', () => ({
  default: { createTransport: nodemailerMock.createTransport },
  createTransport: nodemailerMock.createTransport,
}));

import * as envModule from '../src/config/env.js';
import { stagingSignupOtpRealEmailEnabled } from '../src/config/deployment.js';
import {
  resetEmailTransporters,
  sendEmail,
  sendPasswordResetEmail,
  sendSignupVerificationEmail,
} from '../src/services/email.service.js';
import { logger } from '../src/config/logger.js';

const env = envModule.env;
const saved = {};
const setEnv = (patch) => {
  for (const [k, v] of Object.entries(patch)) {
    if (!(k in saved)) saved[k] = env[k];
    env[k] = v;
  }
};

beforeEach(() => {
  resetEmailTransporters();
  nodemailerMock.transports.length = 0;
  nodemailerMock.createTransport.mockClear();
});

afterEach(() => {
  vi.restoreAllMocks();
  for (const [k, v] of Object.entries(saved)) env[k] = v;
  for (const k of Object.keys(saved)) delete saved[k];
  resetEmailTransporters();
});

const stagingSmtp = {
  NODE_ENV: 'production',
  APP_ENV: 'staging',
  EMAIL_MODE: undefined,
  EMAIL_USER: 'staging@shelfmerch.com',
  EMAIL_PASSWORD: 'smtp-secret-password',
  EMAIL_FROM: 'staging@shelfmerch.com',
  EMAIL_CAPTURE_HOST: '',
  EMAIL_HOST: '',
  EMAIL_TEST_ALLOWLIST: '',
};

describe('staging signup OTP real-email opt-in', () => {
  it('sends signup verification OTP via live SMTP when STAGING_SIGNUP_OTP_REAL_EMAIL=true', async () => {
    setEnv({ ...stagingSmtp, STAGING_SIGNUP_OTP_REAL_EMAIL: 'true' });
    expect(stagingSignupOtpRealEmailEnabled()).toBe(true);
    const infoSpy = vi.spyOn(logger, 'info');

    const result = await sendSignupVerificationEmail('new.user@example.com', '847291');
    expect(result).toMatchObject({ success: true, provider: 'smtp' });
    expect(nodemailerMock.transports).toHaveLength(1);
    const mail = nodemailerMock.transports[0].sendMail.mock.calls[0][0];
    expect(mail.to).toBe('new.user@example.com');
    expect(mail.text).toContain('847291');
    expect(mail.headers['X-ShelfMerch-Signup-Otp']).toBe('staging-real');

    const logged = JSON.stringify(infoSpy.mock.calls);
    expect(logged).not.toContain('847291');
    expect(logged).not.toContain('smtp-secret-password');
    expect(logged).not.toContain(mail.html);
  });

  it('keeps allowlist/capture blocking when the staging OTP opt-in is disabled', async () => {
    setEnv({ ...stagingSmtp, STAGING_SIGNUP_OTP_REAL_EMAIL: 'false' });
    expect(stagingSignupOtpRealEmailEnabled()).toBe(false);

    const result = await sendSignupVerificationEmail('new.user@example.com', '847291');
    expect(result).toMatchObject({ success: true, provider: 'captured', blocked: true });
    expect(nodemailerMock.transports).toHaveLength(0);
  });

  it('returns EMAIL_SEND_FAILED when staging real-OTP SMTP rejects the message', async () => {
    setEnv({ ...stagingSmtp, STAGING_SIGNUP_OTP_REAL_EMAIL: 'true' });
    nodemailerMock.createTransport.mockImplementationOnce((config) => {
      const sendMail = vi.fn(async () => {
        throw new Error('SMTP 550 rejected');
      });
      const entry = { config, sendMail };
      nodemailerMock.transports.push(entry);
      return { sendMail };
    });
    const errorSpy = vi.spyOn(logger, 'error');

    await expect(sendSignupVerificationEmail('new.user@example.com', '847291')).rejects.toMatchObject({
      code: 'EMAIL_SEND_FAILED',
      status: 502,
    });
    const logged = JSON.stringify(errorSpy.mock.calls);
    expect(logged).not.toContain('847291');
    expect(logged).not.toContain('smtp-secret-password');
  });

  it('does not bypass allowlist for password reset or other staging emails when OTP opt-in is enabled', async () => {
    setEnv({ ...stagingSmtp, STAGING_SIGNUP_OTP_REAL_EMAIL: 'true' });
    expect(stagingSignupOtpRealEmailEnabled()).toBe(true);

    const invite = await sendEmail({
      to: 'invitee@example.com',
      subject: 'You are invited',
      text: 'Join ShelfMerch',
    });
    expect(invite).toMatchObject({ success: true, provider: 'captured', blocked: true });

    await sendPasswordResetEmail('reset@example.com', 'reset-token-value');
    expect(nodemailerMock.transports).toHaveLength(0);
  });

  it('ignores the staging OTP opt-in in production', async () => {
    setEnv({
      ...stagingSmtp,
      APP_ENV: 'production',
      STAGING_SIGNUP_OTP_REAL_EMAIL: 'true',
    });
    expect(stagingSignupOtpRealEmailEnabled()).toBe(false);

    const result = await sendSignupVerificationEmail('customer@company.com', '847291');
    expect(result).toMatchObject({ success: true, provider: 'smtp' });
    expect(nodemailerMock.transports[0].sendMail.mock.calls[0][0].to).toBe('customer@company.com');
    expect(nodemailerMock.transports[0].sendMail.mock.calls[0][0].headers?.['X-ShelfMerch-Signup-Otp']).toBeUndefined();
  });
});