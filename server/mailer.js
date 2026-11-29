import nodemailer from 'nodemailer';
import { config } from './config.js';

export const outbox = []; // used by automated tests only

let smtpTransport;

const escapeHtml = value => String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);

function senderDetails(value) {
  const match = String(value).match(/^\s*(.*?)\s*<([^>]+)>\s*$/);
  return match ? { name: match[1].replace(/^"|"$/g, ''), email: match[2] } : { name: 'RapidResQ', email: String(value).trim() };
}

export async function sendViaBrevo(to, subject, text, { apiKey = config.brevoApiKey, from = config.mailFrom, fetchImpl = fetch } = {}) {
  if (!apiKey || !from || !to) return false;
  try {
    const response = await fetchImpl('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { accept: 'application/json', 'api-key': apiKey, 'content-type': 'application/json' },
      body: JSON.stringify({
        sender: senderDetails(from),
        to: [{ email: to }],
        subject,
        textContent: text,
        htmlContent: `<html><body style="font-family:Arial,sans-serif;color:#0b1f33"><h2>${escapeHtml(subject)}</h2><pre style="font:inherit;white-space:pre-wrap">${escapeHtml(text)}</pre></body></html>`
      }),
      signal: AbortSignal.timeout(10000)
    });
    if (!response.ok) {
      console.error('Email send failed via Brevo: HTTP', response.status);
      return false;
    }
    return true;
  } catch (error) {
    console.error('Email send failed via Brevo:', error.message);
    return false;
  }
}

function getSmtpTransport() {
  if (!smtpTransport) {
    const { host, port, user, pass } = config.smtp;
    smtpTransport = nodemailer.createTransport({
      host,
      port,
      secure: port === 465,
      auth: { user, pass }
    });
  }
  return smtpTransport;
}

/** Send through configured SMTP first, with Google Apps Script as a fallback. */
export async function sendMail(to, subject, text) {
  if (config.env === 'test') {
    outbox.push({ to, subject, text });
    return true;
  }

  const brevoFirst = config.mailProvider === 'brevo';
  if (brevoFirst && config.brevoApiKey && await sendViaBrevo(to, subject, text)) return true;

  const { host, user, pass, from } = config.smtp;
  if (host && user && pass) {
    try {
      const result = await getSmtpTransport().sendMail({ from, to, subject, text });
      if (result.accepted?.length && !result.rejected?.length) return true;
      console.error('Email send failed: SMTP did not accept the recipient.');
    } catch (err) {
      console.error('Email send failed via SMTP:', err.message);
    }
  }

  if (!brevoFirst && config.brevoApiKey && await sendViaBrevo(to, subject, text)) return true;

  const scriptUrl = process.env.GOOGLE_SCRIPT_URL;
  const scriptSecret = process.env.GOOGLE_SCRIPT_SECRET;
  if (scriptUrl && scriptSecret) {
    try {
      const response = await fetch(scriptUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: scriptSecret, to, subject, text }),
        signal: AbortSignal.timeout(20000)
      });
      const result = await response.json();
      if (!response.ok || !result.ok) {
        console.error('Email send failed:', result.error || response.status);
        return false;
      }
      return true;
    } catch (err) {
      console.error('Email send failed:', err.message);
      return false;
    }
  }

  console.error('Email unavailable: configure MAIL_PROVIDER/BREVO_API_KEY, SMTP, or Google Apps Script.');
  return false;
}

export const fireMail = (to, subject, text) => {
  if (to) {
    sendMail(to, subject, text).catch(err => {
      console.error('Email send failed:', err.message);
    });
  }
};
