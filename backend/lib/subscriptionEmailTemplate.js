const { formatMoney } = require('../utils/formatMoney');

const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const dateLabel = (value) => value && !Number.isNaN(new Date(value).getTime())
  ? new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }).format(new Date(value)) : '—';

function row(icon, label, value) {
  return `<tr><td style="border-bottom:1px solid #e4e5ed;padding:12px 16px;color:#212a45;font-size:15px"><span style="color:#40547f;font-size:19px;display:inline-block;width:30px">${icon}</span>${escapeHtml(label)}</td><td style="border-bottom:1px solid #e4e5ed;padding:12px 16px;text-align:right;font-size:15px;font-weight:700;color:#111a32">${value}</td></tr>`;
}

function subscriptionEmailTemplate({ event, adminName, subscription, accessUntil }) {
  const purchased = event === 'purchased';
  const configuredBase = String(process.env.FRONTEND_URL || 'https://crm.globusdemos.com').replace(/\/+$/, '');
  const base = /^https?:\/\/[^/]+$/i.test(configuredBase) ? configuredBase : 'https://crm.globusdemos.com';
  const assetBase = /^https:\/\//i.test(base) && !/localhost|127\.0\.0\.1/i.test(base) ? base : 'https://crm.globusdemos.com';
  const name = escapeHtml(adminName || 'there');
  const plan = escapeHtml(subscription.planName || 'CRM');
  const amount = escapeHtml(formatMoney(Number(subscription.amount || 0), subscription.currency || 'USD'));
  const currency = escapeHtml(subscription.currency || 'USD');
  const rows = purchased
    ? row('♕', 'Plan', plan) + row('◷', 'Billing Cycle', Number(subscription.billingIntervalDays) >= 360 ? 'Annual' : 'Monthly') + row('▣', 'Amount Paid', `${amount} ${currency}`) + row('▣', subscription.status === 'SCHEDULED' ? 'Starts On' : 'Next Renewal', dateLabel(subscription.status === 'SCHEDULED' ? subscription.startDate : subscription.renewalDate || subscription.endDate))
    : row('◷', 'Plan', plan) + row('▣', 'Cancellation Date', dateLabel(new Date())) + row('▣', 'Access Until', accessUntil ? dateLabel(accessUntil) : 'Ended') + row('▣', 'Refund Status', 'Not Applicable');
  const intro = purchased
    ? `Thank you for choosing Globus CRM. Your subscription has been purchased and is ${subscription.status === 'SCHEDULED' ? 'scheduled to begin after your current plan ends' : 'now active'}.`
    : 'Your Globus CRM subscription has been successfully cancelled.';
  const note = !purchased ? `<div style="background:#f3f2ff;border-radius:10px;margin:18px 0 22px;padding:16px 20px;text-align:left;font-size:15px;line-height:1.5;color:#2d3856">&#9432; &nbsp;${accessUntil ? `You’ll continue to have access to your remaining active plan until ${escapeHtml(dateLabel(accessUntil))}.` : 'Your paid access has ended. You can choose another plan at any time.'}</div>` : '';
  const primaryUrl = purchased ? `${base}/settings` : `${base}/pricing`;
  // Table-based artwork stays visible in email clients that block remote images.
  const statusArt = `<table role="presentation" cellspacing="0" cellpadding="0" align="center" style="margin:0 auto 16px;width:340px;max-width:100%"><tr><td align="center" style="font-size:24px;color:#efae1e;height:30px">♕ &nbsp; ✦ &nbsp; ✦</td></tr><tr><td style="background:#243dc0;border:9px solid #243dc0;border-radius:12px;padding:5px"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#eae9ff;border-radius:6px"><tr><td style="color:#7382d8;font-size:14px;text-align:left;padding:5px 9px">● &nbsp;● &nbsp;●</td></tr><tr><td align="center" style="height:140px"><span style="display:inline-block;width:76px;height:76px;line-height:76px;border-radius:50%;background:${purchased ? '#20bc58' : '#f43b4d'};color:#fff;font-size:62px;font-weight:700;text-align:center">${purchased ? '&#10003;' : '&times;'}</span></td></tr></table></td></tr><tr><td style="background:#7384e6;height:12px;border-radius:0 0 24px 24px"></td></tr></table>`;
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0;background:#f5f4ff;font-family:Arial,Helvetica,sans-serif;color:#0c1732"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f5f4ff;background-image:linear-gradient(145deg,transparent 78%,#e7e3ff 78%),linear-gradient(335deg,transparent 82%,#e7e3ff 82%)"><tr><td align="center" style="padding:22px 12px 34px"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:690px"><tr><td align="center" style="padding:0 0 20px"><img src="${assetBase}/globussoft-logo-pdf.png" alt="GlobusCRM" width="290" style="display:block;max-width:80%;height:auto;margin:auto;border:0"></td></tr><tr><td style="background:#fff;border:1px solid #e3e1f2;border-radius:18px;box-shadow:0 8px 30px #dfdef1;padding:36px 42px;text-align:center">${statusArt}<h1 style="font-size:36px;line-height:1.15;margin:8px 0 17px;color:#081431">Subscription ${purchased ? 'Successful!' : 'Cancelled'}</h1><h2 style="font-size:20px;margin:0 0 14px">Hi ${name},</h2><p style="font-size:17px;line-height:1.55;color:#333d5a;margin:0 auto 26px;max-width:520px">${intro}</p><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border:1px solid #e8e5f5;border-radius:12px;background:#faf9ff;text-align:left"><tr><th colspan="2" style="padding:15px 18px;background:#eeeaff;color:#5132b0;font-size:18px">${purchased ? '♛ &nbsp; Subscription Details' : '▤ &nbsp; Cancellation Details'}</th></tr>${rows}</table>${note}<p style="margin:26px 0 22px"><a href="${primaryUrl}" style="display:inline-block;background:#1262e5;color:#fff;text-decoration:none;font-size:17px;font-weight:700;padding:17px 34px;border-radius:10px">${purchased ? 'Go to Your Account' : 'Reactivate Subscription'} &rarr;</a></p><h2 style="font-size:22px;margin:28px 0 10px">Need help?</h2><p style="font-size:16px;line-height:1.5;color:#3b4560;max-width:470px;margin:0 auto 17px">Our support team is here to assist you. Contact us anytime for subscription, billing, or product support.</p><span style="display:inline-block;border:2px solid #2864d8;border-radius:10px;padding:13px 34px;color:#1554bf;font-size:17px;font-weight:700">Contact Support</span></td></tr></table></td></tr></table></body></html>`;
}

module.exports = { subscriptionEmailTemplate };
