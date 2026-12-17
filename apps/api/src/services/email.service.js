import fs from 'node:fs';
import path from 'node:path';
import nodemailer from 'nodemailer';
import { env, emailConfigured } from '../config/env.js';
import {
  appEnv,
  emailDeliveryMode,
  isEmailAllowlisted,
  stagingSignupOtpRealEmailEnabled,
} from '../config/deployment.js';
import { logger } from '../config/logger.js';
import { ApiError } from '../utils/errors.js';
import {
  EMAIL_ASSET_CIDS,
  EMAIL_ASSETS_DIR,
  useCidEmailAssets,
} from './email-templates/emailLayout.js';
import { buildRedemptionInviteEmail } from './email-templates/redemptionInvite.template.js';
import { buildSurpriseGiftEmail } from './email-templates/surpriseGift.template.js';
import {
  buildManagerAssignmentEmail,
  buildManagerInviteEmail,
} from './email-templates/managerEmails.template.js';
import { buildDemoRequestConfirmationEmail } from './email-templates/demoRequestConfirmation.template.js';
import { buildSignupInviteEmail } from './email-templates/signupInvite.template.js';
import { buildBudgetAllocatedEmail } from './email-templates/budgetAllocated.template.js';
import { buildWalletApprovedEmail } from './email-templates/walletApproved.template.js';
import {
  buildNotificationEmail,
  buildOtpEmail,
  buildSignupVerificationEmail,
} from './email-templates/verification.template.js';

let transporter;
let captureTransporter;

export function resetEmailTransporters() {
  transporter = undefined;
  captureTransporter = undefined;
}

function hasLiveSmtp() {
  return Boolean(env.EMAIL_USER && env.EMAIL_PASSWORD);
}

function captureSmtpHost() {
  return String(env.EMAIL_CAPTURE_HOST || env.EMAIL_HOST || '').trim();
}

function getTransporter() {
  if (!transporter) {
    if (env.EMAIL_HOST && !env.EMAIL_SERVICE) {
      transporter = nodemailer.createTransport({
        host: env.EMAIL_HOST,
        port: env.EMAIL_PORT,
        secure: env.EMAIL_SECURE === 'true',
        auth: hasLiveSmtp()
          ? { user: env.EMAIL_USER, pass: env.EMAIL_PASSWORD.replace(/\s/g, '') }
          : undefined,
      });
    } else {
      transporter = nodemailer.createTransport({
        service: env.EMAIL_SERVICE,
        auth: {
          user: env.EMAIL_USER,
          pass: env.EMAIL_PASSWORD.replace(/\s/g, ''),
        },
      });
    }
  }
  return transporter;
}

function getCaptureTransporter() {
  if (!captureTransporter) {
    const host = captureSmtpHost();
    const port = env.EMAIL_CAPTURE_HOST ? env.EMAIL_CAPTURE_PORT : env.EMAIL_PORT;
    captureTransporter = nodemailer.createTransport({
      host,
      port,
      secure: false,
      ignoreTLS: true,
    });
  }
  return captureTransporter;
}

function parseRecipients(to) {
  if (Array.isArray(to)) {
    return to.flatMap((entry) => parseRecipients(entry));
  }
  return String(to || '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
}

export function appUrl(path = '') {
  const base = env.APP_URL.replace(/\/$/, '');
  const suffix = path.startsWith('/') ? path : `/${path}`;
  return `${base}${suffix}`;
}

/** Prefer a branded From header, e.g. "ShelfMerch" <support@shelfmerch.com>. */
function formatFromAddress(raw = '') {
  const value = String(raw || '').trim();
  if (!value) return value;
  // Already has a display name: Name <email@domain>
  if (/^[^<]+<\s*[^>]+>\s*$/.test(value)) return value;
  // Bare address — add ShelfMerch display name
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
    return `"ShelfMerch" <${value}>`;
  }
  return value;
}

/**
 * Local/dev only: inline brand images referenced via cid: in HTML.
 * Production uses HTTPS and never attaches these PNGs.
 */
function brandCidAttachments(html) {
  if (!useCidEmailAssets()) return [];
  const htmlStr = html ? String(html) : '';
  const out = [];
  for (const [filename, cid] of Object.entries(EMAIL_ASSET_CIDS)) {
    if (!htmlStr.includes(`cid:${cid}`)) continue;
    const filePath = path.join(EMAIL_ASSETS_DIR, filename);
    if (!fs.existsSync(filePath)) continue;
    out.push({
      filename,
      path: filePath,
      cid,
      contentDisposition: 'inline',
    });
  }
  return out;
}

/**
 * Send a transactional email via SMTP (Gmail when EMAIL_SERVICE=gmail).
 * Falls back to structured logging when credentials are not set (tests/dev).
 */
export async function sendEmail({ to, subject, text, html, attachments }) {
  const mode = emailDeliveryMode();
  const currentEnv = appEnv();

  if (mode === 'stub' || !emailConfigured()) {
    logger.info({ to, subject, text }, 'EMAIL (stub — set EMAIL_USER + EMAIL_PASSWORD)');
    return { success: true, provider: 'stub' };
  }

  const from = formatFromAddress(env.EMAIL_FROM || env.EMAIL_USER || 'noreply@shelfmerch.local');
  // Real attachments (PDFs, etc.) always pass through. Brand CID images only in local/dev.
  const normalized = Array.isArray(attachments)
    ? attachments
    : attachments
      ? [attachments]
      : [];
  const merged = [...normalized, ...brandCidAttachments(html)];

  // Capture mode (staging default) never sends real emails to unapproved recipients.
  // EMAIL_MODE=live on staging opts into normal SMTP for all recipients — no allowlist required.
  if (mode === 'capture') {
    const recipients = parseRecipients(to);
    const approved = recipients.filter((recipient) => isEmailAllowlisted(recipient));
    const unapproved = recipients.filter((recipient) => !isEmailAllowlisted(recipient));
    const captureHost = captureSmtpHost();
    let liveResult = null;
    let captureResult = null;

    if (approved.length && hasLiveSmtp()) {
      const info = await getTransporter().sendMail({
        from,
        to: approved.join(', '),
        subject,
        text,
        html,
        attachments: merged.length ? merged : undefined,
        headers: { 'X-ShelfMerch-Env': currentEnv },
      });
      liveResult = info;
      logger.info(
        { to: approved, subject, messageId: info.messageId, env: currentEnv },
        'Email sent to allowlisted test recipient',
      );
    }

    const toCapture = approved.length && !hasLiveSmtp() ? recipients : unapproved;
    if (toCapture.length) {
      if (captureHost) {
        const info = await getCaptureTransporter().sendMail({
          from,
          to: toCapture.join(', '),
          subject,
          text,
          html,
          attachments: merged.length ? merged : undefined,
          headers: {
            'X-ShelfMerch-Env': currentEnv,
            'X-ShelfMerch-Captured': 'true',
          },
        });
        captureResult = info;
        logger.info(
          { to: toCapture, subject, messageId: info.messageId, captureHost, env: currentEnv },
          'Email routed to capture-only SMTP',
        );
      } else {
        logger.warn(
          { to: toCapture, subject, env: currentEnv },
          'EMAIL blocked in non-production (recipient not in EMAIL_TEST_ALLOWLIST and no capture SMTP configured)',
        );
      }
    }

    if (liveResult) {
      return {
        success: true,
        provider: 'smtp',
        messageId: liveResult.messageId,
        capturedRecipients: toCapture,
      };
    }
    if (captureResult) {
      return {
        success: true,
        provider: 'capture_smtp',
        messageId: captureResult.messageId,
        capturedRecipients: toCapture,
      };
    }
    return {
      success: true,
      provider: 'captured',
      blocked: true,
      capturedRecipients: toCapture,
    };
  }

  const info = await getTransporter().sendMail({
    from,
    to,
    subject,
    text,
    html,
    attachments: merged.length ? merged : undefined,
  });

  logger.info({ to, subject, messageId: info.messageId }, 'Email sent');
  return { success: true, provider: 'smtp', messageId: info.messageId };
}

export async function sendOtpEmail(to, otp) {
  const { subject, text, html } = buildOtpEmail({ otp, minutes: 10 });

  try {
    return await sendEmail({ to, subject, text, html });
  } catch (err) {
    logger.error({ err, to }, 'OTP email send failed');
    throw new ApiError(502, 'Failed to send OTP email', 'EMAIL_SEND_FAILED');
  }
}

/**
 * Staging-only live SMTP path for signup verification OTPs. Never logs OTP or body HTML/text.
 */
async function sendLiveSignupVerificationEmail({ to, subject, text, html }) {
  if (!hasLiveSmtp()) {
    throw new ApiError(502, 'Failed to send verification email', 'EMAIL_SEND_FAILED');
  }
  const from = formatFromAddress(env.EMAIL_FROM || env.EMAIL_USER || 'noreply@shelfmerch.local');
  const merged = brandCidAttachments(html);
  try {
    const info = await getTransporter().sendMail({
      from,
      to,
      subject,
      text,
      html,
      attachments: merged.length ? merged : undefined,
      headers: {
        'X-ShelfMerch-Env': appEnv(),
        'X-ShelfMerch-Signup-Otp': 'staging-real',
      },
    });
    // OTP and email bodies are intentionally omitted from logs.
    logger.info(
      { to, subject, messageId: info.messageId, env: appEnv() },
      'Signup verification email sent via staging real-OTP SMTP',
    );
    return { success: true, provider: 'smtp', messageId: info.messageId };
  } catch (err) {
    logger.error({ err: err?.message || err, to }, 'Signup verification SMTP send failed');
    throw new ApiError(502, 'Failed to send verification email', 'EMAIL_SEND_FAILED');
  }
}

/**
 * Signup email verification — never logs OTP plaintext (including stub mode).
 */
export async function sendSignupVerificationEmail(to, otp) {
  const { subject, text, html } = buildSignupVerificationEmail({ otp, minutes: 2 });

  try {
    if (!emailConfigured()) {
      // Deliberately omit OTP / body from logs.
      logger.info({ to, subject }, 'EMAIL (stub) — signup verification dispatched (OTP redacted)');
      return { success: true, provider: 'stub' };
    }
    if (stagingSignupOtpRealEmailEnabled()) {
      return await sendLiveSignupVerificationEmail({ to, subject, text, html });
    }
    return await sendEmail({ to, subject, text, html });
  } catch (err) {
    if (err instanceof ApiError && err.code === 'EMAIL_SEND_FAILED') throw err;
    logger.error({ err: err?.message || err, to }, 'Signup verification email send failed');
    throw new ApiError(502, 'Failed to send verification email', 'EMAIL_SEND_FAILED');
  }
}

export async function sendPasswordResetEmail(to, token) {
  const link = appUrl(`/reset-password?token=${encodeURIComponent(token)}`);
  const { buildPasswordResetEmail } = await import('./email-templates/passwordReset.template.js');
  const { subject, text, html } = buildPasswordResetEmail({ link, minutes: 30 });

  try {
    return await sendEmail({ to, subject, text, html });
  } catch (err) {
    logger.error({ err, to }, 'Password reset email send failed');
  }
}

export async function sendInviteEmail(
  to,
  token,
  { name = '', departmentName = '', organizationName = '', roleTitle = '' } = {},
) {
  const link = appUrl(`/accept-invite?token=${token}`);
  const { subject, html, text } = buildManagerInviteEmail({
    name,
    email: to,
    departmentName,
    organizationName,
    roleTitle,
    link,
  });

  try {
    return await sendEmail({ to, subject, text, html });
  } catch (err) {
    logger.error({ err, to }, 'Invite email send failed');
  }
}

export async function sendManagerAssignmentEmail({
  to,
  name = '',
  departmentName = '',
  organizationName = '',
  roleTitle = '',
  link = '/login',
}) {
  const fullLink = link.startsWith('http') ? link : appUrl(link);
  const { subject, html, text } = buildManagerAssignmentEmail({
    name,
    email: to,
    departmentName,
    organizationName,
    roleTitle,
    link: fullLink,
  });

  try {
    return await sendEmail({ to, subject, text, html });
  } catch (err) {
    logger.warn({ err, to, subject }, 'Manager assignment email send failed');
    return { success: false, provider: 'smtp' };
  }
}

/**
 * Notify an active Entity Manager that additional budget was allocated.
 * Does not invite or reset credentials.
 */
export async function sendBudgetAllocatedEmail({
  to,
  recipientName = '',
  amount = 0,
  newBalance = null,
  departmentName = '',
  organizationName = '',
  link = '/app/wallets',
}) {
  const fullLink = link.startsWith('http') ? link : appUrl(link);
  const { subject, html, text } = buildBudgetAllocatedEmail({
    recipientName,
    amount,
    newBalance,
    departmentName,
    organizationName,
    link: fullLink,
  });

  try {
    return await sendEmail({ to, subject, text, html });
  } catch (err) {
    logger.warn({ err, to, subject }, 'Budget allocated email send failed');
    return { success: false, provider: 'smtp' };
  }
}

/**
 * Notify the wallet owner that platform finance approved their funding request
 * and credited funds to the organization wallet.
 */
export async function sendWalletApprovedEmail({
  to,
  recipientName = '',
  amount = 0,
  newBalance = null,
  walletName = '',
  organizationName = '',
  link = '/app/wallets',
}) {
  const fullLink = link.startsWith('http') ? link : appUrl(link);
  const { subject, html, text } = buildWalletApprovedEmail({
    recipientName,
    amount,
    newBalance,
    walletName,
    organizationName,
    link: fullLink,
  });

  try {
    return await sendEmail({ to, subject, text, html });
  } catch (err) {
    logger.warn({ err, to, subject }, 'Wallet approved email send failed');
    return { success: false, provider: 'smtp' };
  }
}

export async function sendRedemptionInviteEmail({
  to,
  recipientName = '',
  senderName = 'Your team',
  message = '',
  giftName = 'Your gift',
  companyName = 'your company',
  link = '',
  campaignType = 'kit',
  pointsScope = 'shop',
  shopName = '',
  shopLogoUrl = '',
  shopBannerTheme = '',
  shopBannerPreset = '',
  shopCurrencyMode = 'points',
}) {
  void shopLogoUrl;
  void shopBannerTheme;
  void shopBannerPreset;

  const { subject, html, text } = buildRedemptionInviteEmail({
    recipientName,
    senderName,
    message,
    giftName,
    companyName,
    link,
    campaignType,
    pointsScope,
    shopName,
    shopCurrencyMode,
  });

  try {
    return await sendEmail({ to, subject, text, html });
  } catch (err) {
    logger.warn({ err, to, subject }, 'Redemption invite email send failed');
    return { success: false, provider: 'smtp' };
  }
}

export async function sendSurpriseGiftEmail({
  to,
  recipientName = '',
  senderName = 'Your team',
  message = '',
  giftName = 'Your gift',
  companyName = 'your company',
}) {
  const { subject, html, text } = buildSurpriseGiftEmail({
    recipientName,
    senderName,
    message,
    giftName,
    companyName,
  });

  try {
    return await sendEmail({ to, subject, text, html });
  } catch (err) {
    logger.warn({ err, to, subject }, 'Surprise gift email send failed');
    return { success: false, provider: 'smtp' };
  }
}

export async function sendNotificationEmail({ to, title, body = '', link = '' }) {
  const fullLink = link ? (link.startsWith('http') ? link : appUrl(link)) : '';
  const { subject, text, html } = buildNotificationEmail({ title, body, link: fullLink });

  try {
    return await sendEmail({ to, subject, text, html });
  } catch (err) {
    logger.warn({ err, to, title }, 'Notification email send failed');
    return { success: false, provider: 'smtp' };
  }
}

/**
 * Confirmation email after a public demo-request lead is saved.
 * Does not throw — callers should treat lead persistence as the source of truth.
 */
export async function sendDemoRequestConfirmationEmail({
  to,
  fullName = '',
  companyName = '',
  workEmail = '',
  mobileNumber = '',
  requirement = '',
}) {
  const { subject, text, html } = buildDemoRequestConfirmationEmail({
    fullName,
    companyName,
    workEmail: workEmail || to,
    mobileNumber,
    requirement,
  });

  try {
    return await sendEmail({ to, subject, text, html });
  } catch (err) {
    logger.warn({ err, to, subject }, 'Demo request confirmation email send failed');
    return { success: false, provider: 'smtp' };
  }
}

/**
 * Sales/platform invite: allowlisted email gets a CTA to /signup (with query prefill).
 */
export async function sendSignupInviteEmail({
  to,
  fullName = '',
  companyName = '',
  link = '',
}) {
  const { subject, text, html } = buildSignupInviteEmail({
    fullName,
    companyName,
    email: to,
    link,
  });

  try {
    return await sendEmail({ to, subject, text, html });
  } catch (err) {
    logger.warn({ err, to, subject }, 'Signup invite email send failed');
    return { success: false, provider: 'smtp' };
  }
}
