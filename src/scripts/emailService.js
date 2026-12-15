import crypto from 'node:crypto';
import { transporter } from '../config/mail.js';

/**
 * Generates a cryptographically secure 6-digit numeric OTP.
 */
export const generateOtp = () => {
  return crypto.randomInt(100000, 1000000).toString();
};

/**
 * Escapes user-provided strings to prevent HTML injection in email templates.
 */
const escapeHtml = (value = '') => {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
};

const createEmailLayout = (innerHtmlContent) => {
  return `
    <div style="font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; max-width: 550px; margin: 0 auto; padding: 30px; border: 1px solid #e4e4e7; border-radius: 12px; background-color: #ffffff;">
      <div style="text-align: center; margin-bottom: 24px;">
        <h2 style="color: #18181b; margin: 0; font-size: 24px; font-weight: 700;">Loom &amp; Luster Studio</h2>
      </div>
      <hr style="border: 0; border-top: 1px solid #e4e4e7; margin-bottom: 24px;" />
      
      ${innerHtmlContent}

      <hr style="border: 0; border-top: 1px solid #e4e4e7; margin: 24px 0;" />
      <p style="color: #a1a1aa; font-size: 12px; text-align: center; margin: 0;">
        &copy; ${new Date().getFullYear()} Loom &amp; Luster Studio. All rights reserved.<br />
        This is an automated operational transmission. Please do not reply directly to this message.
      </p>
    </div>`;
};

export const sendVerificationEmail = async ({ email: targetEmail, otp: otpCode }) => {
  try {
    const safeOtp = escapeHtml(otpCode);
    const innerContent = `
      <p style="color: #3f3f46; font-size: 16px; line-height: 24px;">Hello,</p>
      <p style="color: #3f3f46; font-size: 16px; line-height: 24px;">We received a request to verify your identity for your Loom &amp; Luster Studio account. Use the secure one-time verification code below to proceed:</p>
      
      <div style="text-align: center; margin: 32px 0;">
        <span style="display: inline-block; background-color: #f4f4f5; color: #020617; font-family: monospace; font-size: 36px; font-weight: 700; letter-spacing: 6px; padding: 14px 32px; border-radius: 8px; border: 1px solid #e4e4e7;">
          ${safeOtp}
        </span>
      </div>
      
      <p style="color: #71717a; font-size: 14px; line-height: 20px;">This authentication token is highly time-sensitive and remains valid for exactly <b>10 minutes</b>. If you did not request this code, please safely ignore this email.</p>
    `;

    const mailOptions = {
      from: `"Loom & Luster Studio Support" <${process.env.GMAIL}>`,
      to: targetEmail,
      subject: '🔐 Secure Account Verification OTP',
      text: `Your Loom & Luster Studio verification code is: ${otpCode}. It is valid for 10 minutes.`,
      html: createEmailLayout(innerContent),
    };

    return await transporter.sendMail(mailOptions);
  } catch (error) {
    console.error('Nodemailer Verification Email Error:', error.message);
    throw error;
  }
};

export const sendPaymentSuccessfullEmail = async ({
  targetEmail,
  customerName,
  orderId,
  razorpayPaymentId,
  totalAmount,
  items = [],
}) => {
  try {
    const safeName = escapeHtml(customerName || 'Customer');
    const safeOrderId = escapeHtml(orderId);
    const safePaymentId = escapeHtml(razorpayPaymentId);
    const formattedTotal = Number(totalAmount).toFixed(2);

    const itemsSection =
      items.length > 0
        ? `
      <table style="width: 100%; border-collapse: collapse; margin: 20px 0; font-size: 14px; color: #3f3f46;">
        <thead>
          <tr>
            <th style="text-align: left; padding-bottom: 8px; border-bottom: 1px solid #e4e4e7; color: #71717a;">Item</th>
            <th style="text-align: right; padding-bottom: 8px; border-bottom: 1px solid #e4e4e7; color: #71717a;">Subtotal</th>
          </tr>
        </thead>
        <tbody>
          ${items
            .map(
              (item) => `
            <tr>
              <td style="padding: 8px 0; border-bottom: 1px solid #f4f4f5;">
                ${escapeHtml(item.name || item.title)} &times; ${Number(item.quantity)}
              </td>
              <td style="padding: 8px 0; border-bottom: 1px solid #f4f4f5; text-align: right;">
                &#8377;${(Number(item.price) * Number(item.quantity)).toFixed(2)}
              </td>
            </tr>`
            )
            .join('')}
        </tbody>
      </table>`
        : '';

    const innerContent = `
      <p style="color: #3f3f46; font-size: 16px; line-height: 24px;">Hello <b>${safeName}</b>,</p>
      <p style="color: #3f3f46; font-size: 16px; line-height: 24px;">Thank you for your purchase! We have successfully received your payment, and your order is now being processed.</p>

      <div style="background-color: #f4f4f5; padding: 20px; border-radius: 8px; border: 1px solid #e4e4e7; margin: 24px 0;">
        <p style="margin: 0 0 10px 0; font-size: 14px; color: #71717a;"><b>Order ID:</b> ${safeOrderId}</p>
        <p style="margin: 0 0 10px 0; font-size: 14px; color: #71717a;"><b>Payment ID:</b> ${safePaymentId}</p>
        <p style="margin: 0; font-size: 14px; color: #18181b;"><b>Total Paid:</b> &#8377;${formattedTotal}</p>
      </div>

      ${itemsSection}

      <p style="color: #3f3f46; font-size: 16px; line-height: 24px;">We will notify you again with tracking details once your items are shipped out from our studio.</p>
    `;

    const mailOptions = {
      from: `"Loom & Luster Studio Support" <${process.env.GMAIL}>`,
      to: targetEmail,
      subject: '🎉 Payment Confirmed! Your Loom & Luster Order is Placed',
      text: `Hello ${customerName || 'Customer'}, thank you for your purchase! Order ID: ${orderId}, Payment ID: ${razorpayPaymentId}, Total Paid: INR ${formattedTotal}.`,
      html: createEmailLayout(innerContent),
    };

    return await transporter.sendMail(mailOptions);
  } catch (error) {
    console.error('Nodemailer Payment Confirmation Email Error:', error.message);
    throw error;
  }
};